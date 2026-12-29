# Actualizaciones remotas de GDO PDF

GDO PDF comprueba si existe una versión nueva descargando un **manifiesto remoto firmado**. La firma se verifica en el servidor antes de comparar versiones o enseñar siquiera las notas de la versión. Si la firma no es válida, la actualización se rechaza.

## Piezas

| Pieza | Ubicación | Papel |
| --- | --- | --- |
| Manifiesto (payload) | JSON sin firmar | Versión, canal, fecha, notas y activos por plataforma. |
| Sobre firmado (feed) | JSON publicado | `{ payload, signature, keyId }`. Es lo que se sirve por HTTPS (o se lee en local en modo demo). |
| Script de firma | `scripts/sign-update.mjs` | `keygen` genera claves Ed25519; `sign` canonicaliza el payload y produce el sobre. |
| Verificador | `apps/server/src/updates/` | Valida esquema, canonicaliza, verifica Ed25519, compara semver y cachea 5 minutos. |
| Endpoint | `GET /api/updates/check` | Devuelve estado y, si procede, el activo de la plataforma. |
| UI | `UpdateBanner.tsx` (barra superior) | Solo aparece cuando hay una versión nueva disponible con activo: aviso «Nueva versión X disponible» y botón **Actualizar ahora** (con progreso, reintento y descarga manual si falla). No hay página ni tarjeta de actualizaciones. |

## Flujo completo

```text
App (web o escritorio)
  │  GET /api/updates/check?runtime=web&platform=web&channel=stable
  ▼
Servidor GDO PDF
  │  1. ¿Hay caché válida (< 5 min)? → usar payload cacheado
  │  2. Descargar GDO_UPDATE_FEED_URL (timeout 6 s, máx. 256 KB, JSON)
  │     o leer updates/feed.json si no hay URL configurada
  │  3. parseSignedFeed():
  │       - sobre con payload, signature Base64 y keyId opcional
  │       - versión semver, canal, fecha ISO, notas (≤30), activos (≤24)
  │       - cada activo: URL HTTPS (o HTTP solo en localhost), sha256 de 64 hex, size entero ≥ 0
  │  4. canonicalize(payload) → verify(Ed25519, canonical, firma, clave pública)
  │       - si falla: 502 signature-invalid y NO se cachea
  │  5. Comprobar que payload.channel == canal solicitado
  │  6. Comparar semver(payload.version, versión actual)
  │       - runtime web: versión actual = la del servidor (se ignora la que mande el cliente)
  │       - runtime desktop: versión actual = ?current= si es semver válida; si no, la del servidor
  │  7. Devolver estado + notas + activo (solo si hay actualización)
  ▼
UI (UpdateBanner: barra superior)
  ├─ al día            → no muestra nada
  ├─ error de red/firma → no muestra nada; la app sigue funcionando para editar PDF
  └─ actualización con activo → barra «Nueva versión X disponible» + botón «Actualizar ahora»
                                  (web: recarga la página; escritorio: descarga, verifica e instala)
```

La comprobación se lanza al cargar la app, cada 6 horas y, si los datos tienen más de 30 minutos, al volver a la pestaña, siempre en silencio. No hay botón de comprobación manual ni página de actualizaciones: el único aviso visible es la barra superior, que solo existe cuando el manifiesto firmado anuncia una versión más reciente con paquete para la plataforma.

## Contrato del manifiesto

### Sobre firmado (`updates/feed.json`)

```json
{
  "payload": {
    "version": "1.1.0",
    "channel": "stable",
    "releasedAt": "2027-01-15T10:00:00.000Z",
    "notes": [
      "Nuevo editor de texto con varios cuadros por página.",
      "Compresión más precisa para documentos escaneados."
    ],
    "assets": {
      "web": {
        "url": "https://cdn.tu-dominio.example/gdo-pdf/1.1.0/web.tar.gz",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "size": 3145728
      },
      "windows": {
        "url": "https://cdn.tu-dominio.example/gdo-pdf/1.1.0/GDO-PDF_1.1.0_x64-setup.exe",
        "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "size": 48234496
      },
      "macos": {
        "url": "https://cdn.tu-dominio.example/gdo-pdf/1.1.0/GDO-PDF_1.1.0_universal.dmg",
        "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        "size": 51234567
      },
      "linux": {
        "url": "https://cdn.tu-dominio.example/gdo-pdf/1.1.0/GDO-PDF_1.1.0_amd64.AppImage",
        "sha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        "size": 52999999
      }
    }
  },
  "signature": "<firma Ed25519 en Base64, 64 bytes>",
  "keyId": "gdo-demo-2026"
}
```

