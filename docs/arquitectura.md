# Arquitectura de GDO PDF

## Visión general

GDO PDF es una aplicación **cliente-first** con un backend mínimo y sin estado. Todo el trabajo pesado con documentos ocurre en el navegador; el servidor solo entrega la aplicación y responde a la comprobación de actualizaciones.

```mermaid
flowchart LR
  subgraph Navegador["Navegador (Web / futuro WebView de escritorio)"]
    UI["React 19 + React Router\nInicio · Editor · Herramientas · UpdateBanner"]
    CTX["Estado en memoria\nDocumento · Editor · Toasts · Updates"]
    PDFLIB["pdf-lib\norganizar · unir · dividir · marcar\nnumerar · texto · editar texto · firmar · metadatos"]
    PDFJS["PDF.js\nminiaturas · vistas previas\nPDF→imagen · compresión · texto"]
    ZIP["fflate\nZIP en cliente"]
    UI --> CTX
    CTX --> PDFLIB
    CTX --> PDFJS
    CTX --> ZIP
  end

  subgraph Servidor["Backend Express (sin base de datos)"]
    API["/api/health"]
    UPD["/api/updates/check\nvalidar · verificar Ed25519 · semver · caché 5 min"]
    STATIC["Estáticos + fallback SPA\n(apps/web/dist)"]
    API --- UPD
  end

  FEED[("Feed remoto HTTPS\n{ payload, signature, keyId }")]
  UI -- "fetch /api/updates/check" --> UPD
  UPD -- "fetch + verificación" --> FEED
  UI -- "carga la app" --> STATIC
```

- **No hay base de datos.** No hay ORM, migraciones, tablas, ficheros de usuarios ni sesiones.
- **No hay subida de documentos.** El backend no acepta `multipart/form-data` ni archivos.
- **Un solo origen en producción.** Express sirve la SPA y la API en el mismo puerto; en desarrollo Vite hace proxy de `/api` al servidor.

## Frontend (`apps/web`)

### Stack

| Pieza | Uso |
| --- | --- |
| React 19 + TypeScript estricto | UI y estado |
| Vite 7 | Desarrollo y build |
| React Router 7 | Rutas `/`, `/editor` y `/herramientas/:toolId` (cualquier otra redirige a `/`) |
| pdf-lib 1.17 + @pdf-lib/fontkit | Crear/modificar PDF: copiar páginas, rotar, dibujar texto e imágenes, metadatos e incrustar fuentes originales |
| HarfBuzz (harfbuzzjs) | Subsetting de fuentes en el navegador (WASM) para las equivalentes métricas Carlito/Caladea/Liberation Sans |
| pdfjs-dist 6.5 | Renderizar páginas a canvas, extraer texto, miniaturas y rasterizado |
| @dnd-kit | Reordenación accesible de páginas (puntero + teclado) |
| fflate | ZIP de resultados múltiples (imágenes, PDF divididos) |
| lucide-react | Iconografía |
| Fontsource | Manrope, Newsreader, JetBrains Mono y Caveat, servidas localmente |

### Estado y flujo de datos

```text
DocumentProvider (archivo activo en memoria)
   └─ file: { id, name, bytes, pageCount, size, origin }
        │
        ├─ origin "upload": lo sube el usuario → el Editor lo carga como fuente
        ├─ origin "tool":   lo produce una herramienta → el Editor se reinicializa con él
        └─ origin "editor": lo produce «Aplicar cambios» → el Editor NO se reinicializa

UpdateProvider (independiente)
   └─ health + /api/updates/check en silencio; runtime detectado (web | desktop)
      solo expone data, runtime y appVersion; el único aviso es UpdateBanner (si hay versión nueva)

EditorProvider (depende del documento activo)
   ├─ sources: Map<sourceId, { bytes, pdf: PDFDocument }>
   ├─ jsDocs:  Record<sourceId, PDFDocumentProxy>   (caché de miniaturas)
   ├─ pages:   [{ id, sourceId | null, sourceIndex, extraRotation }]
   ├─ past / future: pilas de deshacer/rehacer (máx. 50)
   └─ appliedSignature: JSON de las páginas ya exportadas → isDirty
```

Puntos clave:

