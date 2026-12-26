import { openPdfJs, type PdfJsHandle } from './render';

/**
 * Caché en memoria de documentos PDF.js por fuente del editor.
 * Evita abrir el mismo PDF una vez por miniatura. Se limpia al cargar otro archivo.
 */
const cache = new Map<string, Promise<PdfJsHandle>>();

export function getPdfJsSource(sourceId: string, bytes: Uint8Array): Promise<PdfJsHandle> {
  let entry = cache.get(sourceId);
  if (!entry) {
    entry = openPdfJs(bytes);
    cache.set(sourceId, entry);
    // Si falla, no dejamos la promesa rechazada en la caché.
    entry.catch(() => {
      if (cache.get(sourceId) === entry) cache.delete(sourceId);
    });
  }
  return entry;
}

export async function clearPdfJsSources(): Promise<void> {
  const handles = [...cache.values()];
  cache.clear();
  await Promise.allSettled(
    handles.map(async (promise) => {
      try {
        const handle = await promise;
        await handle.destroy();
      } catch {
        // La apertura falló; no hay nada que destruir.
      }
    }),
  );
}