Reglas de validación:

| Campo | Regla |
| --- | --- |
| `version` | Semver `MAYOR.MENOR.PARCHE[-prerelease][+build]`. |
| `channel` | `^[a-z][a-z0-9-]{1,23}$`. Debe coincidir con el canal configurado. |
| `releasedAt` | Fecha parseable por `Date.parse`. |
| `notes` | Array de hasta 30 strings de hasta 500 caracteres. |
| `assets` | Objeto de hasta 24 activos con claves `^[a-z0-9-]{2,24}$` (`web`, `windows`, `macos`, `linux`, `android`, `ios`…). |
| `assets[k].url` | URL absoluta `https://`. Se permite `http://` solo si el host es `localhost`, `127.0.0.1` o `::1` (desarrollo). |
| `assets[k].sha256` | 64 caracteres hexadecimales en minúsculas. |
| `assets[k].size` | Entero seguro ≥ 0. |
| `signature` | Base64 de exactamente 64 bytes (Ed25519). |

### Canonicalización

La firma cubre `canonicalize(payload)`, no el texto formateado del JSON. La función ordena las claves de todos los objetos de forma recursiva, conserva el orden de los arrays y usa `JSON.stringify` para los valores primitivos, sin espacios. `scripts/sign-update.mjs` y el servidor implementan exactamente la misma función. Si editas el feed a mano después de firmarlo, la verificación falla.

### Respuesta correcta (`200`)

```json
{
  "ok": true,
  "status": "update-available",
  "currentVersion": "1.0.0",
  "latestVersion": "1.1.0",
  "channel": "stable",
  "runtime": "desktop",
  "platform": "windows",
  "checkedAt": "2026-12-25T20:23:49.294Z",
  "releasedAt": "2027-01-15T10:00:00.000Z",
  "notes": ["Nuevo editor de texto con varios cuadros por página."],
  "asset": {
    "url": "https://cdn.tu-dominio.example/gdo-pdf/1.1.0/GDO-PDF_1.1.0_x64-setup.exe",
    "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "size": 48234496
  },
  "verified": {
    "algorithm": "Ed25519",
    "keyId": "gdo-demo-2026",
    "source": "remote-feed"
  }
}
```

- `status` es `up-to-date` o `update-available`.
- `asset` es `null` si no hay actualización o si el manifiesto no incluye paquete para esa plataforma.
- `verified.source` es `remote-feed` si se descargó de `GDO_UPDATE_FEED_URL`, o `local-demo-feed` si se usó `updates/feed.json`.

### Parámetros de la petición

| Parámetro | Obligatorio | Valores |
| --- | --- | --- |
| `runtime` | No (por defecto `web`) | `web` o `desktop`. |
| `platform` | En `desktop` | `windows`, `macos`, `linux`, `android`, `ios`. En `web` debe ser `web` o omitirse. |
| `channel` | No | Por defecto el del servidor (`stable`). Si no coincide → `404 channel-unavailable`. |
| `current` | No | Solo se usa en `desktop`; versión instalada declarada por la app. Debe ser semver. |

### Errores

Formato: `{ "ok": false, "code": "...", "error": "mensaje en español" }`.

