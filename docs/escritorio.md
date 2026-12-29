# De GDO PDF web a aplicación de escritorio

GDO PDF es la herramienta de documentos de **Galvanizadora De Occidente**. La versión web y el contenedor de escritorio comparten el mismo editor: la app de escritorio (**Electron**) reutiliza el backend Express y la web compilada sin reescribir nada del procesamiento de PDF. Esta guía explica qué hay implementado, cómo compilarlo y qué falta para publicar (firma de código y actualizador automático).

> **Estado:** `apps/desktop` ya incluye una app Electron funcional para Windows (ventana, backend local en `127.0.0.1`, `window.gdoDesktop`, diálogos nativos de guardado, instancia única, actualizador automático y empaquetado NSIS por usuario). Quedan pendientes la firma de código y la asociación de archivos `.pdf`.

## Lo que ya está preparado

| Pieza | Cómo ayuda al escritorio |
| --- | --- |
| Web estática en `apps/web/dist` | Se puede servir desde Express, desde un protocolo propio o dentro del WebView. |
| `BrowserRouter` + fallback SPA | Express ya devuelve `index.html` para cualquier ruta; las rutas `/editor` y `/herramientas/...` funcionan igual. |
| `window.gdoDesktop` | La UI detecta `{ runtime: 'desktop', platform, version }` y llama a `/api/updates/check?runtime=desktop&platform=...&current=...`. |
| Feed firmado con activos por plataforma | `payload.assets.windows`, `.macos`, `.linux` con URL HTTPS, SHA-256 y tamaño. |
| Backend sin base de datos | Se puede iniciar en proceso o como sidecar; no necesita migraciones ni servicios externos. |
| `GDO_UPDATE_FEED_URL`, `GDO_UPDATE_LOCAL_FEED`, `GDO_WEB_DIR` | Permiten apuntar el backend a recursos empaquetados o a un CDN. |
| `window.gdoDesktop` y `docs/actualizaciones.md` | Contrato de actualización ya definido y probado en el backend. |

## Implementación actual (`apps/desktop`)

```text
apps/desktop/
├─ package.json            # workspace @gdo-pdf/desktop (electron + electron-builder + esbuild)
├─ electron-builder.yml    # Windows NSIS x64 por usuario (oneClick, sin administrador); base macOS/Linux
├─ build/installer.nsh     # limpia accesos directos públicos de instalaciones antiguas por máquina
├─ build/icon.ico|png      # icono de la app (azul profundo con PDF blanco)
├─ scripts/build.mjs       # empaqueta main/preload con esbuild (backend incluido)
└─ src/
   ├─ main.ts              # ventana, servidor Express en 127.0.0.1:0, IPC, seguridad
   └─ preload.ts           # contextBridge: window.gdoDesktop + saveFile nativo
```

