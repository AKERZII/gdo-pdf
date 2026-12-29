# GDO PDF

**Editor de PDF local de Galvanizadora De Occidente.**  
Grises como base, azul y rojo de marca como acentos. Sin base de datos y con actualizaciones firmadas que no piden permisos de administrador.

GDO PDF reúne en una sola aplicación el frontend y el backend bajo la marca **GDO PDF** de **Galvanizadora De Occidente (GDO)**: 14 herramientas para organizar, editar, firmar y convertir documentos. Los PDF se procesan en tu equipo (en la app de escritorio o en el navegador); el servidor no recibe, guarda ni indexa documentos. No hay base de datos, ni cuentas, ni historial.

La identidad visual parte del logotipo real de GDO (las letras G y D en azul y el eslabón O en rojo, tomado de la referencia de la empresa y limpiado como PNG transparente) y lo combina con una interfaz de grises neutros (`#f3f4f6`, `#ffffff`, `#151517`) donde el azul (`#0063b3`) y el rojo (`#ee1c3c`) actúan como colores secundarios. El logotipo se muestra sin caja ni fondo, integrado en la sidebar y el pie de página. El **icono de la app** (acceso directo, ventana de escritorio, instalador y favicon) es minimalista y monocromático: un cuadrado azul profundo (`#06386e`) de esquinas redondeadas con la palabra **PDF** en blanco y negrita, sin recuadros ni elementos adicionales.

![Inicio de GDO PDF](docs/capturas/inicio.png)

## Estado del proyecto

- ✅ **Web funcional** (React + Vite + TypeScript).
- ✅ **Backend propio** (Node + Express + TypeScript): salud, actualizaciones firmadas y servicio de la web compilada.
- ✅ **14 herramientas reales** que producen PDF, imágenes, texto o ZIP descargables.
- ✅ **Cero base de datos**: ni SQL, ni NoSQL, ni almacenamiento de archivos, ni sesiones persistentes.
- ✅ **Actualizaciones remotas** con manifiesto firmado Ed25519, verificación de firma, comparación semver y activos por plataforma. La app no tiene página ni tarjeta de actualizaciones: solo muestra una barra en la parte superior cuando hay una versión nueva disponible, con el botón **Actualizar ahora** para dar un clic e instalar.
- ✅ **Preparado para escritorio**: runtime detectable (`window.gdoDesktop`), API de actualizaciones por plataforma y guía de empaquetado.
- **Sin barra superior:** en escritorio (ventanas de 1025 px o más) la página empieza directamente arriba; se eliminó toda la franja superior (panecillo, icono y título, chip del documento, «Local» y versión). El documento activo se gestiona desde Inicio («Documento activo»: subir otro o quitar archivo), la versión aparece en el pie de la portada y, solo si hay una versión nueva, se muestra una barra en la parte superior con «Actualizar ahora». En móvil o tableta queda solo un botón de menú para abrir la barra lateral. En la app de escritorio, los controles de ventana ocupan la esquina superior derecha sobre una franja transparente que también sirve para arrastrar la ventana.
- **Créditos del desarrollador**: «Desarrollado por: Juan Pablo Garibay Ramírez — Desarrollador Jr.» aparece de forma discreta en el pie de la barra lateral (en todas las páginas) y en la línea inferior de la portada.
- ✅ **App de escritorio (Electron)** en `apps/desktop`: ventana sin barra de título del sistema (controles propios cuadrados de minimizar, maximizar y cerrar con efecto al pasar el cursor), backend local en `127.0.0.1`, diálogo nativo «Guardar como», instancia única e instalador NSIS por usuario para Windows (`npm run desktop:dist`), que se instala en `%LOCALAPPDATA%\Programs` sin pedir permisos de administrador.
- ✅ **Actualización automática** en escritorio: cuando hay una versión nueva aparece una barra en la parte superior; al pulsar «Actualizar ahora» se descarga el instalador desde GitHub Releases, se verifica SHA-256 y tamaño, se instala en silencio (por usuario, sin UAC) y se reabre GDO PDF. El actualizador limpia los instaladores temporales (`%TEMP%\gdo-pdf-updates`), los datos de usuario antiguos y la instalación 1.19.0 de `@gdo-pdfdesktop`; la instalación actual vive en `%LOCALAPPDATA%\Programs\GDO PDF`.
- ⏳ **Firma de código**: pendiente (el instalador aún no lleva Authenticode; ver [`docs/escritorio.md`](docs/escritorio.md)).