- **Fuentes múltiples:** al añadir otro PDF dentro del editor se registra una nueva fuente y se añaden sus páginas al final; no hace falta fusionar bytes previamente.
- **Página en blanco:** `sourceId: null`; al exportar se crea una página A4 y se le aplica `extraRotation` si procede.
- **Aplicar cambios:** `exportEditedPdf` crea un PDF nuevo, copia cada página en el orden actual, le suma su rotación extra y conserva título/autor de la primera fuente. Después actualiza el documento activo con `origin: 'editor'`.
- **Salida segura del editor:** si hay cambios sin aplicar y el usuario navega fuera del editor, el Sidebar llama a `flushIfDirty()` y aplica antes de navegar. El botón «Descargar PDF» aplica y descarga en una sola operación.
- **Miniaturas perezosas:** `PdfPageCanvas` mide su contenedor con `ResizeObserver`, renderiza con `IntersectionObserver` (solo lo visible + margen) y cancela tareas con `AbortController`. Los documentos PDF.js se comparten por fuente en `lib/pdf/sourceCache.ts`.

### Motor PDF (`src/lib/pdf`)

| Archivo | Responsabilidad |
| --- | --- |
| `engine.ts` | Carga/validación, exportación del editor, unir, extraer, eliminar, rotar, metadatos, marca de agua, numeración, texto libre, edición de texto existente (`applyTextEdits`) y firma. Incluye la transformación de coordenadas visuales a PDF para páginas rotadas. |
| `textExtract.ts` | Extracción de bloques de texto editables con PDF.js: agrupa fragmentos en líneas y párrafos, detecta tipografía, negrita/cursiva, alineación, color de texto y color de fondo muestreado del render. |
| `textLayout.ts` | Métricas de fuentes estándar y del navegador, ajuste de línea por palabras (y rotura de palabras largas), alineación y posición de líneas base compartidas entre la vista previa y la exportación. |
| `textRemoval.ts` | Escáner conservador de content streams PDF que elimina las órdenes de mostración de texto (`Tj`, `TJ`, `'`, `"`) cuyos orígenes caen dentro de los bloques editados, para que el texto original no quede duplicado en el PDF de salida, y anota qué recurso `/Font` usa cada región. |
| `textFonts.ts` | Lee los recursos `/Font` de cada página (incluidas fuentes incrustadas `FontFile2`/`FontFile3`), clasifica familia/estilos, asocia cada bloque con su fuente original y busca variantes negrita/cursiva para conservar la tipografía al editar. |
| `fontSubset.ts` | Subconjunto de fuentes con HarfBuzz (WASM) para las fuentes originales del sistema y las equivalentes Carlito/Caladea/Liberation Sans antes de incrustarlas con pdf-lib; se carga de forma perezosa solo si se necesitan. |
| `systemFonts.ts` | Cliente del endpoint `/api/system-fonts/resolve` que obtiene la fuente instalada en Windows correspondiente al bloque (con caché por fuente y estilo). |
| `convert.ts` | Comprimir (sin pérdida / rasterizado JPEG), PDF→imágenes, imágenes→PDF, PDF→texto y ZIP. |
| `render.ts` | Carga perezosa de `pdfjs-dist`, configuración del worker con `?url` de Vite, render a canvas con DPR y cancelación, errores amigables (PDF con contraseña, dañado). |
| `ranges.ts` | Parser de rangos `1-3, 5` con validación en español, selección formateada, bloques y numeración. |
| `sourceCache.ts` | Caché por fuente de documentos PDF.js; se limpia al cambiar de archivo. |

#### Coordenadas en páginas rotadas

PDF.js y los lectores muestran una página con `/Rotate` como una página girada, pero el contenido de pdf-lib se dibuja en coordenadas sin girar. Para que textos, marcas de agua, números y firmas queden **derechos y en la posición visual elegida**, el motor:

1. Calcula las dimensiones visuales (`vw`, `vh`) según la rotación de la página.
2. Convierte el punto visual (x derecha, y hacia abajo) a coordenadas PDF:

   | `/Rotate` | x PDF | y PDF | Rotación al dibujar texto |
   | --- | --- | --- | --- |
   | 0° | vx | h − vy | 0° |
   | 90° | vy | vx | 90° |
   | 180° | w − vx | h − vy | 180° |
   | 270° | w − vy | h − vx | 270° |

3. Para imágenes (firma), dibuja con `drawImage` anclado y rotado de forma equivalente, ajustando el rectángulo normalizado.
4. Para marcas de agua diagonales y mosaicos suma el ángulo visual extra a la rotación de la página.

