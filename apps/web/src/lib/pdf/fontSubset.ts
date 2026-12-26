import harfbuzzSubsetWasmUrl from 'harfbuzzjs/dist/harfbuzz-subset.wasm?url';

/**
 * Subconjunto de fuentes TrueType en el navegador con HarfBuzz (WASM).
 *
 * pdf-lib trae un subsetter propio que corrompe algunas fuentes modernas
 * (p. ej. Carlito de Google Fonts) y no sirve para re-subsetear fuentes que ya
 * vienen subseteadas en un PDF. HarfBuzz genera un TTF válido con su tabla cmap,
 * que pdf-lib puede incrustar después sin volver a subsetear.
 */

const HB_MEMORY_MODE_WRITABLE = 2;
const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6;

function hbTag(tag: string): number {
  let value = 0;
  for (let index = 0; index < tag.length; index += 1) value = (value << 8) + tag.charCodeAt(index);
  return value;
}

interface HarfbuzzSubsetExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  malloc: (size: number) => number;
  free: (pointer: number) => void;
  hb_blob_create: (data: number, length: number, mode: number, userData: number, destroy: number) => number;
  hb_blob_destroy: (blob: number) => void;
  hb_blob_get_data: (blob: number, lengthPointer: number) => number;
  hb_blob_get_length: (blob: number) => number;
  hb_face_create: (blob: number, index: number) => number;
  hb_face_destroy: (face: number) => void;
  hb_face_reference_blob: (face: number) => number;
  hb_set_clear: (set: number) => void;
  hb_set_invert: (set: number) => void;
  hb_set_add: (set: number, codepoint: number) => void;
  hb_subset_input_create_or_fail: () => number;
  hb_subset_input_destroy: (input: number) => void;
  hb_subset_input_set: (input: number, type: number) => number;
  hb_subset_input_unicode_set: (input: number) => number;
  hb_subset_or_fail: (face: number, input: number) => number;
}

let harfbuzzPromise: Promise<HarfbuzzSubsetExports> | null = null;

function loadHarfbuzz(): Promise<HarfbuzzSubsetExports> {
  if (!harfbuzzPromise) {
    harfbuzzPromise = (async () => {
      const response = await fetch(harfbuzzSubsetWasmUrl);
      if (!response.ok) throw new Error('No se pudo cargar el subsetter de fuentes.');
      const wasm = await response.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(wasm, {});
      const exports = instance.exports as unknown as HarfbuzzSubsetExports;
      exports._initialize?.();
      return exports;
    })();
  }
  return harfbuzzPromise;
}

/**
 * Devuelve un TTF con los glifos necesarios para `text` (y su cmap) o null si
 * HarfBuzz no está disponible o la fuente no se puede subsetear.
 */
export async function subsetTrueTypeFont(fontBytes: Uint8Array, text: string): Promise<Uint8Array | null> {
  if (!text) return null;
  try {
    const hb = await loadHarfbuzz();
    let input = 0;
    let fontBuffer = 0;
    let blob = 0;
    let face = 0;
    let subset = 0;
    let result = 0;
    try {
      input = hb.hb_subset_input_create_or_fail();
      if (!input) return null;

      fontBuffer = hb.malloc(fontBytes.byteLength);
      new Uint8Array(hb.memory.buffer).set(fontBytes, fontBuffer);

      blob = hb.hb_blob_create(fontBuffer, fontBytes.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
      face = hb.hb_face_create(blob, 0);
      hb.hb_blob_destroy(blob);
      blob = 0;

      const layoutFeatures = hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG);
      hb.hb_set_clear(layoutFeatures);
      hb.hb_set_invert(layoutFeatures);

      const unicodes = hb.hb_subset_input_unicode_set(input);
      for (const char of text) {
        const codePoint = char.codePointAt(0);
        if (codePoint !== undefined) hb.hb_set_add(unicodes, codePoint);
      }

      subset = hb.hb_subset_or_fail(face, input);
      if (!subset) return null;

      result = hb.hb_face_reference_blob(subset);
      const offset = hb.hb_blob_get_data(result, 0);
      const length = hb.hb_blob_get_length(result);
      if (!length) return null;
      // Copiamos antes de liberar la memoria WASM.
      return new Uint8Array(hb.memory.buffer).slice(offset, offset + length);
    } finally {
      if (result) hb.hb_blob_destroy(result);
      if (subset) hb.hb_face_destroy(subset);
      if (face) hb.hb_face_destroy(face);
      if (blob) hb.hb_blob_destroy(blob);
      if (fontBuffer) hb.free(fontBuffer);
      if (input) hb.hb_subset_input_destroy(input);
    }
  } catch {
    return null;
  }
}