- **Backend dentro de la app:** `scripts/build.mjs` empaqueta `main.ts` junto con `apps/server` y sus dependencias en `dist/main.mjs`. El instalador no necesita Node.js ni `node_modules`.
- **Servidor local:** Express escucha en `127.0.0.1` con puerto efímero (nunca `0.0.0.0`) y sirve `apps/web/dist` (en el paquete, `resources/web`).
- **`window.gdoDesktop`:** el preload lo inyecta con `{ runtime: 'desktop', platform, version }`; la UI ya muestra «Escritorio · Windows» y consulta el feed firmado con `runtime=desktop`.
- **Guardado nativo:** `downloadBlob()` en `apps/web/src/lib/files.ts` detecta `window.gdoDesktop.saveFile` y abre el diálogo «Guardar como» de Electron (`dialog.showSaveDialog`). Si el usuario cancela, no se descarga nada. En web sigue funcionando la descarga clásica.
- **Seguridad:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, navegación limitada al origen local, ventanas externas solo `https://` en el navegador del sistema, sin webviews.
- **Actualización automática:** el preload expone `installUpdate`, `onUpdateProgress` y `offUpdateProgress`. La interfaz solo muestra una barra en la parte superior (`UpdateBanner.tsx`) cuando el feed firmado anuncia una versión nueva con paquete; al pulsar «Actualizar ahora», el proceso principal descarga el instalador HTTPS, emite el progreso a la barra, comprueba tamaño y SHA-256 (si no coincide borra el archivo y cancela) y lanza el instalador NSIS con `/S --updated --force-run`; GDO PDF se cierra y el instalador lo vuelve a abrir. En macOS/Linux la instalación automática no está disponible y la barra ofrece la descarga manual.
- **Instalador sin permisos de administrador:** `electron-builder.yml` usa `nsis.oneClick: true`, `perMachine: false`, `allowElevation: false` y `packElevateHelper: false`. El instalador se ejecuta con `RequestExecutionLevel user`, instala en `%LOCALAPPDATA%\Programs\GDO PDF` para el usuario actual y las actualizaciones silenciosas nunca lanzan UAC. `build/installer.nsh` define `customInit` (migra la instalación 1.19.0 de `%LOCALAPPDATA%\Programs\@gdo-pdfdesktop` a `GDO PDF` antes de desinstalar la copia anterior por usuario) y `customInstall` (borra accesos directos públicos antiguos, restos de `@gdo-pdfdesktop` y, si hubiera permisos, la copia heredada de `Program Files` y sus claves `HKLM`; si Windows lo protege, se ignora sin error ni elevación).
- **Datos de usuario limpios y sin restos:** en la app empaquetada `main.ts` fija `userData` en `%APPDATA%\GDO PDF` antes de pedir la instancia única. Al arrancar (`cleanupPreviousVersions`) borra con reintentos `%TEMP%\gdo-pdf-updates` (instaladores descargados por el actualizador), las carpetas antiguas `%APPDATA%\@gdo-pdf` / `%APPDATA%\gdo-pdf` y, si quedara, `%LOCALAPPDATA%\Programs\@gdo-pdfdesktop`. `downloadUpdate` vacía el directorio temporal antes de cada descarga.
- **Ventana sin barra de título del sistema:** en Windows/Linux `frame: false` (en macOS se mantiene `titleBarStyle: 'hidden'` con los semáforos nativos). La web añade `is-desktop` (y `is-mac`) a `<html>` al detectar `window.gdoDesktop`. La ventana se arrastra desde la cabecera de la barra lateral (`.sidebar-head`, con el botón de marca como `no-drag`) o desde `.window-drag-strip`, una franja transparente fija de 44 px entre la barra lateral y los controles; el doble clic en esa franja maximiza o restaura. Los controles propios (`.window-controls` en `TopBar.tsx`) son tres botones cuadrados de 44×44 px pegados al borde superior derecho y a todo el alto de la barra superior (reducida a 44 px con `--topbar-h`), con hover gris, cierre en rojo `#e81123` e icono que alterna entre maximizar y restaurar. Se comunican con el proceso principal por IPC (`gdo:window:minimize`, `gdo:window:toggle-maximize`, `gdo:window:close`, `gdo:window:is-maximized` síncrono y evento `gdo:window:maximized` al maximizar/restaurar), expuesto como `window.gdoDesktop.windowControls` desde el preload.
- **Impresión:** los botones **Imprimir** de cada herramienta y del editor de páginas llaman a `window.print()` sobre un contenedor oculto con las páginas ya renderizadas; Electron abre el diálogo de impresión del sistema con las impresoras instaladas en Windows.
- **Créditos:** «Desarrollado por: Juan Pablo Garibay Ramírez — Desarrollador Jr.» aparece de forma discreta en el pie de la barra lateral (`.side-signature`, texto pequeño y atenuado, sin insignia) y en la línea inferior de la portada.
- **Instancia única** y menú de aplicación oculto en Windows/Linux.
- **Recursos empaquetados:** `resources/web` (web compilada), `resources/updates/feed.json` y `manifest.json`. La clave privada de firma nunca se incluye.
- **CI:** `.github/workflows/desktop.yml` compila el instalador NSIS en Windows al lanzar el workflow o al empujar un tag `v*` y lo sube como artefacto.

### Comandos

```powershell
npm install
npm run build            # web + servidor + escritorio
npm run desktop          # compila y abre la ventana de Electron en desarrollo
npm run desktop:dist     # compila y genera el instalador NSIS en apps/desktop/release/
```

- Instalador Windows: `apps/desktop/release/GDO-PDF-Setup-1.0.0.exe` (sin firmar todavía: Windows puede mostrar SmartScreen).
- Versión de Electron fijada en `45.8.2` (exacta, requerida por electron-builder).
- En desarrollo la ventana usa `apps/web/dist` (ejecuta `npm run build` o `npm run desktop` antes). Para iterar el frontend con Vite se puede usar `npm run dev` y probar en el navegador; el contenedor Electron carga siempre la web compilada.

## Lo que falta para escritorio