| HTTP | `code` | Cuándo |
| --- | --- | --- |
| 400 | `bad-request` | Runtime/plataforma/canal inválidos, o plataforma web en runtime desktop. |
| 404 | `channel-unavailable` | El canal pedido no es el configurado. |
| 502 | `feed-unreachable` | Timeout, error DNS/TLS o fallo de red al descargar el feed. |
| 502 | `feed-http` | El servidor remoto respondió un estado distinto de 2xx. |
| 502 | `feed-too-large` | El feed supera 256 KB. |
| 502 | `feed-invalid-json` | El cuerpo remoto no es JSON. |
| 502 | `feed-missing` | No existe `updates/feed.json` en modo local. |
| 502 | `feed-not-configured` | No hay URL ni feed local. |
| 502 | `channel-mismatch` | El manifiesto firmado pertenece a otro canal. |
| 502 | `manifest-invalid` | No cumple el esquema (versión, activos, URL, etc.). |
| 502 | `signature-invalid` | La firma Ed25519 no verifica con la clave pública configurada. |
| 500 | `internal` | Error inesperado. |

## Publicar una actualización

Requisitos: Node 22+, acceso al repositorio y un CDN o servidor HTTPS para el feed y los binarios.

### Camino recomendado: GitHub Releases + GitHub Pages (gratis)

Con el repositorio público, GitHub aloja el instalador y el feed sin coste:

- **Instalador:** GitHub Releases (hasta 2 GB por archivo), p. ej. `https://github.com/AKERZII/gdo-pdf/releases/download/v1.1.0/GDO-PDF-Setup-1.1.0.exe`.
- **Feed firmado:** GitHub Pages, `https://akerzii.github.io/gdo-pdf/feed.json` (el workflow lo genera y lo publica).
- **Automatización:** `.github/workflows/release.yml` se dispara al empujar un tag `v*`. Compila web + servidor + escritorio, empaqueta el instalador NSIS, calcula SHA-256 y tamaño con `scripts/build-release-manifest.mjs`, firma el manifiesto con el secreto `GDO_UPDATE_PRIVATE_KEY` (clave de producción `gdo-release-2026`) y crea la release con el instalador.

Pasos para publicar una versión (ejemplo 1.1.0):

1. Sube la versión en `package.json` raíz, `apps/server/package.json` y `apps/desktop/package.json` (el tag debe coincidir con la versión de `apps/desktop/package.json`).
2. Haz commit y push a `main`.
3. Crea y empuja el tag:
   ```powershell
   git tag v1.1.0
   git push origin v1.1.0
   ```
4. El workflow **Release (GitHub Releases + Pages feed)** publica el instalador y actualiza `https://akerzii.github.io/gdo-pdf/feed.json`.
5. Comprueba el feed:
   ```powershell
   curl "http://localhost:8787/api/updates/check?runtime=desktop&platform=windows&current=1.0.0"
   ```
   La app de escritorio ya lleva por defecto el feed de Pages y la clave pública de producción, así que los clientes no necesitan configurar nada.

> La clave privada de producción **no** está en el repositorio: vive en el gestor de secretos del equipo y en el secreto `GDO_UPDATE_PRIVATE_KEY` de GitHub Actions. Si se pierde, hay que rotar el par y publicar una versión nueva con la clave pública nueva.

En la app de escritorio (Windows), cuando hay una versión nueva aparece una barra en la parte superior con **Actualizar ahora**. Al pulsarla se descarga el instalador HTTPS, se muestra el progreso en la propia barra, se comprueba tamaño y SHA-256 contra el activo firmado (si falla, se borra el archivo y no se instala nada) y se ejecuta en modo silencioso con `/S --updated --force-run`; GDO PDF se cierra y el instalador lo vuelve a abrir.

El instalador NSIS es de **un clic y por usuario** (`oneClick: true`, `perMachine: false`, `allowElevation: false`, `packElevateHelper: false`): se instala en `%LOCALAPPDATA%\Programs\GDO PDF` y ni la instalación ni las actualizaciones piden permisos de administrador (UAC); al terminar, la app se cierra y se vuelve a abrir sola.

Limpieza de versiones anteriores (sin elevar permisos):