Esta lógica está verificada con páginas a 0° y 90° en el navegador (firma, texto libre, marca de agua y numeración) y las fórmulas de 180°/270° son las transformaciones inversas simétricas.

### Herramientas

- `src/tools/registry.ts` define las 14 herramientas (incluido el editor): id, nombre, descripción, categoría, icono, tinte y ruta.
- `EditTextTool.tsx` implementa la edición de texto existente: textarea superpuesta sobre cada bloque con la tipografía original, panel de **Herramientas de texto** siempre visible (deshabilitado hasta seleccionar un bloque) con barra de formato grande (negrita, cursiva, subrayado, tachado y alineación), tamaño, interlineado (pasos de 0,05; se aplica al dibujar y a la vista previa), color, fondo, historial propio (deshacer/rehacer), eliminar/restaurar y aplicación con `applyTextEdits`. `FontPicker.tsx` es el selector de tipografía con buscador (filtra sin distinguir mayúsculas ni acentos, con navegación por teclado ↑ ↓ Enter Esc y vista previa de cada fuente). Antes de dibujar el texto nuevo, `stripOriginalTextFromPage` quita del content stream las órdenes de texto originales del bloque; si la página está girada, el stream no se puede interpretar o el texto vive en un XObject, se mantiene el rectángulo de fondo como respaldo visual. Al aplicar, `applyTextEdits` elige por bloque la fuente incrustada original (si cubre el texto nuevo), su equivalente métrica Carlito/Caladea/Liberation Sans subseteada con HarfBuzz, o la fuente estándar PDF equivalente. El selector **Tipografía** permite conservar la original, elegir cualquiera de las tipografías instaladas en Windows/Word que devuelve `/api/system-fonts/list` (se descarga la variante negrita/cursiva adecuada, se subsetea con HarfBuzz y se incrusta en el PDF con `ccmp` desactivado para no perder acentos; se admiten TTF, OTF y colecciones TTC como Cambria) o usar Sans/Serif/Mono estándar. El tachado se dibuja como una línea a media altura de las letras, igual que el subrayado. `imageObject.ts` reúne el modelo de una imagen insertada y sus operaciones geométricas (rectángulo inicial, mover, redimensionar proporcional o libre, girar 90°, cambiar ancho/alto en puntos y duplicar), además de preparar el archivo (PNG/JPEG originales u otros formatos convertidos a PNG). `ImageInspectorCard.tsx` es el panel contextual **Editar imagen** (ancho/alto, opacidad, rotación, capa delante/detrás, duplicar, restablecer y eliminar). Las imágenes insertadas comparten con los textos el historial de deshacer/rehacer (`WorkspaceSnapshot`: ediciones + imágenes). Al aplicar, las imágenes «delante» se añaden al final del content stream con `addImageOverlays` y las «detrás» se anteponen con `addImageOverlaysBehind` (un content stream nuevo al principio de `/Contents`, con su XObject y ExtGState de opacidad), de modo que el contenido original de la página queda por encima; ambas usan `visualImageMatrix`, una matriz afín visual que soporta giros de 90° y páginas con `/Rotate`. Para que la capa «detrás» se vea fielmente en el editor, `PdfPageCanvas` admite `transparent` (`renderPageToCanvas` con canvas alfa y sin relleno blanco): la imagen se pinta bajo el lienzo y el texto original queda encima; si la imagen de atrás está seleccionada, se dibuja solo un marco transparente con tiradores por encima. La capa de bloques de texto deja pasar el clic en las zonas vacías para poder seleccionar imágenes de atrás.
- `src/pages/ToolPage.tsx` mapea `:toolId` al componente correspondiente; una ruta desconocida vuelve al inicio. `/herramientas/add-text` redirige a `/herramientas/edit-text` porque **Añadir texto** se fusionó en **Editar texto** (se eliminó `AddTextTool.tsx` y `addTextOverlays` del motor).
- **Flujo de párrafos tipo Word (`textFlow.ts`):** `estimateTextHeight` mide con un canvas las líneas que ocupará un párrafo editado (misma pila CSS que la vista previa) y `estimateFlowDelta` calcula la diferencia de alto frente al texto original (0 si solo cambian color/alineación). `computeFlowShifts` desplaza los bloques situados debajo en la misma columna (`isFlowFollower`: solape horizontal ≥ 50 % del ancho menor, excluyendo la franja superior e inferior del 10 %); `EditTextTool` aplica esos desplazamientos a `effectiveBlocksByPage` (posición, `firstBaselineY` y `lines`), dibuja una máscara `.text-flow-mask` sobre la posición original y muestra los párrafos desplazados como vista previa (`is-flow-preview`) aunque no estén editados. `caretIndexFromPoint` traduce el clic a un índice de carácter (línea más cercana + medida del prefijo) para colocar el cursor donde se pulsa. En `run()`, los bloques editados usan la posición efectiva y, si se han desplazado, `stripRegion` con su rectángulo original; los párrafos solo desplazados se envían como `followOnly` con `stripRegion`, y `applyTextEdits` quita su texto original en la región antigua y lo redibuja en la nueva (si `stripOriginalTextFromPage` falla en esa página, `strippedPages` hace que se omitan para no duplicarlos). El flujo se desactiva en páginas con `/Rotate`. Los editores originales usan la clase `is-inline-text` (sin marco azul) y los cuadros nuevos `is-new-text`.
- **Nombres de fuente con sufijo numérico (`textFonts.ts`, `apps/server/src/systemFonts.ts`):** al reincrustar fuentes, algunas quedan como `CenturyGothic-2668`; `stripSyntheticFontSuffix` (cliente) y `parseBaseFont` (servidor, ignora tokens numéricos) recuperan `CenturyGothic` / `Century Gothic` para la pila CSS de la vista previa y para resolver la fuente instalada en Windows con `resolveSystemFont`, que después se subsetea con HarfBuzz al texto exacto. Así, al volver a editar un PDF ya generado por la app y añadir caracteres que no estaban en el subconjunto incrustado, se usa la Century Gothic instalada en lugar de caer a Helvetica.
- **Ajuste de página y cursor en huecos (`EditTextTool.tsx`, `textFlow.ts`):** `stageScrollRef` + `stageViewport` miden `clientWidth/clientHeight` menos relleno del marco; `fitStageWidth = min(anchoútil, altoútil · anchoPágina/altoPágina) − 2` y `stageMaxWidth = fitStageWidth * zoom`, con `zoom = 1` = «Ajuste» (página completa visible sin scroll; 0,75×–2,5× con −/+). El clic en una zona vacía del escenario solo llama a `clearSelection()`: no crea cuadros de texto (para añadir texto está el botón «Añadir texto»). `BlockTextarea` no reubica el cursor tras un clic: el textarea nativo coloca el cursor donde se pulsa, también en las líneas en blanco que separan los párrafos de una región, de modo que hacer clic en el hueco y escribir añade un párrafo nuevo exactamente igual que llegar con las flechas. En las vistas previas (textos ya modificados y cuadros nuevos), `beginEditAtPoint` fija `pendingCaretRef` con `caretIndexFromFlowPoint` (`wrapFlowLines` replica el ajuste de líneas con `measureText`, respeta `\n`, calcula el borde superior desde `firstBaselineY`; si la línea pulsada está en blanco devuelve el inicio de esa línea y, si tiene texto, mide el prefijo según la alineación `edit.align ?? block.align`).
- **Editor de texto como atractivo principal, con discreción (`Sidebar.tsx`, `HomePage.tsx`, `layout.css`, `home.css`):** la barra lateral muestra «Editor de texto» como un `.side-link` normal (sin clase ni color especial) y lo excluye de la lista de herramientas; «Organizar páginas» (el editor de páginas) ya no está en la navegación principal ni lleva etiqueta «Beta»: aparece dentro de «Herramientas → Organizar»; `HomePage` abre el editor de texto al subir un PDF (`navigate('/herramientas/edit-text')`), el botón principal de la tarjeta de documento activo es «Editar texto», el catálogo ordena `edit-text` primero y su `ToolCard` es exactamente igual que el resto (sin clase ni estilo especial, para no confundir con una selección). La portada conserva su titular original.
- **Ventana de una sola pantalla en «Editar texto» (`tools.css`, `EditTextTool.tsx`):** en pantallas ≥ 1181 px `.tool-page.text-editor-page` mide `calc(100dvh - var(--topbar-h) - 26px)` y usa márgenes negativos (`-18px -16px -50px`) para anular el relleno de `.app-main`; la cabecera grande (`ToolHeader`) se oculta (queda como `.text-editor-mobile-head` en ventanas estrechas) y `FileContextCard` se omite porque el documento ya está en el chip de la barra superior. `.text-editor-layout` pasa a 2 columnas de altura completa (`minmax(0,1fr)` + `clamp(340px, 26vw, 420px)`), `.text-stage-panel` es flex en columna con `.text-stage-scroll { flex: 1; min-height: 0 }` y el pie `.text-stage-footer` (indicación breve + estado + botón Aplicar) sustituye a la pista larga y a `.form-actions`. La columna `.text-edit-side` es flex sin desbordamiento: `.text-format-card` se compacta (paddings, tipografía, steppers y swatches más pequeños, sin `field-hint`), solo queda además `.image-objects-card` cuando hay imágenes (`max-height: 38%`, lista interior con `overflow-y: auto`; el panel «Textos de esta página» se eliminó) y el botón «Restablecer bloque» se quitó de `.format-actions`, que solo muestra «Terminar edición». El efecto de `stageViewport` mide directamente `clientWidth/clientHeight` menos relleno del marco (sin fórmula de `72vh`); en el diseño apilado (< 1181 px) el marco tiene `height: min(62vh, 560px)` fija para que el ajuste no dependa del contenido.
- **Edición orgánica en `EditTextTool.tsx` y `textFlow.ts`:** los bloques originales sin editar ya no se dibujan como un único botón del tamaño del rectángulo, sino como una zona `.text-hit-line` por línea (`left`/`top`/`width`/`height` derivados de `lines[]`), de modo que los huecos y márgenes no son clicables. Las zonas `.text-hit` y las vistas previas `.text-block-preview` no pintan borde, fondo ni contorno al pasar el ratón o al enfocarlas (solo `cursor: text`), para que la edición se vea como escribir directamente en la hoja y no como bloques. Al hacer clic fuera del texto, el escenario solo deselecciona (`clearSelection`); `addNewTextBlockAt` y el antiguo doble clic para crear cuadros se eliminaron: añadir texto es exclusivo del botón «Añadir texto». `discardEmptyNewText` elimina los cuadros nuevos vacíos y sin formato al salir (`endTextEditing`, `clearSelection`, `selectBlock`). `sourceAlignedBox` devuelve `minHeight: 8` para todo (el alto lo marca el contenido), las máscaras `.text-flow-mask` cubren cualquier bloque editado, seleccionado o desplazado con 2–3 pt de margen extra, y los textos eliminados no dibujan nada en la página (se recuperan con deshacer o con «Restaurar texto» mientras siguen seleccionados).
- **Regiones de párrafos unificados (`buildFlowRegions` en `textFlow.ts`):** agrupa los bloques de una página en regiones de texto continuo. Dos bloques consecutivos se unen si están en la misma columna (mismo borde izquierdo, mismo borde derecho o mismo centro si la pila está centrada —`looksCentered`: `align === 'center'`, o bloques `left` centrados en la página y de ancho < 80 %—) y comparten estilo (familia, `sourceFont.baseFont`, tamaño ±0.5, negrita, cursiva, color, color de fondo, alineación efectiva e interlineado ±0.08), con una separación vertical entre 0.75 y 3.5 líneas y fuera de las franjas superior e inferior del 10 %. Cada región crea un bloque sintético `isRegion` cuyo texto une los párrafos con `\n` repetido tantas veces como líneas de separación redondeadas (mínimo 1), con `align: 'center'` si la pila está centrada y un `lineHeightFactor` ajustado por mínimos cuadrados (`Σ(n·gap)/Σ(n²·fs)`) para reproducir la separación original; la primera línea base se mantiene exactamente (`first.firstBaselineY`) y el borde superior de la región se deriva de ella. `flowUnitsByPage` sustituye los miembros por la región para el cálculo del flujo (con `height` ampliado hasta `originalBottom`), de modo que la región puede crecer/acortarse y desplazar a las siguientes o ser desplazada entera como seguidora; en ese caso `followPayloads` emite cada miembro por separado con el mismo desplazamiento y su `stripRegion` original. En `EditTextTool`, `renderItemsByPage` dibuja la región como bloque único cuando está activa o seleccionada (`renderRegionBlock`: `BlockTextarea` sin marco si está seleccionada, vista previa `is-region-preview`, o nada si está eliminada) y como bloques sueltos en caso contrario; las máscaras `.text-flow-mask` tapan todas las posiciones originales de los miembros y `caretLocationFromPoint` + `region.lineStarts` traducen el clic en un miembro a un índice dentro del texto unificado; `isModified` para regiones tiene en cuenta el texto, el formato y `deleted`. No hay lista lateral de textos (`pageListItems`/`selectListBlock` se eliminaron). En `run()`, una región modificada se envía a `applyTextEdits` con `stripRegions` (rectángulos originales de todos sus miembros) y posición/línea base efectivas; `stripOriginalTextFromPage` acepta `stripRegions` y devuelve el uso de fuentes por edición (`RegionFontUsage[]`) para que el texto unificado herede la fuente dominante de su región.
- **Sin barra superior (`TopBar.tsx`, `layout.css`):** en escritorio (≥ 1025 px) no se renderiza ninguna barra: `TopBar` solo muestra `.topbar-mobile` (cabecera sticky de 44 px con el botón de menú, visible con `@media (max-width: 1024px)`), `.window-drag-strip` (franja fija transparente de 44 px entre la barra lateral y los controles de ventana con `-webkit-app-region: drag`, solo en escritorio) y `.window-controls` (tres botones cuadrados de 44×44 con hover). Se eliminaron el panecillo «GDO PDF / …», el icono/título de página, el chip del documento y las píldoras «Local» y versión (`.topbar`, `.topbar-title`, `.local-pill`, `.version-pill` ya no se usan). En la app de escritorio `html.is-desktop .app-main` reserva `padding-top: 56px` para no quedar bajo los controles y `.tool-page.text-editor-page` ajusta su alto a `calc(100dvh - 58px)` con `margin-top: -12px`; en web el editor mide `calc(100dvh - 26px)`. `.editor-toolbar`/`.editor-inspector` usan `top: 12px` en web, `56px` en escritorio y `calc(var(--topbar-h) + 12px)` en móvil.
- **Aviso de actualización (`UpdateBanner.tsx`, `update-banner.css`):** se eliminaron la página `/actualizaciones` (`UpdatesPage.tsx` y `updates.css`), la tarjeta «Actualizaciones» de la barra lateral (y su botón `.side-update`) y el enlace del pie de portada. `UpdateProvider` sigue consultando `/api/health` y `/api/updates/check` al cargar, cada 6 h y al volver a la pestaña (si pasaron más de 30 min), pero no muestra nada si está al día o si falla. `AppShell` renderiza `<UpdateBanner />` dentro de `.app-column`, antes de `<main>`, y añade la clase `has-update-banner`; la barra solo existe cuando `data.status === 'update-available'` y hay `asset`. Aspecto: barra azul de 44 px (`position: sticky; top: 0`) con icono, texto «Nueva versión X disponible» y botón «Actualizar ahora»; al pulsarlo en escritorio llama a `window.gdoDesktop.installUpdate`, muestra el progreso en la propia barra («Descargando… N %», «Verificando la firma…», «Instalando y reiniciando…») y, si falla, se tiñe de rojo con «Reintentar» y enlace «Descargar»; en web recarga la página. En escritorio la barra se coloca bajo la franja de 44 px de los controles (`top: 44px; margin-top: 44px`); con la barra visible `.has-update-banner .app-main` usa `padding-top: 14px`, el editor de texto mide `calc(100dvh - 116px)` en escritorio y `calc(100dvh - 72px)` en web, y `.editor-toolbar`/`.editor-inspector` se pegan a `100px`/`56px`; en móvil/tableta (≤ 1024 px) la barra deja de ser sticky y se desplaza con la página. La versión de la app se muestra en el pie de la portada (`HomePage.tsx`).
- **Cuadros de texto nuevos en `EditTextTool.tsx`:** el botón **Añadir texto** crea un `ExtractedTextBlock` sintético con `isNew: true` (sin fuente original, anclado por la esquina superior izquierda, `keepOriginalFont: false`), que se guarda en `newBlocks` y en el historial (`WorkspaceSnapshot`: edits + images + newBlocks). Se escribe con el mismo `BlockTextarea` (placeholder «Escribe aquí…»), se mueve arrastrando el tirador superior o la vista previa (umbral de 5 px para distinguir clic de arrastre) y se redimensiona en ancho con el tirador derecho; los gestos comparten `beginEditGesture`/`commitEditGesture`. `sourceAlignedBox` los ancla arriba y `run()` calcula su línea base con `baselineRatio`. Se envían a `applyTextEdits` con `inserted: true` (no se incluyen en `stripOriginalTextFromPage`, no tocan el texto original) y `transparentBackground` (fondo opcional); se ordenan después de los textos existentes para dibujarse encima, igual que en la vista previa. En el panel, el bloque de fondo cambia a **Fondo del cuadro** con opción **Sin fondo**; no hay lista de textos en el editor.
- `src/tools/shared.tsx` concentra el patrón común: `useOperation` (estado busy/error/progreso/resultado), `ResultPanel` (descarga única/ZIP, **Imprimir**, vista previa, abrir en editor, reiniciar), `FileContextCard`, `ErrorBanner`, `RunProgress` y `useToolFormKey`.
- **Impresión (`src/lib/print.ts`, `styles/print.css`):** disponible en cada herramienta desde `ResultPanel` (botón **Imprimir** junto a la descarga) y en la cabecera de `EditorPage` (que imprime el PDF exportado con `applyChanges`). `printOutputFiles` crea un `.print-root` oculto en pantalla y, según el tipo de archivo, rasteriza cada página PDF con PDF.js a 160 ppp (JPEG), convierte las imágenes a data URL o escribe el texto como `<pre>`; después llama a `window.print()`. `@media print` oculta el resto del documento (`body > *:not(.print-root)`), usa `@page { margin: 8mm }` y muestra cada `.print-page` ajustada a la hoja con salto de página (sin páginas en blanco extra). Al cerrar el diálogo (`afterprint`) se retira el contenedor. En la app de escritorio se abre el diálogo de impresión de Chromium/Electron con las impresoras del sistema.
- `useToolFormKey` evita que el formulario se desmonte cuando la propia herramienta reemplaza el documento activo, pero sí lo reinicia si el usuario elige otro archivo externamente.

