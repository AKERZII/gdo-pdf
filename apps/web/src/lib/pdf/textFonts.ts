import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
  type PDFPage,
} from 'pdf-lib';
import { normalizeRotation } from './render';
import { removeTextInRegions, type UserRect } from './textRemoval';
import type { FontFamily } from './engine';

/**
 * Utilidades para conservar la tipografía original del PDF al editar texto.
 *
 * - `readPageFonts` inspecciona los recursos /Font de la página (incluidas las
 *   fuentes incrustadas FontFile2/FontFile3 que pdf-lib puede reincrustar).
 * - `resolveBlockSourceFonts` cruza los bloques extraídos con las órdenes de
 *   texto del content stream (mismo escáner que usa la edición) para saber qué
 *   fuente usa cada bloque.
 */

export type NamedFontKey = 'calibri' | 'cambria' | 'arial' | 'helvetica' | 'times' | 'courier' | 'other';

export interface PdfSourceFont {
  /** Recurso /Font de la página, p. ej. "F5". */
  resource: string;
  /** Nombre PostScript sin prefijo de subconjunto, p. ej. "Calibri-Bold". */
  baseFont: string;
  familyKey: NamedFontKey;
  /** Familia aproximada para métricas y fuentes estándar de reserva. */
  family: FontFamily;
  /** Nombre legible para la interfaz, p. ej. "Calibri". */
  displayName: string;
  bold: boolean;
  italic: boolean;
  /** Programa de fuente incrustado que pdf-lib/fontkit pueden intentar reincrustar. */
  embedded: 'truetype' | 'opentype' | 'cff' | null;
}

export interface PageFontInfo extends PdfSourceFont {
  fontBytes?: Uint8Array;
  /** Fuente subseteada por el generador del PDF (prefijo ABCDEF+): su reincrustación directa puede corromper los glifos. */
  subset?: boolean;
}

const FALLBACK_CSS: Record<FontFamily, string> = {
  sans: '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif',
  serif: '"Times New Roman", Times, "Liberation Serif", serif',
  mono: '"Courier New", Courier, "Liberation Mono", monospace',
};

const FALLBACK_METRICS: Record<FontFamily, { contentHeight: number; ascent: number }> = {
  sans: { contentHeight: 1.117, ascent: 0.905 },
  serif: { contentHeight: 1.107, ascent: 0.891 },
  mono: { contentHeight: 1.133, ascent: 0.833 },
};

const NAMED_CSS: Record<Exclude<NamedFontKey, 'other'>, string> = {
  calibri: '"Calibri", "Carlito", "Helvetica Neue", Helvetica, Arial, sans-serif',
  cambria: '"Cambria", "Caladea", "Times New Roman", Times, serif',
  arial: 'Arial, "Liberation Sans", "Helvetica Neue", Helvetica, sans-serif',
  helvetica: '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif',
  times: '"Times New Roman", Times, "Liberation Serif", serif',
  courier: '"Courier New", Courier, "Liberation Mono", monospace',
};

const NAMED_METRICS: Record<Exclude<NamedFontKey, 'other'>, { contentHeight: number; ascent: number }> = {
  calibri: { contentHeight: 1.0, ascent: 0.75 },
  cambria: { contentHeight: 1.1724, ascent: 0.9502 },
  arial: { contentHeight: 1.117, ascent: 0.905 },
  helvetica: { contentHeight: 1.117, ascent: 0.905 },
  times: { contentHeight: 1.107, ascent: 0.891 },
  courier: { contentHeight: 1.133, ascent: 0.833 },
};

const BUNDLED_SUBSTITUTES: Partial<Record<NamedFontKey, string>> = {
  calibri: 'Carlito',
  cambria: 'Caladea',
  arial: 'LiberationSans',
};