- **Instaladores temporales:** `%TEMP%\gdo-pdf-updates` se vacía antes de cada descarga y la app lo borra al arrancar (con reintentos por si el instalador aún se está cerrando). Antes cada actualización dejaba el `.exe` (~126 MB) acumulado.
- **Instalación 1.19.0:** se instaló en `%LOCALAPPDATA%\Programs\@gdo-pdfdesktop` por usar el nombre del paquete npm. `build/installer.nsh` (`customInit`) migra la instalación a `%LOCALAPPDATA%\Programs\GDO PDF`, desinstala la copia anterior por usuario y borra la carpeta y los datos de usuario antiguos (`%APPDATA%\@gdo-pdf`); la app también elimina esos restos al arrancar.
- **Accesos directos públicos:** se eliminan los de instalaciones antiguas para todos los usuarios (`C:\Users\Public\Desktop\GDO PDF.lnk` y `C:\ProgramData\Microsoft\Windows\Start Menu\Programs\GDO PDF.lnk`).
- **Copia antigua para todos los usuarios (anterior a 1.19.1):** si existe `C:\Program Files\GDO PDF` con su entrada en `HKLM`, Windows protege esa carpeta y su registro: un proceso sin permisos de administrador no puede borrarlos. El instalador hace un intento best-effort sin elevar nunca (si no hay permisos, se ignora sin mostrar UAC). Esa copia heredada puede quitarse una sola vez desde Configuración → Aplicaciones o con su desinstalador como administrador; a partir de 1.19.1 las actualizaciones no dejan restos. Las versiones anteriores a la 1.1.0 no incluían actualizador: hay que instalar 1.1.0 una vez manualmente y, a partir de ahí, las siguientes se instalan solas.

El resto de esta sección describe el flujo manual alternativo (válido para cualquier CDN HTTPS).

### 1. Generar claves (solo la primera vez)

```bash
node scripts/sign-update.mjs keygen
```

Genera:

- `updates/signing-key.pem`: clave privada PKCS#8. **No se sube al repositorio** (está en `.gitignore`). Guárdala en un gestor de secretos o KMS.
- `updates/signing-key.pub.pem`: clave pública SPKI.
- Por consola imprime la clave pública en Base64 SPKI/DER, que es la que se pone en `GDO_UPDATE_PUBLIC_KEY`.

> `keygen` se niega a sobrescribir una clave existente salvo con `--force`. Rotar la clave invalida todos los feeds firmados con la anterior.

### 2. Escribir el manifiesto de la nueva versión

Copia `updates/manifest.json`, cambia `version`, `channel`, `releasedAt`, `notes` y añade los activos reales. Calcula el SHA-256 y el tamaño de cada paquete:

```powershell
# Windows PowerShell
Get-FileHash .\GDO-PDF_1.1.0_x64-setup.exe -Algorithm SHA256
(Get-Item .\GDO-PDF_1.1.0_x64-setup.exe).Length
```

```bash
# Linux / macOS
sha256sum GDO-PDF_1.1.0_amd64.AppImage
stat -c%s GDO-PDF_1.1.0_amd64.AppImage
```

Sube los instaladores al CDN **antes** de publicar el feed, con las URLs definitivas.

### 3. Firmar

```bash
node scripts/sign-update.mjs sign updates/manifest-1.1.0.json --out updates/feed-1.1.0.json
```

