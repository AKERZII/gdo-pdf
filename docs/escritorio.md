# De GDO PDF web a aplicación de escritorio

GDO PDF es la herramienta de documentos de **Galvanizadora De Occidente**. La versión web ya está construida para dar este salto sin reescribir el editor. Esta guía explica qué hay preparado, qué falta y dos caminos concretos: **Electron** (más rápido y reutiliza el backend tal cual) o **Tauri 2** (binario más pequeño, más trabajo de integración).

> **Estado:** la app de escritorio **no está incluida todavía** en el repositorio. Todo lo que hay aquí es el contrato y el plan de implementación para la siguiente fase.

## Lo que ya está preparado

| Pieza | Cómo ayuda al escritorio |
| --- | --- |
| Web estática en `apps/web/dist` | Se puede servir desde Express, desde un protocolo propio o dentro del WebView. |
| `BrowserRouter` + fallback SPA | Express ya devuelve `index.html` para cualquier ruta; las rutas `/editor`, `/herramientas/...` y `/actualizaciones` funcionan igual. |
| `window.gdoDesktop` | La UI detecta `{ runtime: 'desktop', platform, version }` y llama a `/api/updates/check?runtime=desktop&platform=...&current=...`. |
| Feed firmado con activos por plataforma | `payload.assets.windows`, `.macos`, `.linux` con URL HTTPS, SHA-256 y tamaño. |
| Backend sin base de datos | Se puede iniciar en proceso o como sidecar; no necesita migraciones ni servicios externos. |
| `GDO_UPDATE_FEED_URL`, `GDO_UPDATE_LOCAL_FEED`, `GDO_WEB_DIR` | Permiten apuntar el backend a recursos empaquetados o a un CDN. |
| `window.gdoDesktop` y `docs/actualizaciones.md` | Contrato de actualización ya definido y probado en el backend. |

## Lo que falta para escritorio

1. Un contenedor (`apps/desktop`) que cree la ventana y arranque el backend local.
2. Inyectar `window.gdoDesktop` con la plataforma y la versión instalada.
3. Sustituir las descargas del navegador por diálogos nativos de guardado (opcional pero recomendable).
4. Un actualizador que descargue, verifique e instale.
5. Empaquetado, firma de código y notarización (Windows Authenticode, macOS Developer ID + notarización, Linux paquetes).
6. Asociación de archivos `.pdf`, instancia única y menú de aplicación.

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

`detectRuntime()` en la web leerá `window.gdoDesktop` y la tarjeta de Actualizaciones mostrará «Escritorio · Windows/macOS/Linux», la versión instalada y el paquete correspondiente.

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
- Expón por IPC `gdo:update:download` / `gdo:update:install` y haz que el botón «Descargar actualización» de `/actualizaciones` los use cuando `window.gdoDesktop` exista.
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
- La UI muestra «Escritorio · Windows», la versión instalada y el botón de descarga del paquete.
- La pill de la topbar y la sidebar reflejan el estado.

Si el contenedor prefiere no usar el backend local para actualizaciones, puede interceptar el botón y llamar a su propio actualizador; la UI seguirá mostrando la información del feed.

## Plan de trabajo sugerido para la fase de escritorio

1. **Semana 1:** crear `apps/desktop` con Electron + Vite/TS para el main/preload; arrancar Express en proceso en `127.0.0.1:0`; cargar la web; inyectar `gdoDesktop`; verificar que el editor, las 15 herramientas y las descargas funcionan en la ventana.
2. **Semana 2:** diálogos nativos de guardado, apertura con `.pdf`, instancia única, menú, iconos, `electron-builder` para Windows/macOS/Linux en modo borrador.
3. **Semana 3:** actualizador (electron-updater o variante 2), publicación de artefactos y feed 1.1.0 real, prueba de actualización desde 1.0.0 en las tres plataformas.
4. **Semana 4:** firma de código, notarización, instaladores limpios, pruebas en equipos sin entorno de desarrollo, documentación de soporte y checklist de privacidad (sin base de datos, sin telemetría por defecto).

## Criterios de aceptación para dar escritorio por terminado

- [ ] La app arranca sin Node instalado en el equipo del usuario.
- [ ] El backend solo escucha en `127.0.0.1` y no hay base de datos ni carpeta de documentos.
- [ ] `window.gdoDesktop` informa plataforma y versión correctas.
- [ ] Las 15 herramientas producen los mismos resultados que en web (probar páginas rotadas y firma).
- [ ] Guardar y abrir usan diálogos nativos; los archivos no se envían a red.
- [ ] Actualización 1.0.0 → 1.1.0 verificada en Windows, macOS y Linux; un SHA-256 o firma incorrectos se rechazan.
- [ ] Instaladores firmados (Windows) y notarizados (macOS); sin avisos de seguridad graves.
- [ ] Desinstalación limpia; no quedan documentos temporales.
- [ ] README y guía de usuario actualizadas con enlaces de descarga y política de privacidad.
