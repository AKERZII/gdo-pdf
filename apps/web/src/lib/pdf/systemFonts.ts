/**
 * Cliente de las fuentes instaladas en Windows (las de Word): lista de familias
 * disponibles y descarga de la variante necesaria para incrustarla en el PDF.
 */

export interface WordFontFamily {
  family: string;
  styles: { regular: boolean; bold: boolean; italic: boolean; boldItalic: boolean };
}

let familiesPromise: Promise<WordFontFamily[]> | null = null;

export function listWordFonts(): Promise<WordFontFamily[]> {
  if (!familiesPromise) {
    familiesPromise = (async () => {
      try {
        if (typeof window === 'undefined') return [];
        const response = await fetch('/api/system-fonts/list', { headers: { accept: 'application/json' } });
        if (!response.ok) return [];
        const body = (await response.json()) as { families?: unknown };
        if (!Array.isArray(body.families)) return [];
        return body.families.filter(
          (item): item is WordFontFamily =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as WordFontFamily).family === 'string' &&
            Boolean((item as WordFontFamily).styles),
        );
      } catch {
        return [];
      }
    })();
  }
  return familiesPromise;
}

const cache = new Map<string, Promise<Uint8Array | null>>();

export function resolveSystemFont(
  baseFont: string,
  bold: boolean,
  italic: boolean,
  allowStyleFallback = false,
): Promise<Uint8Array | null> {
  const key = `${baseFont}|${bold ? 1 : 0}|${italic ? 1 : 0}|${allowStyleFallback ? 1 : 0}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        if (typeof window === 'undefined') return null;
        const url = new URL('/api/system-fonts/resolve', window.location.origin);
        url.searchParams.set('baseFont', baseFont);
        url.searchParams.set('bold', bold ? '1' : '0');
        url.searchParams.set('italic', italic ? '1' : '0');
        if (allowStyleFallback) url.searchParams.set('fallback', '1');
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