| Inicio | Editor de páginas |
| --- | --- |
| ![Inicio](docs/capturas/inicio.png) | ![Editor](docs/capturas/editor.png) |
| **Marca de agua** | **Icono de la app** |
| ![Marca de agua](docs/capturas/marca-de-agua.png) | ![Icono de la app](apps/desktop/build/icon.png) |
| **Editar texto** | **Editar texto · resultado** |
| ![Editar texto](docs/capturas/editar-texto.png) | ![Resultado de editar texto](docs/capturas/editar-texto-resultado.png) |

## Herramientas incluidas

| Categoría | Herramientas |
| --- | --- |
| **Organizar** | Editor de páginas (reordenar con arrastre o teclado, rotar, duplicar, eliminar, añadir páginas en blanco y otros PDF, deshacer/rehacer), Unir PDF, Dividir PDF (extraer rango, un PDF por página o bloques de N páginas), Comprimir PDF (sin pérdida o rasterizando a JPEG), Rotar PDF, Eliminar páginas |
| **Editar** | Editar texto (clic sobre un texto existente para reescribirlo en la página como en un procesador de textos: negrita, cursiva, subrayado, tachado, tipografía con buscador, tamaño, interlineado, color, alineación, fondo, eliminar/restaurar y deshacer/rehacer; además permite **añadir cuadros de texto nuevos** —la antigua herramienta «Añadir texto» está integrada aquí— e insertar imágenes PNG, JPG, WebP, GIF o BMP y editarlas en la página: mover, redimensionar, girar 90°, opacidad, capa delante/detrás del texto, duplicar y eliminar), Marca de agua (centrada, diagonal o mosaico; color, opacidad y tipografía), Numerar páginas (formato, posición 3×3, inicio, tamaño, margen y color), Metadatos (título, autor, asunto, palabras clave, creador y productor) |
| **Firmar** | Firmar PDF: dibujar con ratón/dedo, escribir el nombre con fuente manuscrita o subir una imagen (con opción de quitar el fondo blanco); la firma se mueve y redimensiona sobre la página real |
| **Convertir** | PDF a imágenes (PNG/JPG, 96–300 ppp), Imágenes a PDF (JPG, PNG, WebP, GIF, AVIF; A4, Carta o tamaño original), PDF a texto (.txt UTF-8) |

Detalles de implementación relevantes:

- Las superposiciones (texto, firma, marca de agua y numeración) se dibujan **en coordenadas visuales** y se transforman correctamente en páginas con `/Rotate` 90°, 180° o 270°.
- **Editar texto** detecta los bloques de texto con PDF.js (posición, líneas, tipografía, estilos y color), los muestra como cuadros editables sobre la página y, al aplicar, quita las órdenes de texto originales del content stream de la página, tapa el bloque con el fondo detectado y redibuja el texto nuevo en su sitio. **Conserva la tipografía original**: si la fuente incrustada del PDF cubre los caracteres nuevos la reincrusta tal cual; si no, usa la misma fuente instalada en Windows/Word (Arial, Calibri, Aptos, Georgia…), servida por el backend local y subseteada con HarfBuzz; si tampoco está instalada, usa la equivalente métrica incluida con la app (Carlito ≈ Calibri, Caladea ≈ Cambria, Liberation Sans ≈ Arial, subseteada con HarfBuzz) o la fuente estándar PDF equivalente (Helvetica, Times o Courier) para el resto de familias, con el mismo ajuste de línea que la vista previa. El panel derecho prioriza las **Herramientas de texto** (barra de formato grande con negrita, cursiva, subrayado, tachado y alineación; tamaño e interlineado ajustables en pasos de 0,05; color, fondo y tipografía). El selector **Tipografía** es un buscador desplegable que filtra al instante las **tipografías instaladas en Windows/Word** (Arial, Calibri, Cambria, Georgia, Segoe UI, Verdana, Tahoma, Century Gothic, etc., vía `/api/system-fonts/list`) y las fuentes estándar PDF: al elegir una fuente de Word, se incrusta en el PDF subseteada al texto del bloque (con variante negrita/cursiva instalada y sin `ccmp` para que los acentos españoles se dibujen y se extraigan bien) y la vista previa la muestra con esa misma fuente.
- **Ventana compacta de una sola pantalla:** en escritorio el editor ocupa toda la ventana bajo la barra superior, sin la cabecera grande ni scroll de página. Arriba queda una sola barra (páginas, **Añadir texto**, **Insertar imagen**, deshacer/rehacer y zoom), el marco central se estira hasta llenar el alto disponible y la hoja se ajusta a ese espacio (se ve bastante más grande que antes) sin scroll interno ni de ventana; abajo, en una sola fila, la indicación breve, el estado de cambios y **Aplicar cambios al PDF**. La columna derecha (unos 340–420 px según la ventana) lleva solo las herramientas de texto en formato compacto (tipografía, tamaño, interlineado, color, fondo y **Terminar edición**) y, si las hay, la lista de imágenes insertadas; no hay lista de bloques de texto ni tarjeta de archivo (el documento ya aparece en la barra superior y el texto se edita directamente sobre la hoja). En ventanas estrechas (menos de 1180 px) se recupera la cabecera y el diseño apilado.
- **La página completa, sin scroll:** la hoja se ajusta automáticamente al espacio disponible para verse entera al abrir el editor (zoom «Ajuste»); los botones −/+ amplían o reducen respecto a ese ajuste y, si se amplía, aparece el scroll normal.
- **Imprimir en todas las herramientas:** cada resultado (PDF, imágenes o texto) tiene un botón **Imprimir** junto a la descarga en `ResultPanel`, y el editor de páginas tiene el suyo en la cabecera. La impresión usa el diálogo del sistema con la misma salida que se descargaría: los PDF se rasterizan a 160 ppp y se ajustan a la hoja (una página por hoja, también con varios archivos como en Dividir), las imágenes se imprimen una por página y el texto extraído se imprime como texto real. Todo ocurre en el equipo, sin subir nada.
- **Atractivo principal, sin estridencias:** el editor de texto aparece como una entrada más de la barra lateral (solo icono y «Editor de texto», sin color, etiquetas ni subtítulos especiales), es la primera tarjeta del catálogo (idéntica a las demás, sin marco ni color especial), el botón principal con un documento activo es «Editar texto» y al subir un PDF desde el inicio se abre el editor de texto. El editor de páginas ya no tiene etiqueta «Beta» y vive dentro de **Herramientas → Organizar** como «Organizar páginas».
- **Añadir texto solo con el botón:** el texto nuevo se crea únicamente al pulsar **Añadir texto**; un clic (o doble clic) en una zona vacía de la página no crea ningún cuadro, solo termina la edición en curso. Un cuadro nuevo que se queda vacío al salir se descarta solo.
- **Edición orgánica, como en una hoja en blanco:** cada línea de un texto original tiene su propia zona de clic ajustada al texto, así que pulsar en un hueco o margen no selecciona nada y al pasar el ratón no aparece ningún recuadro ni resaltado azul: solo el cursor de texto. Al pulsar en un hueco entre párrafos de una región (una línea en blanco que solo separa párrafos), el cursor queda exactamente ahí, en esa misma línea, igual que al llegar con las flechas: se puede escribir en ese punto y lo escrito queda como un párrafo nuevo entre los existentes. Los textos ya modificados se dibujan con el alto real de su contenido (sin conservar el alto original), de modo que al acortarlos los párrafos siguientes suben justo debajo sin solaparse ni dejar huecos; un texto eliminado desaparece de la página como en Word y se recupera con deshacer (o con «Restaurar texto» mientras siga seleccionado). No hay panel «Textos de esta página» ni botón «Restablecer bloque»: todo se edita directamente sobre la hoja. Al volver a hacer clic sobre un texto ya modificado o sobre un cuadro nuevo, el cursor se coloca en la línea y el carácter pulsados, no al final del bloque. El texto original de todo bloque editado, seleccionado o desplazado se tapa con una máscara con margen suficiente para no dejar restos visibles.
- **Párrafos que fluyen (edición tipo Word):** al hacer clic sobre un texto original, el cursor se coloca en el punto pulsado (calculando línea y carácter con las métricas reales) y el párrafo se edita en su sitio **sin marco azul de bloque**. Si al escribir el párrafo crece o se acorta (o se elimina), los **párrafos siguientes de la misma columna** se desplazan automáticamente lo necesario, tanto en la vista previa como en el PDF final. Se consideran de la misma columna los bloques situados por debajo con al menos la mitad de su ancho solapado; los títulos/encabezados de la franja superior (10 %), los pies de la franja inferior (10 %) y las imágenes no se mueven. En el editor, el texto original de los párrafos desplazados se tapa con una máscara y se redibuja en su nueva posición; los párrafos nuevos y las imágenes flotan aparte. Al aplicar, los párrafos desplazados sin editar se envían a `applyTextEdits` como `followOnly` con su `stripRegion` original (se quita su texto de la posición antigua y se redibuja en la nueva con su misma tipografía); si la página está girada o no se puede limpiar el content stream, esos párrafos se dejan en su sitio para no duplicarlos. Esta función no se aplica a páginas con `/Rotate`.
- **Párrafos unificados en regiones (renglones como en Word):** los párrafos consecutivos de la misma columna y estilo (misma tipografía, tamaño, color, interlineado y alineación, o varias líneas centradas con el mismo centro como en una portada) se unen en una sola **región de texto continuo** que se edita como un texto seguido, sin lista de bloques. Al hacer clic en cualquiera de sus líneas se edita toda la región como un texto seguido, como en Word: el cursor cae en el punto pulsado, se escribe sin marco azul y, si la región crece, se acorta o se elimina, los párrafos siguientes de la misma columna se desplazan. La separación original entre párrafos se conserva con líneas en blanco y un interlineado ajustado, y las pilas centradas siguen centradas. Al aplicar, se quitan del PDF todos los bloques originales de la región (`stripRegions`) y se redibuja un solo texto en su lugar; las regiones solo desplazadas por el flujo se redibujan miembro a miembro en su nueva posición.
- **Añadir texto dentro de «Editar texto»:** el botón **Añadir texto** de la barra de la página crea un cuadro de texto nuevo (vacío) sobre la página actual, incluso en páginas escaneadas o sin texto extraíble. Se escribe directamente en la página, se mueve arrastrando el tirador superior o la propia vista previa, se le cambia el ancho con el tirador derecho y se formatea con las mismas herramientas de texto (tipografía de Word con buscador, tamaño, estilos, color, alineación, interlineado). El fondo es transparente por defecto o del color elegido (**Fondo del cuadro**), y los cuadros nuevos comparten con los textos editados y las imágenes el historial de deshacer/rehacer. Al aplicar se dibujan con `applyTextEdits` marcados como `inserted`: no quitan ni tapan el texto original y se pintan encima de los textos editados. La antigua herramienta **Añadir texto** ya no aparece como herramienta independiente; su ruta `/herramientas/add-text` redirige a «Editar texto».
- **Imágenes en «Editar texto»:** el botón **Insertar imagen** de la barra de la página añade una imagen PNG, JPG, WebP, GIF o BMP (WebP/GIF/BMP se convierten a PNG en el navegador; PNG y JPG conservan sus bytes originales) como objeto flotante: se arrastra para moverla, se redimensiona desde las cuatro esquinas (con Mayús, libre), se gira en pasos de 90°, se ajusta su opacidad, se elige si va **delante o detrás del contenido original de la página** (como «Detrás del texto» en Word), se duplica o se elimina (botón, tecla Supr o deshacer/rehacer). Mientras una imagen está seleccionada, el panel muestra **Editar imagen** (capa, ancho y alto en puntos, opacidad y rotación) en lugar de las herramientas de texto, y la tarjeta **Imágenes insertadas** permite volver a seleccionarlas aunque estén detrás del texto. Al aplicar, las imágenes «delante» se incrustan con `addImageOverlays` encima del contenido y las «detrás» con `addImageOverlaysBehind`, que anteponen su dibujo al content stream de la página para que el texto, las líneas y las imágenes originales queden por encima; ambas usan coordenadas visuales (también en páginas con `/Rotate`). En el editor el lienzo de la página se renderiza con fondo transparente para que una imagen «detrás» se vea realmente bajo el texto original mientras se trabaja, con un marco de selección y sus tiradores por encima. El resto de la página no se aplana.
- El editor mantiene las fuentes originales en memoria y reconstruye el PDF al aplicar, conservando el texto y los vectores (no rasteriza). En PDFs ya editados antes, los nombres de fuente con sufijo numérico (p. ej. `CenturyGothic-2668`) se normalizan a su familia real (`Century Gothic`) para reutilizar la fuente instalada en Windows o la vista previa, de modo que el texto no cambie de tipografía al volver a editarlo aunque se añadan caracteres nuevos.
- La compresión con pérdida rasteriza cada página a JPEG y lo advierte antes de aplicar; si el resultado no es más pequeño, se conserva el archivo original.
- Los documentos con contraseña se rechazan con un mensaje claro (no se fuerza la carga de PDF cifrados).
- Los resultados se encadenan: el PDF generado por una herramienta queda como documento activo para la siguiente.