Para añadir una herramienta nueva: crear el componente, añadirlo a `TOOL_COMPONENTS` y declarar su entrada en `registry.ts`. La sidebar, el catálogo, el buscador y la ruta se actualizan solos.

### Diseño visual

- **Paleta:** grises neutros como base (tinta `#151517`, papel `#f3f4f6`, superficies blancas, bordes `#e2e4e8`) y los colores de marca de Galvanizadora De Occidente como acentos secundarios: azul (`#0063b3`) para acciones, selección y estados correctos; rojo (`#ee1c3c`) para la marca, énfasis editorial, avisos y acciones destructivas.
- **Logotipo:** el logo real de Galvanizadora De Occidente (`apps/web/public/brand/gdo-logo.png`, PNG transparente obtenido de la referencia de la empresa) se muestra directamente sobre la sidebar oscura y el pie de página, sin caja ni fondo, acompañado de la etiqueta «PDF». El icono de la app (ventana de escritorio, instalador, `brand/gdo.ico` y `favicon.png`) es minimalista y monocromático: cuadrado azul profundo (`#06386e`) de esquinas redondeadas con «PDF» en blanco y negrita, sin recuadros ni elementos adicionales. Sin violetas, naranjas ni verdes.
- **Tipografía:** Newsreader (display serif editorial) + Manrope (UI) + JetBrains Mono (etiquetas técnicas y código) + Caveat (firma manuscrita). Todo servido localmente, sin peticiones a Google Fonts.
- **Layout:** sidebar oscura fija en escritorio, drawer con backdrop en ≤1024 px; topbar translúcida; tarjetas de herramienta con elevación al pasar el ratón; foco visible; soporte de `prefers-reduced-motion`.
- **Estados:** loading skeletons, drops con drag-over, toasts, banners de error, estados vacíos ilustrados y resultados con vista previa real del PDF generado.