La clave privada se toma de `--key <ruta.pem>`, de la variable `GDO_UPDATE_PRIVATE_KEY` (PEM o Base64 PKCS#8/DER) o de `updates/signing-key.pem`. El script verifica la firma inmediatamente con la clave pública derivada. `--version` y `--released-at` permiten sobrescribir esos campos antes de firmar; `--key-id` fija el identificador del sobre.

### 4. Publicar el feed

Sube `feed-1.1.0.json` a una URL HTTPS estable, por ejemplo:

```text
https://cdn.tu-dominio.example/gdo-pdf/feed.json
```

Configura el servidor:

```env
GDO_UPDATE_FEED_URL=https://cdn.tu-dominio.example/gdo-pdf/feed.json
GDO_UPDATE_PUBLIC_KEY=<clave pública Base64 SPKI/DER>
GDO_UPDATE_KEY_ID=mi-clave-2027
GDO_UPDATE_CHANNEL=stable
```

Si no se define `GDO_UPDATE_FEED_URL`, el servidor lee el feed local indicado por `GDO_UPDATE_LOCAL_FEED` (por defecto `updates/feed.json`). En la app de escritorio empaquetada se puede apuntar esa variable a un recurso incluido en la instalación o dejar solo la URL remota.

Reinicia el servidor. `GET /api/updates/check?runtime=web&platform=web` debe devolver `update-available` si la versión publicada es mayor que la del servidor.

### 5. Actualizar la versión de la aplicación

- **Web:** cambia `version` en `package.json` raíz (o define `GDO_APP_VERSION`), compila y despliega. La app desplegada informará de esa versión como instalada. Mientras el feed esté por delante, la barra superior mostrará «Nueva versión X disponible · Actualizar ahora» (que recarga la página); cuando despliegues la nueva web, la versión coincidirá y la barra desaparecerá.
- **Escritorio:** el contenedor debe inyectar `window.gdoDesktop.version` con la versión instalada. El feed devuelve el activo de la plataforma cuando `payload.version > current`. El contenedor descarga por HTTPS, comprueba el SHA-256 y la firma del instalador (código de firma del sistema operativo) antes de instalar.

### 6. Rotar la clave pública

1. Genera un par nuevo en un directorio seguro: `node scripts/sign-update.mjs keygen --dir <ruta>`.
2. Firma el feed nuevo con la clave nueva.
3. Actualiza `GDO_UPDATE_PUBLIC_KEY` y `GDO_UPDATE_KEY_ID` en el servidor y reinicia.
4. Conserva la clave antigua solo si necesitas verificar feeds antiguos; el servidor actual solo admite una clave pública activa.

## Modo demo local

Sin `GDO_UPDATE_FEED_URL`, el servidor lee `updates/feed.json` (versión 1.0.0, firmada con la clave demo). La app no muestra nada especial mientras no haya una versión publicada mayor que la instalada. La clave pública demo está en `apps/server/src/config.ts` y su privada correspondiente se generó en `updates/signing-key.pem` (ignorada por git). **No uses esta clave para releases reales.**

Para probar el estado «actualización disponible» sin tocar producción:

```bash
# 1. Crea un manifiesto 1.1.0 y fírmalo con la clave demo
node scripts/sign-update.mjs sign mi-manifiesto-1.1.0.json --out feed-1.1.0.json

# 2. Sírvelo por HTTP local (cualquier servidor estático sirve)
# 3. Arranca otro GDO PDF apuntando a ese feed
# PowerShell:
$env:PORT='8788'; $env:GDO_UPDATE_FEED_URL='http://127.0.0.1:8899/feed.json'; node apps/server/dist/index.js
```

La validación permite `http://localhost`, `http://127.0.0.1` y `http://[::1]` para desarrollo; cualquier otra URL debe ser HTTPS.

## Pruebas automatizadas

`apps/server/test/updates.test.ts` cubre, entre otros:

- orden semver y canonicalización;
- feed local demo al día con firma verificada;
- feed remoto con actualización 1.1.0 para escritorio Windows (activo `.exe`) y para web (activo web);
- manifiesto manipulado después de firmar → `signature-invalid`;
- firma de otra clave → `signature-invalid`;
- URL de descarga sin HTTPS → `manifest-invalid`;
- fallo de red, HTTP 503 y canal inexistente;
- API HTTP: `/api/health` sin base de datos, `/api/updates/check` verificado, parámetros inválidos y 404.

```bash
npm test
```

## Buenas prácticas de producción

- Clave privada solo en el entorno de firma (CI con secretos, KMS o máquina aislada). Nunca en el frontend, en el repositorio ni en el CDN.
- Feed y binarios en HTTPS con certificado válido; el servidor no sigue redirecciones a `http://` ni permite URLs fuera de HTTPS.
- Publicar primero los binarios, luego el feed. Retirar un feed antiguo del CDN si hay que retirar una versión.
- No reutilizar `GDO_UPDATE_KEY_ID` para claves distintas.
- Añadir un canal `beta` separado (otro servidor o `GDO_UPDATE_CHANNEL=beta`) si se quieren pruebas cerradas.
- En escritorio, verificar siempre SHA-256 y la firma de código del instalador; el feed firmado autentica el manifiesto, no el binario descargado.
- El servidor cachea 5 minutos en memoria; si publicas una corrección urgente del feed, reinicia el proceso o espera a que expire.