## Inicio rápido

Requisitos: **Node.js 22 o superior** y npm.

```bash
npm install

# Desarrollo: API en http://localhost:8787 y web con recarga en caliente en http://localhost:5173
npm run dev

# Producción local: compila la web y sirve todo desde el backend en http://localhost:8787
npm run build
npm start
```

> En Windows, si PowerShell bloquea `npm.ps1`, usa `npm.cmd` (`npm.cmd install`, `npm.cmd run dev`, etc.).

Scripts de la raíz:

| Script | Qué hace |
| --- | --- |
| `npm run dev` | Levanta backend (`tsx watch`) y frontend (Vite) a la vez. |
| `npm run build` | Typecheck + build de la web, compilación del servidor y paquete de escritorio. |
| `npm start` | Sirve la web compilada y la API desde el servidor Express. |
| `npm run typecheck` | TypeScript estricto en web, servidor y escritorio. |
| `npm test` | Tests del backend (firma, semver, API, cache, errores). |
| `npm run desktop` | Compila y abre la app de escritorio (Electron) en desarrollo. |
| `npm run desktop:dist` | Compila y genera el instalador NSIS de Windows en `apps/desktop/release/`. |
| `npm run demo:pdf` | Regenera el PDF de ejemplo de la portada (`apps/web/public/demo/ejemplo-informe.pdf`). |