## Backend (`apps/server`)

### Express 5 + Helmet + compression

`app.ts` construye la aplicación con `createApp({ version, updateService, webDist })`, lo que permite testearla sin abrir puertos fijos.

Orden de middlewares:

1. `helmet` con CSP estricta, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, etc. Se desactiva `Cross-Origin-Embedder-Policy` para no interferir con blob URLs y workers de PDF.js.
2. `compression` (gzip/brotli).
3. `express.json({ limit: '16kb' })`.
4. Prefijo `/api` con `Cache-Control: no-store` y `X-GDO-Data-Policy: stateless; no-database; no-document-storage`.
5. Rutas API.
6. 404 JSON para `/api/*`.
7. Estáticos de `apps/web/dist`: assets con hash → `max-age=31536000, immutable`; HTML → `no-cache`.
8. Fallback SPA para cualquier GET no-API.
9. Manejador de errores que no filtra trazas.

### Módulo de actualizaciones (`src/updates`)

| Archivo | Responsabilidad |
| --- | --- |
| `manifest.ts` | Tipos, canonicalización JSON estable, comparación semver, validación estricta del payload y del sobre. |
| `verify.ts` | Carga de clave pública Ed25519 (SPKI/DER Base64 o 32 bytes crudos) y verificación de firma. |
| `service.ts` | `createUpdateService`: lectura del feed remoto o local, caché con TTL, validación de runtime/plataforma/canal, comparación de versiones y construcción de la respuesta. |
| `app.ts` | Rutas `GET /api/updates/check` y `GET /api/system-fonts/resolve`, y traducción de errores a códigos HTTP. |
| `systemFonts.ts` | Catálogo de fuentes instaladas en Windows leído del registro (HKLM/HKCU): resuelve `BaseFont` o una familia elegida + negrita/cursiva a un TTF/OTF/TTC del sistema, lista las familias disponibles y nunca acepta rutas del cliente. |
| `config.ts` | Carga de `.env`, versión y valores por defecto (clave demo incluida). |