/** Pila CSS para la vista previa del bloque con su fuente original. */
export function cssFontStackForSource(source: PdfSourceFont | null | undefined, fallbackFamily: FontFamily): string {
  if (!source) return FALLBACK_CSS[fallbackFamily];
  const base = source.familyKey === 'other' ? FALLBACK_CSS[source.family] : NAMED_CSS[source.familyKey];
  const name = source.displayName.replace(/["\\]/g, '').trim();
  if (!name) return base;
  const first = base.split(',')[0]?.replace(/["']/g, '').trim().toLowerCase();
  if (first === name.toLowerCase()) return base;
  const quoted = /\s/.test(name) ? `"${name}"` : name;
  return `${quoted}, ${base}`;
}

/** Estima la familia métrica (sans/serif/mono) de un nombre de fuente de Word. */
export function fontBucketForFamilyName(familyName: string): FontFamily {
  const lower = familyName.toLowerCase();
  if (/mono|courier|consolas|menlo|monaco|typewriter/.test(lower)) return 'mono';
  if (/serif|georgia|times|cambria|garamond|palatino|book antiqua|baskerville|didot|bodoni|constantia|schoolbook|sylfaen|sitka|centaur|perpetua/.test(lower)) {
    return 'serif';
  }
  return 'sans';
}

/** Pila CSS para la vista previa de una fuente elegida de Word/Windows. */
export function cssFontStackForFamily(familyName: string, fallbackFamily: FontFamily): string {
  const clean = familyName.replace(/["\\]/g, '').trim();
  const base = FALLBACK_CSS[fallbackFamily];
  if (!clean) return base;
  const quoted = /\s/.test(clean) ? `"${clean}"` : clean;
  return `${quoted}, ${base}`;
}

/** Métricas CSS aproximadas de la fuente original para alinear la línea base en la vista previa. */
export function sourceFontCssMetrics(source: PdfSourceFont | null | undefined): { contentHeight: number; ascent: number } {
  if (!source || source.familyKey === 'other') return FALLBACK_METRICS[source?.family ?? 'sans'];
  return NAMED_METRICS[source.familyKey];
}

/** Archivo TTF de reserva (métricamente compatible) para Calibri o Cambria. */
export function bundledSubstituteFile(familyKey: NamedFontKey, bold: boolean, italic: boolean): string | null {
  const base = BUNDLED_SUBSTITUTES[familyKey];
  if (!base) return null;
  const style = bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Regular';
  return `${base}-${style}.ttf`;
}

function decodePdfName(raw: string): string {
  const withoutSlash = raw.replace(/^\//, '');
  return withoutSlash.replace(/#([0-9a-fA-F]{2})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function stripSubsetPrefix(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, '');
}

interface SfntNames {
  postscript?: string;
  full?: string;
  family?: string;
}

/**
 * Lee la tabla `name` de una fuente TrueType/OpenType (FontFile2/FontFile3). Hay
 * PDFs cuya fuente incrustada se llama solo «ABCDEE+1» en /BaseFont; el nombre
 * real (p. ej. Merriweather-Regular) solo está dentro del programa incrustado.
 */
function readSfntNames(bytes: Uint8Array): SfntNames {
  try {
    if (bytes.length < 12) return {};
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint32(0);
    if (version !== 0x00010000 && version !== 0x4f54544f && version !== 0x74727565 && version !== 0x74797031) return {};
    const numTables = view.getUint16(4);
    let nameOffset = -1;
    for (let index = 0; index < numTables; index += 1) {
      const record = 12 + index * 16;
      if (record + 16 > bytes.length) break;
      const tag = String.fromCharCode(bytes[record]!, bytes[record + 1]!, bytes[record + 2]!, bytes[record + 3]!);
      if (tag === 'name') {
        nameOffset = view.getUint32(record + 8);
        break;
      }
    }
    if (nameOffset < 0 || nameOffset + 6 > bytes.length) return {};
    const count = view.getUint16(nameOffset + 2);
    const storage = nameOffset + view.getUint16(nameOffset + 4);
    const best: Record<number, { score: number; value: string }> = {};
    for (let index = 0; index < count; index += 1) {
      const record = nameOffset + 6 + index * 12;
      if (record + 12 > bytes.length) break;
      const platformID = view.getUint16(record);
      const encodingID = view.getUint16(record + 2);
      const languageID = view.getUint16(record + 4);
      const nameID = view.getUint16(record + 6);
      const length = view.getUint16(record + 8);
      const offset = view.getUint16(record + 10);
      if ((nameID !== 1 && nameID !== 4 && nameID !== 6) || length === 0) continue;
      const start = storage + offset;
      if (start + length > bytes.length) continue;
      let value = '';
      if (platformID === 3 || platformID === 0) {
        for (let cursor = 0; cursor + 1 < length && value.length < 80; cursor += 2) {
          const code = (bytes[start + cursor]! << 8) | bytes[start + cursor + 1]!;
          if (code !== 0) value += String.fromCharCode(code);
        }
      } else if (platformID === 1) {
        for (let cursor = 0; cursor < length && cursor < 80; cursor += 1) value += String.fromCharCode(bytes[start + cursor]!);
      } else {
        continue;
      }
      value = value.trim();
      if (!value) continue;
      const score = (platformID === 3 ? 4 : platformID === 0 ? 3 : 1) + (languageID === 0x409 ? 4 : 0) + (encodingID === 1 ? 1 : 0);
      const previous = best[nameID];
      if (!previous || score > previous.score) best[nameID] = { score, value };
    }
    return { postscript: best[6]?.value, full: best[4]?.value, family: best[1]?.value };
  } catch {
    return {};
  }
}

/**
 * Algunas fuentes embebidas (o reincrustadas al editar) llevan un sufijo
 * numérico propio, p. ej. "CenturyGothic-2668". Se quita para reconocer la
 * familia real ("Century Gothic") y poder resolverla en Windows o en la vista previa.
 */
function stripSyntheticFontSuffix(name: string): string {
  return name.replace(/[-_ ]?\d{2,6}$/, '').trim() || name;
}

function prettyName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[,_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STYLE_TOKEN = /^(bold|bolditalic|boldoblique|italic|oblique|regular|mt|ps|psmt|std)$/i;

function displayNameForOther(cleanName: string): string {
  const tokens = cleanName.split(/[\s_-]+/).filter(Boolean);
  while (tokens.length > 1 && STYLE_TOKEN.test(tokens[tokens.length - 1]!)) tokens.pop();
  const joined = prettyName(tokens.join(' ').replace(/(PS)?MT$/i, ''));
  return joined || prettyName(cleanName) || 'Original';
}

function classifyBaseFont(rawBaseFont: string): Omit<PdfSourceFont, 'resource' | 'embedded'> {
  const baseFont = stripSyntheticFontSuffix(stripSubsetPrefix(decodePdfName(rawBaseFont)));
  const lower = baseFont.toLowerCase();
  const cleanName = baseFont.replace(/[,_]+/g, '-');

  let familyKey: NamedFontKey = 'other';
  let family: FontFamily = 'sans';
  let displayName = displayNameForOther(cleanName);

  if (/calibri|carlito/.test(lower)) {
    familyKey = 'calibri';
    family = 'sans';
    displayName = /carlito/.test(lower) ? 'Carlito' : /light/.test(lower) ? 'Calibri Light' : 'Calibri';
  } else if (/cambria|caladea/.test(lower)) {
    familyKey = 'cambria';
    family = 'serif';
    displayName = /caladea/.test(lower) ? 'Caladea' : 'Cambria';
  } else if (/arial|liberation.?sans|arimo|nimbus.?sans/.test(lower)) {
    familyKey = 'arial';
    family = 'sans';
    displayName = /arial/.test(lower) ? 'Arial' : /liberation|arimo/.test(lower) ? 'Liberation Sans' : 'Nimbus Sans';
  } else if (/helvetica/.test(lower)) {
    familyKey = 'helvetica';
    family = 'sans';
    displayName = 'Helvetica';
  } else if (/times|liberation.?serif|nimbus.?roman/.test(lower)) {
    familyKey = 'times';
    family = 'serif';
    displayName = /timesnewroman/.test(lower) ? 'Times New Roman' : /times/.test(lower) ? 'Times' : /liberation/.test(lower) ? 'Liberation Serif' : 'Nimbus Roman';
  } else if (/courier|consolas|liberation.?mono|menlo|monaco|mono/.test(lower)) {
    familyKey = 'courier';
    family = 'mono';
    displayName = /consolas/.test(lower) ? 'Consolas' : /menlo|monaco/.test(lower) ? 'Menlo' : /couriernew/.test(lower) ? 'Courier New' : /courier/.test(lower) ? 'Courier' : /liberation/.test(lower) ? 'Liberation Mono' : 'Mono';
  } else if (/serif|georgia|garamond|minion|palatino|baskerville|didot|bodoni|bookman|schoolbook|roman|merriweather|playfair|lora|crimson|noto.?serif|source.?serif|pt.?serif|dejavu.?serif|droid.?serif|charter|utopia|caecilia|clarion|rokkit/.test(lower)) {
    family = 'serif';
  } else if (/mono|courier|consolas|west|typewriter/.test(lower)) {
    family = 'mono';
  }

  const bold = /bold|black|heavy|semibold|demibold/.test(lower);
  const italic = /italic|oblique/.test(lower);

  return { baseFont, familyKey, family, displayName, bold, italic };
}

function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const candidate = value as { asNumber?: () => number } | null;
  if (candidate && typeof candidate.asNumber === 'function') {
    const parsed = candidate.asNumber();
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function lookupRawStream(doc: PDFDocument, ref: unknown): PDFRawStream | null {
  try {
    const value = doc.context.lookup(ref as never) as unknown;
    return value instanceof PDFRawStream ? value : null;
  } catch {
    return null;
  }
}

function decodeStream(doc: PDFDocument, ref: unknown): Uint8Array | null {
  try {
    const stream = lookupRawStream(doc, ref);
    return stream ? decodePDFRawStream(stream).decode() : null;
  } catch {
    return null;
  }
}

interface FontDescriptorInfo {
  flags?: number;
  italicAngle?: number;
}

function readFontDescriptor(doc: PDFDocument, fontDict: PDFDict): FontDescriptorInfo {
  let descriptor: PDFDict | undefined;
  try {
    const descendantsRef = fontDict.get(PDFName.of('DescendantFonts'));
    if (descendantsRef) {
      const descendants = doc.context.lookup(descendantsRef, PDFArray);
      const first = descendants.get(0);
      const cid = first ? doc.context.lookup(first, PDFDict) : undefined;
      const fdRef = cid?.get(PDFName.of('FontDescriptor'));
      if (fdRef) descriptor = doc.context.lookup(fdRef, PDFDict);
    } else {
      const fdRef = fontDict.get(PDFName.of('FontDescriptor'));
      if (fdRef) descriptor = doc.context.lookup(fdRef, PDFDict);
    }
  } catch {
    descriptor = undefined;
  }
  if (!descriptor) return {};
  return {
    flags: numberOf(descriptor.get(PDFName.of('Flags'))),
    italicAngle: numberOf(descriptor.get(PDFName.of('ItalicAngle'))),
  };
}

function readEmbeddedProgram(doc: PDFDocument, fontDict: PDFDict): { embedded: PageFontInfo['embedded']; fontBytes?: Uint8Array } {
  let descriptor: PDFDict | undefined;
  try {
    const descendantsRef = fontDict.get(PDFName.of('DescendantFonts'));
    if (descendantsRef) {
      const descendants = doc.context.lookup(descendantsRef, PDFArray);
      const first = descendants.get(0);
      const cid = first ? doc.context.lookup(first, PDFDict) : undefined;
      const fdRef = cid?.get(PDFName.of('FontDescriptor'));
      if (fdRef) descriptor = doc.context.lookup(fdRef, PDFDict);
    } else {
      const fdRef = fontDict.get(PDFName.of('FontDescriptor'));
      if (fdRef) descriptor = doc.context.lookup(fdRef, PDFDict);
    }
  } catch {
    descriptor = undefined;
  }
  if (!descriptor) return { embedded: null };

  const file2 = descriptor.get(PDFName.of('FontFile2'));
  if (file2) {
    const bytes = decodeStream(doc, file2);
    return bytes ? { embedded: 'truetype', fontBytes: bytes } : { embedded: null };
  }
  const file3 = descriptor.get(PDFName.of('FontFile3'));
  if (file3) {
    let subtype = '';
    const stream = lookupRawStream(doc, file3);
    if (stream) subtype = stream.dict.get(PDFName.of('Subtype'))?.toString() ?? '';
    const bytes = decodeStream(doc, file3);
    if (!bytes) return { embedded: null };
    return { embedded: /opentype/i.test(subtype) ? 'opentype' : 'cff', fontBytes: bytes };
  }
  // FontFile (Type 1) no lo puede incrustar pdf-lib/fontkit; se usa la fuente estándar equivalente.
  return { embedded: null };
}

/** Lee las fuentes declaradas en /Resources /Font de la página (incluidas las heredadas). */
export function readPageFonts(doc: PDFDocument, page: PDFPage): Map<string, PageFontInfo> {
  const result = new Map<string, PageFontInfo>();
  try {
    const resources = page.node.Resources();
    if (!resources) return result;
    const fontEntry = resources.get(PDFName.of('Font'));
    if (!fontEntry) return result;
    const fontsDict = doc.context.lookup(fontEntry, PDFDict);
    for (const [key, value] of fontsDict.entries()) {
      const resource = key.asString().replace(/^\//, '');
      let fontDict: PDFDict;
      try {
        fontDict = doc.context.lookup(value, PDFDict);
      } catch {
        continue;
      }
      if (!fontDict) continue;
      let baseRaw = resource;
      try {
        const baseObj = fontDict.get(PDFName.of('BaseFont'));
        baseRaw = baseObj ? baseObj.toString() : resource;
      } catch {
        baseRaw = resource;
      }
      const program = readEmbeddedProgram(doc, fontDict);
      let subset = false;
      try {
        subset = /^[A-Z]{6}\+/.test(decodePdfName(baseRaw).trim());
      } catch {
        subset = false;
      }
      let classified = classifyBaseFont(baseRaw);
      // Si /BaseFont no aporta un nombre real («ABCDEE+1», «F3»…), se usa el
      // nombre interno del programa incrustado para reconocer familia y estilo.
      const strippedName = stripSyntheticFontSuffix(stripSubsetPrefix(decodePdfName(baseRaw))).trim();
      const weakName = !strippedName || strippedName.length <= 1 || /^\d+$/.test(strippedName) || /^(F|C|T|TT)\d+$/i.test(strippedName);
      if (weakName && program.fontBytes) {
        const names = readSfntNames(program.fontBytes);
        const internalName = names.postscript || names.full || names.family;
        if (internalName) classified = classifyBaseFont(internalName);
      }
      const descriptor = readFontDescriptor(doc, fontDict);
      const bold = classified.bold || (descriptor.flags !== undefined && (descriptor.flags & (1 << 18)) !== 0);
      const italic =
        classified.italic ||
        (descriptor.italicAngle !== undefined && Math.abs(descriptor.italicAngle) > 0.5) ||
        (descriptor.flags !== undefined && (descriptor.flags & (1 << 6)) !== 0);
      result.set(resource, { ...classified, bold, italic, resource, subset, ...program });
    }
  } catch {
    // Recursos ausentes o corruptos: el llamante usará las fuentes estándar.
  }
  return result;
}

/** Concatena y decodifica los content streams de una página. */
export function readPageContentBytes(doc: PDFDocument, page: PDFPage): Uint8Array | null {
  try {
    const contents = page.node.Contents();
    if (!contents) return null;
    const resolved = contents instanceof PDFArray ? contents.asArray().map((entry) => doc.context.lookup(entry)) : [contents];
    const chunks: Uint8Array[] = [];
    let totalLength = 0;
    for (const item of resolved) {
      let decoded: Uint8Array | null = null;
      if (item instanceof PDFRawStream) {
        try {
          decoded = decodePDFRawStream(item).decode();
        } catch {
          decoded = null;
        }
      } else if (item && typeof (item as unknown as { getUnencodedContents?: () => Uint8Array }).getUnencodedContents === 'function') {
        decoded = (item as unknown as { getUnencodedContents: () => Uint8Array }).getUnencodedContents();
      }
      if (!decoded) return null;
      chunks.push(decoded);
      totalLength += decoded.length + 1;
    }
    const combined = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.length;
      combined[offset] = 10;
      offset += 1;
    }
    return combined;
  } catch {
    return null;
  }
}

/** Devuelve el recurso de fuente con más peso (bytes de texto) dentro de una región. */
export function dominantFontResource(usage: Record<string, number> | undefined): string | null {
  if (!usage) return null;
  let best: string | null = null;
  let bestWeight = -1;
  for (const [name, weight] of Object.entries(usage)) {
    if (weight > bestWeight) {
      best = name;
      bestWeight = weight;
    }
  }
  return best;
}

/**
 * Busca en la página la variante (negrita/cursiva) de la misma familia que la
 * fuente original. Así al activar negrita sobre un texto Calibri normal se usa
 * Calibri-Bold si el PDF la trae, o la equivalente de reserva.
 */
export function findVariantFont(
  pageFonts: Map<string, PageFontInfo>,
  source: PdfSourceFont | null | undefined,
  bold: boolean,
  italic: boolean,
): PageFontInfo | null {
  if (!source) return null;
  const exact = pageFonts.get(source.resource);
  if (exact && exact.bold === bold && exact.italic === italic) return exact;
  for (const info of pageFonts.values()) {
    if (info.resource === source.resource) continue;
    const sameFamily =
      source.familyKey !== 'other'
        ? info.familyKey === source.familyKey
        : info.displayName.toLowerCase() === source.displayName.toLowerCase();
    if (sameFamily && info.bold === bold && info.italic === italic) return info;
  }
  return null;
}

const documentCache = new WeakMap<Uint8Array, Promise<PDFDocument | null>>();

function cachedDocument(pdfBytes: Uint8Array): Promise<PDFDocument | null> {
  let pending = documentCache.get(pdfBytes);
  if (!pending) {
    pending = PDFDocument.load(pdfBytes, { updateMetadata: false }).catch(() => null);
    documentCache.set(pdfBytes, pending);
  }
  return pending;
}

export interface BlockFontRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  pageHeight: number;
}

/**
 * Asocia cada bloque visual (coordenadas desde arriba) con la fuente del PDF que
 * lo dibuja. Devuelve null para bloques no resolubles (páginas giradas, texto
 * dentro de XObjects, streams no interpretables): en ese caso se conserva la
 * heurística sans/serif/mono de PDF.js.
 */
export async function resolveBlockSourceFonts(
  pdfBytes: Uint8Array,
  pageIndex: number,
  blocks: BlockFontRegion[],
  padding = 2.5,
): Promise<Array<PdfSourceFont | null>> {
  const output: Array<PdfSourceFont | null> = blocks.map(() => null);
  if (blocks.length === 0) return output;
  try {
    const doc = await cachedDocument(pdfBytes);
    if (!doc) return output;
    const page = doc.getPage(pageIndex);
    if (normalizeRotation(page.getRotation().angle) !== 0) return output;
    let originX = 0;
    let originY = 0;
    try {
      const crop = page.getCropBox();
      const box = crop && crop.width > 0.5 && crop.height > 0.5 ? crop : page.getMediaBox();
      originX = Number.isFinite(box.x) ? box.x : 0;
      originY = Number.isFinite(box.y) ? box.y : 0;
    } catch {
      originX = 0;
      originY = 0;
    }

    const content = readPageContentBytes(doc, page);
    if (!content) return output;
    const pageFonts = readPageFonts(doc, page);
    if (pageFonts.size === 0) return output;

    const pad = padding;
    const regions: UserRect[] = blocks.map((block) => ({
      x0: originX + block.x - pad,
      x1: originX + block.x + block.width + pad,
      y0: originY + block.pageHeight - (block.y + block.height) - pad,
      y1: originY + block.pageHeight - block.y + pad,
    }));

    const scan = removeTextInRegions(content, regions);
    if (!scan) return output;
    for (let index = 0; index < blocks.length; index += 1) {
      const resource = dominantFontResource(scan.fontsByRegion[index]);
      if (!resource) continue;
      const info = pageFonts.get(resource);
      if (!info) continue;
      const { fontBytes: _fontBytes, ...light } = info;
      output[index] = light;
    }
  } catch {
    // Sin información de fuentes: el llamante mantiene la detección por PDF.js.
  }
  return output;
}