## Despliegue local en Windows (este PC)

Para dejar GDO PDF instalado y funcionando en un PC Windows como servidor local persistente:

```powershell
cd C:\Users\juanp\gdo-pdf
powershell -ExecutionPolicy Bypass -File scripts\deploy-local.ps1
```

El script:

1. Compila web y servidor (`npm run build`).
2. Registra el autoarranque silencioso al iniciar sesión en `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` con el nombre `GDOPDF` (no requiere administrador).
3. Arranca el servidor Node en segundo plano (`0.0.0.0:8787`, sin ventana) y espera a que `/api/health` responda.
4. Crea el acceso directo **GDO PDF** en el escritorio (archivo `.url` con el icono de la empresa).
5. Guarda la información del despliegue en `logs\deploy-info.txt`.

- **URL local:** `http://localhost:8787`
- **URL en la red local:** `http://<IP-del-PC>:8787` (por ejemplo `http://192.168.100.50:8787`).
- **Detener:** `powershell -ExecutionPolicy Bypass -File scripts\stop-gdo.ps1`
- **Desinstalar autoarranque y acceso directo:** `powershell -ExecutionPolicy Bypass -File scripts\stop-gdo.ps1 -Uninstall`
- **Recompilar y volver a desplegar:** `scripts\deploy-local.ps1` (o `-SkipBuild` si ya compilaste).
- **Abrir el puerto en el firewall** (solo si otro dispositivo de la red no puede entrar; requiere PowerShell como administrador): `powershell -ExecutionPolicy Bypass -File scripts\allow-firewall.ps1`.
- **Logs:** `logs\server.log` y `logs\server.err.log`.

## Estructura