### Configuración y arranque

- `.env` en la raíz se carga con `process.loadEnvFile` si existe.
- `index.ts` crea el servicio, arranca Express y gestiona `SIGINT`/`SIGTERM` con cierre limpio.
- Si la clave pública es inválida, el proceso termina con error explícito.

## Flujos principales

### Abrir un PDF

```text
File → openPdfFile()
  ├─ valida extensión/tipo, tamaño (150 MB) y cabecera %PDF-
  ├─ PDFDocument.load sin ignoreEncryption → rechaza PDF cifrados
  └─ DocumentProvider guarda { bytes, pageCount, size, origin: 'upload' }
       └─ EditorProvider carga PDFDocument + PDF.js y construye las páginas
```

### Editor → aplicar → descargar

```text
Cambios en pages[] (rotate/duplicate/remove/move/addBlank/addPdf)
  └─ commit(): past.push(pages), future=[], pages=next
       └─ isDirty = JSON(pages) !== appliedSignature

«Aplicar cambios» / «Descargar PDF» / salir con cambios
  └─ exportEditedPdf(sources, pages) → Uint8Array
       ├─ replaceFile({ origin: 'editor' })  (el editor ignora este cambio)
       ├─ appliedSignature = JSON(pages)
       └─ si download: Blob + <a download>
```