1. Firma de código (Authenticode en Windows; Developer ID + notarización en macOS) para evitar avisos de SmartScreen.
2. Asociación de archivos `.pdf` («Abrir con…») y menú nativo completo.
3. Probar y firmar los paquetes de macOS y Linux (configuración base ya incluida en `electron-builder.yml`); en esas plataformas la actualización automática aún no está implementada y el botón descarga el instalador.
4. Sustituir la clave pública demo del servidor web local por la de producción en despliegues nuevos (en este PC ya está en `.env`; el feed de producción es `https://akerzii.github.io/gdo-pdf/feed.json`, clave `gdo-release-2026`).

## Opción A (recomendada): Electron reutilizando el backend

Electron permite reutilizar **todo** el código actual: el backend Express se inicia dentro del proceso principal en `127.0.0.1` con un puerto libre y la ventana carga esa URL. No hay que adaptar rutas, CSP, PDF.js ni el endpoint de actualizaciones.

### Estructura sugerida

```text
apps/desktop/
├─ package.json
├─ electron-builder.yml
├─ src/
│  ├─ main.ts          # app, ventana, servidor local, actualizador, IPC
│  └─ preload.ts       # contextBridge: window.gdoDesktop + guardado nativo
└─ resources/
   └─ icon.png / icon.ico / icon.icns
```

### 1. Arrancar el servidor dentro del proceso principal

El paquete `@gdo-pdf/server` ya exporta `createApp` y `createDefaultUpdateService`. Se puede importar desde `dist` y escuchar en un puerto efímero:

```ts
// apps/desktop/src/main.ts (bosquejo)
import { app, BrowserWindow, shell, session } from 'electron';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp, createDefaultUpdateService } from '@gdo-pdf/server/dist/app.js';
import { loadConfig } from '@gdo-pdf/server/dist/config.js';

const PLATFORM = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';

async function startLocalServer(): Promise<number> {
  const base = loadConfig();
  const config = {
    ...base,
    host: '127.0.0.1',
    port: 0,
    version: app.getVersion(),
    webDist: join(app.getAppPath(), 'apps/web/dist'),
    // En producción: GDO_UPDATE_FEED_URL y GDO_UPDATE_PUBLIC_KEY por variables de entorno.
    updateLocalFeed: process.env.GDO_UPDATE_LOCAL_FEED ?? join(process.resourcesPath, 'updates', 'feed.json'),
  };
  const updateService = createDefaultUpdateService(config);
  const expressApp = createApp({ version: config.version, updateService, webDist: config.webDist });
  const server = createServer(expressApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo abrir el servidor local');
  return address.port;
}
```

Notas:

- **Solo `127.0.0.1`**, nunca `0.0.0.0`, para que el backend no quede expuesto en la red local.
- Puerto `0` = puerto libre asignado por el sistema; evita conflictos con otros programas.
- En desarrollo puedes apuntar la ventana a `http://localhost:5173` y arrancar el backend con `npm run dev:server`.
- `package.json` del escritorio debe declarar `"type": "module"` o compilar a CJS; el backend es ESM (`NodeNext`).

### 2. Preload: runtime, plataforma y versión

```ts
// apps/desktop/src/preload.ts
import { contextBridge } from 'electron';

const PLATFORM = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';

contextBridge.exposeInMainWorld('gdoDesktop', {
  runtime: 'desktop',
  platform: PLATFORM,
  version: process.env.GDO_APP_VERSION ?? '1.0.0',
});
```

`BrowserWindow` con seguridad por defecto:

```ts
const win = new BrowserWindow({
  width: 1440,
  height: 940,
  minWidth: 1040,
  minHeight: 700,
  backgroundColor: '#f5f1e8',
  title: 'GDO PDF',
  webPreferences: {
    preload: join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
  },
});
await win.loadURL(`http://127.0.0.1:${port}/`);
```

`detectRuntime()` en la web leerá `window.gdoDesktop` y consultará `/api/updates/check?runtime=desktop&platform=...&current=...`; si el feed anuncia una versión nueva con paquete para la plataforma, la barra superior (`UpdateBanner`) muestra «Nueva versión X disponible · Actualizar ahora».

### 3. Descargas y apertura de archivos

La web descarga con `Blob` + `<a download>`. En Electron eso funciona (usa la carpeta de descargas), pero para una experiencia nativa conviene:

- Exponer en el preload `saveFile({ suggestedName, bytes })` mediante IPC.
- Detectar `window.gdoDesktop` en `downloadBytes` / `downloadBlob` (`apps/web/src/lib/files.ts`) y llamar a la API nativa.
- Abrir el diálogo «Guardar como» con `dialog.showSaveDialog` y escribir con `fs.writeFile`.
- Para «Abrir con…»: registrar `.pdf` en `electron-builder.yml` y leer `process.argv` al arrancar; la web puede recibir el archivo por IPC y cargarlo con `openFile`/`openFirstPdf`.

No cambies el procesamiento: los bytes siguen viviendo solo en memoria; guardar es una acción explícita del usuario.

### 4. Actualizaciones remotas en Electron

Hay dos variantes válidas. Elige una y sé coherente con el feed firmado.

#### Variante 1: `electron-updater` (menos código, estándar del ecosistema)

- Añade `electron-updater` y `electron-builder`.
- Publica con `electron-builder --publish always` o sube los artefactos y el `latest.yml` / `latest-mac.yml` / `latest-linux.yml` a un proveedor `generic` HTTPS.
- En `main.ts`: `autoUpdater.checkForUpdatesAndNotify()` al arrancar y cada 6 h; `autoUpdater.on('update-downloaded', ...)` para mostrar «Reiniciar e instalar».
- Expón por IPC `gdo:update:download` / `gdo:update:install` y haz que el botón «Actualizar ahora» de la barra superior (`UpdateBanner.tsx`) los use cuando `window.gdoDesktop` exista.
- `electron-updater` verifica la firma del instalador y el `sha512` del YAML; el feed de GDO PDF (`/api/updates/check`) sigue siendo la fuente de verdad visible para la UI. Genera ambos desde el mismo manifiesto para que no se desincronicen.

#### Variante 2: actualizador propio sobre el manifiesto de GDO PDF (un solo feed)

- La UI ya consulta `/api/updates/check?runtime=desktop&platform=...&current=...` y recibe `asset { url, sha256, size }`.
- Expón por IPC una función `gdo:update:download(asset)` que:
  1. descargue con `net.fetch(asset.url)` (o `https`) a un archivo temporal;
  2. calcule SHA-256 mientras descarga y lo compare con `asset.sha256`;
  3. compruebe el tamaño descargado contra `asset.size`;
  4. verifique la firma de código del instalador (Authenticode en Windows, `codesign`/notarización en macOS);
  5. ejecute el instalador o prepare el reemplazo (NSIS `/S`, DMG/ZIP en macOS, AppImage en Linux).
- Si el SHA-256 o la firma del binario no coinciden, borra el temporal y muestra error. **La firma Ed25519 del manifiesto autentica el manifiesto, no el binario.**
- Para macOS, lo más robusto es usar `electron-updater` aunque el chequeo visible sea el de GDO PDF; el reemplazo manual de `.app` firmada y notarizada es delicado.

En ambos casos el feed debe incluir `assets.windows`, `assets.macos` y `assets.linux` con URL HTTPS real, SHA-256 (64 hex) y tamaño. El servidor ya los valida.

### 5. Empaquetado y firma

- `electron-builder` con targets: NSIS (x64/arm64) en Windows, DMG + ZIP (universal o arm64/x64) en macOS, AppImage/deb en Linux.
- Incluye `apps/web/dist`, `apps/server/dist`, `updates` (si hay feed local) y `node_modules` de producción mediante `files` / `extraResources`.
- **Firma de código:** certificado EV/Authenticode en Windows (SmartScreen), Developer ID + notarización con `notarytool` en macOS. Sin firma, el actualizador y los usuarios tendrán avisos.
- `app.getVersion()` debe coincidir con `package.json` del escritorio; inyéctala también en `GDO_APP_VERSION` del backend.
- No incluyas `updates/signing-key.pem` en el paquete. La clave privada vive solo en CI/KMS.

### 6. Seguridad del contenedor

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- Bloquea navegación fuera del origen local:

```ts
win.webContents.on('will-navigate', (event, url) => {
  if (!url.startsWith(`http://127.0.0.1:${port}`)) event.preventDefault();
});
win.webContents.setWindowOpenHandler(({ url }) => {
  if (url.startsWith('https://')) void shell.openExternal(url);
  return { action: 'deny' };
});
```

- CSP ya la sirve Helmet desde Express; no la desactives.
- Sin base de datos: si más adelante se guardan preferencias (idioma, tamaño de ventana), usa `electron-store` o `app.getPath('userData')`, nunca documentos ni historial de PDF.
- No cargues contenido remoto dentro de la ventana; solo el backend local.

## Opción B: Tauri 2

Ventajas: binario mucho menor, menos RAM en reposo, integración nativa con WebView2 (Windows), WKWebView (macOS) y WebKitGTK (Linux). Inconvenientes: el backend es Node/Express, así que hay que decidir cómo se atiende `/api/updates/check`.

### Enfoques

1. **Sidecar Node** (reutiliza el backend actual): empaqueta `apps/server` + Node como binario sidecar (`pkg`, Node SEA o `bun build --compile`), arráncalo en `127.0.0.1` desde Rust y apunta la ventana a esa URL. Mantienes el mismo contrato y la misma lógica de firma. Es la vía con menos cambios de código pero el binario incluye Node.
2. **Solo frontend + adaptador de actualizaciones:** sirve `apps/web/dist` con el protocolo `tauri://` y sustituye la llamada `fetch('/api/updates/check')` por un comando Tauri que verifique el manifiesto en Rust (o que use `tauri-plugin-updater`). En este caso:
   - `window.gdoDesktop` se inyecta con `initialization_script` o `window.__TAURI__`;
   - la verificación Ed25519 puede hacerse con `ed25519-dalek` y la canonicalización JSON en Rust (debe coincidir exactamente con `scripts/sign-update.mjs`);
   - `tauri-plugin-updater` usa su propio formato de firma (minisign), por lo que necesitarías firmar también con ese esquema o escribir el actualizador con el manifiesto de GDO PDF.