```text
gdo-pdf/
├─ apps/
│  ├─ web/                       # Frontend React + Vite + TypeScript
│  │  ├─ public/
│  │  │  ├─ brand/gdo-logo.png   # Logotipo real de GDO (PNG transparente)
│  │  │  ├─ brand/gdo.ico        # Icono de la app en ICO (azul profundo, PDF blanco)
│  │  │  ├─ fonts/               # Carlito, Caladea y Liberation Sans (sustitutas métricas OFL)
│  │  │  ├─ demo/ejemplo-informe.pdf
│  │  │  └─ favicon.png          # Favicon de la app (azul profundo, PDF blanco)
│  │  └─ src/
│  │     ├─ components/          # Shell, sidebar, topbar, dropzone, PdfPageCanvas…
│  │     ├─ context/             # Documento, editor, toasts y actualizaciones
│  │     ├─ hooks/               # usePdfJs
│  │     ├─ lib/pdf/             # Motor pdf-lib + PDF.js: engine, convert, render, rangos, extracción/maquetación/eliminación de texto
│  │     ├─ lib/print.ts         # Preparación de la impresión (páginas, imágenes o texto) para el diálogo del sistema
│  │     ├─ pages/               # Inicio, Editor y Herramienta
│  │     ├─ tools/               # Implementación de las 14 herramientas (incluido el editor)
│  │     └─ styles/              # Tokens y CSS por capas (sin framework CSS)
│  └─ server/                    # Backend Express + TypeScript
│     ├─ src/
│     │  ├─ app.ts               # Rutas API, cabeceras, estáticos y fallback SPA
│     │  ├─ config.ts            # Variables de entorno y clave pública demo
│     │  ├─ index.ts             # Arranque y cierre ordenado
│     │  ├─ systemFonts.ts       # Catálogo de fuentes instaladas en Windows (Word)
│     │  └─ updates/             # Manifiesto, verificación Ed25519 y servicio con caché
│     └─ test/updates.test.ts    # Tests con node:test
│  └─ desktop/                   # App de escritorio (Electron + electron-builder)
│     ├─ src/main.ts             # Ventana, servidor local 127.0.0.1, IPC, seguridad
│     ├─ src/preload.ts          # window.gdoDesktop + diálogo nativo de guardado
│     ├─ scripts/build.mjs       # Empaqueta main/preload (backend incluido) con esbuild
│     ├─ electron-builder.yml    # Instalador NSIS (Windows) y configuración base mac/Linux
│     └─ build/icon.ico|png      # Icono de la app (azul profundo con PDF blanco)
├─ .github/workflows/desktop.yml # CI: instalador Windows al lanzar el workflow o tag v*
├─ scripts/
│  ├─ deploy-local.ps1           # Compila, configura autoarranque, arranca y crea acceso directo
│  ├─ serve-local.ps1            # Servidor en segundo plano (lo usa el autoarranque)
│  ├─ start-gdo-hidden.vbs       # Lanzador silencioso para el inicio de sesión de Windows
│  ├─ stop-gdo.ps1               # Detener / desinstalar autoarranque y acceso directo
│  ├─ allow-firewall.ps1         # Regla de firewall para acceso desde la red local (admin)
│  ├─ make-demo.mjs              # Genera el PDF de ejemplo
│  └─ sign-update.mjs            # keygen / sign de manifiestos (Ed25519)
├─ updates/
│  ├─ manifest.json              # Manifiesto de ejemplo 1.0.0
│  └─ feed.json                  # Sobre firmado que consume el servidor en local
├─ docs/
│  ├─ arquitectura.md
│  ├─ actualizaciones.md
│  ├─ escritorio.md
│  └─ capturas/
├─ .env.example
└─ package.json                  # Workspaces npm: apps/web, apps/server y apps/desktop
```

Más detalle en [`docs/arquitectura.md`](docs/arquitectura.md).

## Cómo se procesan los archivos

1. El navegador lee el PDF en memoria (`File.arrayBuffer()`), valida cabecera y estructura con `pdf-lib` y lo abre con PDF.js para las vistas previas.
2. Las herramientas ejecutan la transformación en el hilo principal del navegador (con progreso y estados de carga). No hay ninguna ruta de subida de archivos en el backend.
3. El resultado se entrega como `Blob` descargable generado con `URL.createObjectURL`. Los ZIP se montan con `fflate` en el cliente.
4. El documento activo vive solo en el estado de React. Al cerrar o recargar la pestaña se pierde, igual que un portapapeles.

El servidor solo expone:

| Método y ruta | Uso |
| --- | --- |
| `GET /api/health` | Estado, versión, `database: false`, `storage: "none"`. |
| `GET /api/updates/check` | Comprueba el manifiesto remoto firmado y devuelve si hay actualización. |
| `GET /api/system-fonts/list` | Lista las familias tipográficas instaladas en Windows (las que aparecen en Word) con sus estilos disponibles para el selector de «Editar texto». |
| `GET /api/system-fonts/resolve` | Devuelve una fuente instalada en Windows (del catálogo del registro, p. ej. Arial, Calibri, Georgia) para incrustarla al editar texto. Solo acepta nombres de fuente del catálogo. |
| `GET /*` (producción) | Sirve la web compilada y hace fallback a `index.html` para React Router. |

## Actualizaciones remotas

El flujo está implementado de extremo a extremo:

1. El feed remoto es un sobre `{ payload, signature, keyId }`. La firma Ed25519 cubre el `payload` canonicalizado (claves ordenadas recursivamente).
2. El servidor descarga el feed (o lee `updates/feed.json` en modo demo), valida el esquema, verifica la firma con la clave pública configurada y solo entonces compara versiones semver.
3. La app comprueba en silencio: si está al día (o falla la red) no muestra nada. Solo cuando hay una versión nueva disponible con paquete aparece una barra en la parte superior con el aviso «Nueva versión X disponible» y el botón **Actualizar ahora** (en web recarga la página; en escritorio descarga, verifica e instala el paquete de la plataforma sin pedir permisos de administrador).
4. La respuesta se cachea en memoria 5 minutos. No se guarda nada en disco ni en base de datos.
5. Cualquier firma inválida, URL de descarga sin HTTPS (salvo `localhost` en desarrollo) o manifiesto malformado se rechaza.

Prueba rápida del estado actual:

```bash
curl http://localhost:8787/api/updates/check?runtime=web&platform=web
```

El proyecto incluye un **feed de demostración** (`updates/feed.json`, versión 1.0.0) firmado con una clave de desarrollo cuya pública está en `apps/server/src/config.ts`. Las releases de producción se publican gratis con **GitHub Releases + GitHub Pages**: el workflow `.github/workflows/release.yml` se dispara con un tag `v*` y deja el feed firmado en `https://akerzii.github.io/gdo-pdf/feed.json` y el instalador en la release de GitHub. La configuración local de este PC (`.env`, ignorado por git) apunta a ese feed con la clave pública de producción (`gdo-release-2026`). El procedimiento completo, el contrato del manifiesto y los códigos de error están en [`docs/actualizaciones.md`](docs/actualizaciones.md).

## Variables de entorno

Copia `.env.example` a `.env` en la raíz. El servidor lo carga automáticamente si existe.

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `8787` | Puerto del servidor. |
| `HOST` | `0.0.0.0` | Interfaz de escucha. |
| `GDO_APP_VERSION` | versión de `package.json` | Versión que declara el servidor. |
| `GDO_UPDATE_FEED_URL` | — | URL del feed remoto firmado. Si se omite, se usa el feed local. |
| `GDO_UPDATE_LOCAL_FEED` | `updates/feed.json` | Ruta al feed firmado local (útil en escritorio o pruebas). La URL remota tiene prioridad. |
| `GDO_UPDATE_PUBLIC_KEY` | clave demo | Clave pública Ed25519 en Base64 (SPKI/DER) o 32 bytes crudos. |
| `GDO_UPDATE_KEY_ID` | `gdo-demo-2026` | Identificador informativo de la clave. |
| `GDO_UPDATE_CHANNEL` | `stable` | Canal que acepta el servidor. |
| `GDO_WEB_DIR` | `apps/web/dist` | Directorio de la web compilada. |

## Seguridad y privacidad