### Herramienta de un solo PDF

```text
formulario → useOperation.run(async report => { ... })
  ├─ motor pdf-lib/pdf.js devuelve bytes
  ├─ replaceFile({ name: salida, origin: 'tool' })  → documento activo encadenable
  └─ ToolResult { files, stats, preview, openInEditor }
       └─ ResultPanel: descarga individual o ZIP + vista previa real + abrir editor
```

### Actualización

Ver [`actualizaciones.md`](actualizaciones.md).

## Decisiones y compromisos

| Decisión | Motivo |
| --- | --- |
| Procesar en el navegador en lugar de en el servidor | Privacidad real, cero almacenamiento, despliegue sencillo, misma base para escritorio. |
| Backend Express mínimo | Se necesita un origen para el feed firmado y el servicio de la SPA; no se necesita más. |
| pdf-lib + PDF.js | pdf-lib modifica estructura sin rasterizar; PDF.js renderiza y extrae texto con fidelidad. |
| Sin base de datos | Requisito explícito; además elimina obligaciones de retención y superficies de fuga. |
| CSS propio con tokens | Control visual fino, sin dependencias de UI, sin coste de runtime. |
| Feed con firma propia en lugar de confiar en la URL | Un CDN comprometido no puede servir un manifiesto falso. |
| `window.gdoDesktop` | Contrato mínimo para que el contenedor de escritorio informe runtime, plataforma y versión sin acoplar la web a Electron/Tauri. |

## Deuda técnica y siguientes pasos

- Añadir tests unitarios de frontend (Vitest) para `ranges.ts`, transformación de coordenadas y componentes críticos.
- Añadir un límite explícito de páginas/px al rasterizado en dispositivos de baja memoria (hoy hay tope de píxeles por página, no global).
- Service Worker opcional para uso offline completo de la web.
- Empaquetado de escritorio y firma de instaladores (ver [`escritorio.md`](escritorio.md)).
- Sustituir la clave demo por gestión de secretos real (KMS/HSM o variable de entorno del proveedor) y publicar el feed en un CDN HTTPS.
