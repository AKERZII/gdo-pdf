/**
 * Obtiene del servidor local la fuente instalada en Windows (Word: Arial,
 * Calibri, Aptos, Georgia…) que corresponde a la fuente original del bloque.
 * Solo se piden nombres de fuente; el servidor responde bytes TTF/OTF o 404.
 */

const cache = new Map<string, Promise<Uint8Array | null>>();

export function resolveSystemFont(baseFont: string, bold: boolean, italic: boolean): Promise<Uint8Array | null> {
  const key = `${baseFont}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        if (typeof window === 'undefined') return null;
        const url = new URL('/api/system-fonts/resolve', window.location.origin);
        url.searchParams.set('baseFont', baseFont);
        url.searchParams.set('bold', bold ? '1' : '0');
        url.searchParams.set('italic', italic ? '1' : '0');
        const response = await fetch(url.toString());
        if (!response.ok) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return bytes.byteLength > 0 ? bytes : null;
      } catch {
        return null;
      }
    })();
    cache.set(key, pending);
  }
  return pending;
}