- **Sin base de datos ni telemetría.** No hay cookies de seguimiento, analytics ni historial de documentos.
- **Sin subida de archivos.** El backend no tiene `multipart`, ni directorio de subidas, ni almacenamiento temporal.
- **Cabeceras con Helmet:** CSP restrictiva (`default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `nosniff`, `Referrer-Policy: no-referrer`, etc.
- **API sin caché:** las respuestas de `/api` llevan `Cache-Control: no-store` y `X-GDO-Data-Policy`.
- **Actualizaciones:** firma Ed25519 obligatoria; los activos deben ser HTTPS y incluir SHA-256; tamaño máximo del feed 256 KB; timeout de red de 6 s.
- **Límites de archivo:** 150 MB por PDF y 40 MB por imagen; el procesamiento es local, así que el límite real depende de la memoria del dispositivo.
- **Dependencias actualizadas y auditoría limpia:** React 19, React Router 7, Vite 7, Express 5, Helmet 8, pdf-lib 1.17 y pdfjs-dist 6.5 (`npm audit --omit=dev` sin vulnerabilidades).
- No se incluyen credenciales reales. La clave privada de demostración (`updates/signing-key.pem`) está en `.gitignore` y nunca debe publicarse.

## Pruebas y calidad

```bash
npm run typecheck   # web + servidor, TypeScript estricto
npm test            # 10 tests del backend
npm run build       # build de producción
```

Los tests del backend cubren canonicalización, orden semver, feed local firmado, feed remoto con actualización disponible para escritorio, selección de activo por plataforma, rechazo de manifiesto manipulado, rechazo de URLs sin HTTPS, fallos de red/HTTP, canal inexistente, `/api/health` y parámetros inválidos de la API.

Además, la interfaz web se verificó en navegador real (Chromium) a 1440, 1024 y 390 px: carga del ejemplo, edición de páginas (rotar, duplicar, eliminar, página en blanco, añadir PDF, deshacer/rehacer, reordenar con teclado), todas las herramientas (incluida la edición de texto existente con formato, eliminación y sustitución sin duplicados), firma dibujada/escrita/subida, superposiciones en páginas rotadas, descargas y estados de actualización al día y con nueva versión.

## Limitaciones conocidas

- **No es un clon completo de Stirling PDF.** Es una implementación propia e independiente inspirada en su enfoque; no usa su código ni su marca.
- No incluye OCR, conversión a Office/HTML, redacción certificada, formularios AcroForm ni cifrado con contraseña.
- **Editar texto** trabaja sobre el texto seleccionable del PDF y mantiene la maquetación fija: no refluye el resto de la página, así que un bloque que crece puede tapar el contenido inferior; no edita texto rasterizado (escaneos) ni texto dentro de XObjects o páginas giradas (ahí el original se tapa con el color de fondo). La fuente original se conserva si el PDF la incluye y cubre los caracteres nuevos (o mediante Carlito/Caladea/Liberation Sans para Calibri/Cambria/Arial); en familias sin equivalente incluido (p. ej. Aptos, Georgia) se usa la fuente estándar PDF más cercana si la incrustada no cubre el texto. No admite emojis.
- La compresión con pérdida convierte las páginas en imagen: el texto deja de ser seleccionable (se avisa en la UI).
- Los metadatos XMP avanzados de algunos PDF pueden no reflejarse; se actualiza el diccionario Info estándar.
- Documentos muy grandes (más de ~200 páginas o cientos de MB) pueden consumir bastante memoria, ya que todo el procesamiento es local.
- El feed incluido es de demostración; no hay un servidor de actualizaciones público aprovisionado.

## App de escritorio (Electron)

La app de escritorio vive en `apps/desktop` y reutiliza la web y el backend actuales:

```powershell
npm install
npm run build
npm run desktop        # abre la ventana de Electron
npm run desktop:dist   # genera apps/desktop/release/GDO-PDF-Setup-1.0.0.exe
```

- Arranca Express dentro del proceso principal en `127.0.0.1` con un puerto libre (nunca queda expuesto a la red) y carga la web compilada.
- Inyecta `window.gdoDesktop = { runtime: 'desktop', platform, version }`, por lo que la app consulta `/api/updates/check` con `runtime=desktop` y su versión instalada.
- Los botones de descarga usan el diálogo nativo **Guardar como** (`dialog.showSaveDialog`); en web se mantiene la descarga del navegador.
- Seguridad: `contextIsolation`, `sandbox`, sin `nodeIntegration`, navegación restringida al origen local y enlaces externos abiertos fuera de la app.
- La **barra superior de actualización** (`UpdateBanner.tsx`) aparece únicamente cuando el feed firmado anuncia una versión nueva con instalador. Al pulsar «Actualizar ahora» se descarga, se verifica el SHA-256 y se ejecuta el instalador silenciosamente (`/S --updated --force-run`), cerrando y reabriendo la app. El instalador NSIS es de **un clic y por usuario** (`oneClick: true`, `perMachine: false`, `allowElevation: false`): se instala en `%LOCALAPPDATA%\Programs` y nunca pide permisos de administrador (UAC). Las actualizaciones se alojan gratis en GitHub: instalador en **GitHub Releases** y feed firmado en **GitHub Pages** (`https://akerzii.github.io/gdo-pdf/feed.json`); el workflow `.github/workflows/release.yml` publica ambos al empujar un tag `v*`. La firma de código queda pendiente. Detalles y roadmap en [`docs/escritorio.md`](docs/escritorio.md).

## Créditos

Inspirado en la idea de [Stirling PDF](https://www.stirlingpdf.com/); proyecto independiente sin afiliación con Stirling-Tools. Construido con React, Vite, pdf-lib, PDF.js, @pdf-lib/fontkit, HarfBuzz (harfbuzzjs), dnd-kit, fflate, lucide-react, Express y Helmet. Tipografías Manrope, Newsreader, JetBrains Mono y Caveat vía Fontsource (SIL Open Font License) y Carlito, Caladea y Liberation Sans para sustituciones métricas (SIL Open Font License, incluidas en `apps/web/public/fonts/`).