### Checklist Tauri

- Configurar `tauri.conf.json` con `frontendDist: "../../web/dist"`, CSP compatible y `withGlobalTauri` solo si se usa.
- Probar PDF.js dentro del WebView del sistema (workers, `Blob`, canvas, fuentes) en las tres plataformas; es el mayor riesgo de paridad.
- Asociación de archivos `.pdf`, single-instance y diálogos nativos con `tauri-plugin-dialog` / `fs`.
- Actualizador: decidir sidecar vs plugin; documentar la clave pública en el binario.
- Firmar y notarizar instaladores (MSI/NSIS, DMG, AppImage/deb).

## Contrato de runtime de escritorio

Independientemente de Electron o Tauri, la web espera:

```ts
window.gdoDesktop = {
  runtime: 'desktop',
  platform: 'windows' | 'macos' | 'linux',
  version: '1.0.0', // versión instalada
};
```

Con eso:

- `GET /api/updates/check?runtime=desktop&platform=windows&current=1.0.0` devuelve `update-available` si el feed tiene una versión mayor y el activo `assets.windows`.
- La barra superior (`UpdateBanner`) muestra «Nueva versión X disponible» y el botón «Actualizar ahora» solo en ese caso; si está al día, no muestra nada.

Si el contenedor prefiere no usar el backend local para actualizaciones, puede interceptar el botón y llamar a su propio actualizador; la UI seguirá usando el estado del feed para mostrar u ocultar la barra.

## Plan de trabajo sugerido para la fase de escritorio

1. **Semana 1:** crear `apps/desktop` con Electron + Vite/TS para el main/preload; arrancar Express en proceso en `127.0.0.1:0`; cargar la web; inyectar `gdoDesktop`; verificar que el editor, las 14 herramientas y las descargas funcionan en la ventana.
2. **Semana 2:** diálogos nativos de guardado, apertura con `.pdf`, instancia única, menú, iconos, `electron-builder` para Windows/macOS/Linux en modo borrador.
3. **Semana 3:** actualizador (electron-updater o variante 2), publicación de artefactos y feed 1.1.0 real, prueba de actualización desde 1.0.0 en las tres plataformas.
4. **Semana 4:** firma de código, notarización, instaladores limpios, pruebas en equipos sin entorno de desarrollo, documentación de soporte y checklist de privacidad (sin base de datos, sin telemetría por defecto).

## Criterios de aceptación para dar escritorio por terminado

- [ ] La app arranca sin Node instalado en el equipo del usuario.
- [ ] El backend solo escucha en `127.0.0.1` y no hay base de datos ni carpeta de documentos.
- [ ] `window.gdoDesktop` informa plataforma y versión correctas.
- [ ] Las 14 herramientas producen los mismos resultados que en web (probar páginas rotadas y firma).
- [ ] Guardar y abrir usan diálogos nativos; los archivos no se envían a red.
- [ ] Actualización 1.0.0 → 1.1.0 verificada en Windows, macOS y Linux; un SHA-256 o firma incorrectos se rechazan.
- [ ] Instaladores firmados (Windows) y notarizados (macOS); sin avisos de seguridad graves.
- [ ] Desinstalación limpia; no quedan documentos temporales.
- [ ] README y guía de usuario actualizadas con enlaces de descarga y política de privacidad.
