import {
  PDFContentStream,
  PDFDocument,
  PDFName,
  StandardFonts,
  concatTransformationMatrix,
  degrees,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setGraphicsState,
  type PDFFont,
  type PDFImage,
  type PDFOperator,
  type PDFPage,
  type RGB,
} from 'pdf-lib';
import { layoutText, type TextAlign } from './textLayout';
import { removeTextInRegions, type RegionFontUsage } from './textRemoval';
import {
  bundledSubstituteFile,
  dominantFontResource,
  findVariantFont,
  readPageContentBytes,
  readPageFonts,
  type PageFontInfo,
} from './textFonts';
import { normalizeRotation } from './render';

export const APP_VERSION = '1.0.0';
export const APP_SIGNATURE = `GDO PDF ${APP_VERSION}`;
export const A4_POINTS: [number, number] = [595.28, 841.89];

export type FontFamily = 'sans' | 'serif' | 'mono';
export type ProgressFn = (done: number, total: number) => void;

export interface EditablePage {
  sourceId: string | null;
  sourceIndex: number;
  extraRotation: number;
}

export interface EditorSource {
  id: string;
  name: string;
  bytes: Uint8Array;
  pdf: PDFDocument;
}

/* ------------------------------------------------------------------ */
/* Carga, errores y utilidades                                         */
/* ------------------------------------------------------------------ */

export function friendlyPdfLoadError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'EncryptedPDFError' || /encrypted/i.test(message)) {
    return 'Este PDF está protegido con contraseña. Quita la protección antes de editarlo.';
  }
  if (/No PDF header found|Failed to parse|Expected instance of PDFDict|Invalid object ref/i.test(message)) {
    return 'El archivo no parece un PDF válido o está dañado.';
  }
  return 'No se pudo procesar el PDF. Comprueba que no esté dañado.';
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const length = Math.min(bytes.length, 1024);
  let header = '';
  for (let index = 0; index < length; index += 1) header += String.fromCharCode(bytes[index]!);
  return header.includes('%PDF-');
}

export async function loadPdfDocument(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    throw new Error(friendlyPdfLoadError(error));
  }
}

export async function inspectPdfBytes(bytes: Uint8Array): Promise<{ pageCount: number; title?: string }> {
  if (!bytes || bytes.length === 0) throw new Error('El archivo está vacío.');
  if (!hasPdfHeader(bytes)) throw new Error('El archivo no parece un PDF válido (falta la cabecera %PDF-).');
  const doc = await loadPdfDocument(bytes);
  const pageCount = doc.getPageCount();
  if (pageCount < 1) throw new Error('El PDF no contiene ninguna página.');
  let title: string | undefined;
  try {
    title = doc.getTitle() || undefined;
  } catch {
    title = undefined;
  }
  return { pageCount, title };
}

async function saveStamped(doc: PDFDocument, options: { keepProducer?: boolean } = {}): Promise<Uint8Array> {
  if (!options.keepProducer) {
    doc.setProducer(APP_SIGNATURE);
    doc.setCreator('GDO PDF');
  }
  doc.setModificationDate(new Date());
  return doc.save({ useObjectStreams: true, addDefaultPage: true });
}

function copyCoreMetadata(target: PDFDocument, source: PDFDocument): void {
  try {
    const title = source.getTitle();
    if (title) target.setTitle(title);
    const author = source.getAuthor();
    if (author) target.setAuthor(author);
    const subject = source.getSubject();
    if (subject) target.setSubject(subject);
    const keywords = source.getKeywords();
    if (keywords) target.setKeywords(keywords.split(/[,;]+/).map((keyword) => keyword.trim()).filter(Boolean));
  } catch {
    // Un documento sin diccionario de información sigue siendo válido.
  }
}

export function hexToRgb(hex: string): RGB {
  let clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((char) => char + char)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return rgb(0.094, 0.098, 0.106);
  const value = Number.parseInt(clean, 16);
  return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

export function standardFontKey(family: FontFamily, bold = false, italic = false): StandardFonts {
  if (family === 'serif') {
    if (bold) return italic ? StandardFonts.TimesRomanBoldItalic : StandardFonts.TimesRomanBold;
    return italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman;
  }
  if (family === 'mono') {
    if (bold) return italic ? StandardFonts.CourierBoldOblique : StandardFonts.CourierBold;
    return italic ? StandardFonts.CourierOblique : StandardFonts.Courier;
  }
  if (bold) return italic ? StandardFonts.HelveticaBoldOblique : StandardFonts.HelveticaBold;
  return italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica;
}

const supportedChars = new WeakMap<PDFFont, Map<string, boolean>>();

/** Las fuentes estándar PDF usan WinAnsi: los emojis u otros alfabetos no se pueden dibujar. */
export function sanitizeTextForFont(text: string, font: PDFFont): string {
  let cache = supportedChars.get(font);
  if (!cache) {
    cache = new Map();
    supportedChars.set(font, cache);
  }
  let output = '';
  for (const char of text.replace(/\r\n?/g, '\n')) {
    if (char === '\n' || char === '\t') {
      output += char;
      continue;
    }
    let supported = cache.get(char);
    if (supported === undefined) {
      try {
        font.encodeText(char);
        supported = true;
      } catch {
        supported = false;
      }
      cache.set(char, supported);
    }
    output += supported ? char : '?';
  }
  return output;
}

interface VisualGeometry {
  rotation: 0 | 90 | 180 | 270;
  rawWidth: number;
  rawHeight: number;
  width: number;
  height: number;
  /** Origen de la MediaBox: hay PDFs con MediaBox desplazada (p. ej. y = 7.92). */
  originX: number;
  originY: number;
}

function visualGeometry(page: PDFPage): VisualGeometry {
  const rotation = normalizeRotation(page.getRotation().angle);
  let rawWidth = page.getWidth();
  let rawHeight = page.getHeight();
  let originX = 0;
  let originY = 0;
  // El visor (y por tanto las coordenadas visuales de los bloques) muestra la
  // CropBox cuando existe. Hay PDFs con CropBox más pequeña o desplazada
  // respecto a la MediaBox: dibujar respecto a la MediaBox ocultaría el texto
  // editado fuera de la zona visible.
  let box: { x: number; y: number; width: number; height: number } | null = null;
  try {
    const crop = page.getCropBox();
    if (crop && crop.width > 0.5 && crop.height > 0.5) box = crop;
  } catch {
    box = null;
  }
  if (!box) {
    try {
      const media = page.getMediaBox();
      if (media && media.width > 0.5 && media.height > 0.5) box = media;
    } catch {
      box = null;
    }
  }
  if (box) {
    originX = Number.isFinite(box.x) ? box.x : 0;
    originY = Number.isFinite(box.y) ? box.y : 0;
    rawWidth = box.width;
    rawHeight = box.height;
  }
  if (rotation === 90 || rotation === 270) {
    return { rotation, rawWidth, rawHeight, width: rawHeight, height: rawWidth, originX, originY };
  }
  return { rotation, rawWidth, rawHeight, width: rawWidth, height: rawHeight, originX, originY };
}

/** Punto visual (x derecha, y hacia abajo) → coordenadas PDF sin rotar + rotación visual. */
function mapVisualPointToPdf(page: PDFPage, vx: number, vyTop: number): { x: number; y: number; rotation: 0 | 90 | 180 | 270 } {
  const { rawWidth: w, rawHeight: h, rotation, originX: ox, originY: oy } = visualGeometry(page);
  switch (rotation) {
    case 90:
      return { x: ox + vyTop, y: oy + vx, rotation };
    case 180:
      return { x: ox + w - vx, y: oy + h - vyTop, rotation };
    case 270:
      return { x: ox + w - vyTop, y: oy + h - vx, rotation };
    default:
      return { x: ox + vx, y: oy + h - vyTop, rotation };
  }
}

interface VisualTextOptions {
  vx: number;
  vyTop: number;
  size: number;
  color: RGB;
  opacity?: number;
  /** Giro extra en grados PDF (positivo = la línea sube hacia la derecha). */
  extraAngle?: number;
}

/** Dibuja texto que se lee derecho aunque la página tenga /Rotate 90, 180 o 270. */
function drawVisualText(page: PDFPage, font: PDFFont, text: string, options: VisualTextOptions): void {
  if (!text) return;
  const point = mapVisualPointToPdf(page, options.vx, options.vyTop);
  page.drawText(text, {
    x: point.x,
    y: point.y,
    size: options.size,
    font,
    color: options.color,
    opacity: options.opacity ?? 1,
    rotate: degrees(point.rotation + (options.extraAngle ?? 0)),
  });
}

/**
 * Dibuja un rectángulo sólido en coordenadas visuales (desde arriba), válido para
 * páginas con /Rotate. Se usa para tapar el texto original antes de redibujarlo.
 */
function drawVisualRect(
  page: PDFPage,
  rect: NormalizedRect,
  color: RGB,
  opacity = 1,
): void {
  const { rotation, rawWidth: w, rawHeight: h, width: vw, height: vh, originX: ox, originY: oy } = visualGeometry(page);
  const vx = rect.x * vw;
  const vyTop = rect.y * vh;
  const rw = rect.width * vw;
  const rh = rect.height * vh;
  switch (rotation) {
    case 90:
      page.drawRectangle({ x: ox + vyTop + rh, y: oy + vx, width: rw, height: rh, color, opacity, rotate: degrees(90) });
      break;
    case 180:
      page.drawRectangle({ x: ox + w - vx, y: oy + h - vyTop, width: rw, height: rh, color, opacity, rotate: degrees(180) });
      break;
    case 270:
      page.drawRectangle({ x: ox + w - (vyTop + rh), y: oy + h - vx, width: rw, height: rh, color, opacity, rotate: degrees(270) });
      break;
    default:
      page.drawRectangle({ x: ox + vx, y: oy + h - (vyTop + rh), width: rw, height: rh, color, opacity });
  }
}

interface VisualImageMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

function normalizeQuarterRotation(rotation: number | undefined): 0 | 90 | 180 | 270 {
  const normalized = ((Math.round((rotation ?? 0) / 90) * 90) % 360 + 360) % 360;
  return normalized === 90 ? 90 : normalized === 180 ? 180 : normalized === 270 ? 270 : 0;
}

/**
 * Matriz afín que lleva el cuadrado unitario de la imagen a su posición visual
 * en puntos (x, y desde arriba), con giro horario de 0/90/180/270. Se muestrean
 * tres esquinas y se traducen a coordenadas PDF reales con mapVisualPointToPdf,
 * por lo que funciona igual en páginas con /Rotate.
 */
function visualImageMatrix(
  page: PDFPage,
  rect: { x: number; y: number; width: number; height: number },
  rotation: 0 | 90 | 180 | 270,
): VisualImageMatrix {
  const quarterTurn = rotation === 90 || rotation === 270;
  const unrotatedWidth = quarterTurn ? rect.height : rect.width;
  const unrotatedHeight = quarterTurn ? rect.width : rect.height;
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const mapCorner = (s: number, t: number) => {
    // (s, t) en el cuadrado de la imagen: s de izquierda a derecha, t de abajo a arriba.
    const dx0 = (s - 0.5) * unrotatedWidth;
    const dy0 = (0.5 - t) * unrotatedHeight;
    let dx = dx0;
    let dy = dy0;
    if (rotation === 90) {
      dx = -dy0;
      dy = dx0;
    } else if (rotation === 180) {
      dx = -dx0;
      dy = -dy0;
    } else if (rotation === 270) {
      dx = dy0;
      dy = -dx0;
    }
    return mapVisualPointToPdf(page, centerX + dx, centerY + dy);
  };
  const origin = mapCorner(0, 0);
  const right = mapCorner(1, 0);
  const top = mapCorner(0, 1);
  return {
    a: right.x - origin.x,
    b: right.y - origin.y,
    c: top.x - origin.x,
    d: top.y - origin.y,
    e: origin.x,
    f: origin.y,
  };
}

/**
 * Dibuja una imagen ENCIMA del contenido de la página (se añade al final del
 * content stream), en el rectángulo visual indicado.
 */
function drawVisualImage(
  page: PDFPage,
  image: PDFImage,
  rect: { x: number; y: number; width: number; height: number },
  rotation: 0 | 90 | 180 | 270,
  opacity: number,
): void {
  const matrix = visualImageMatrix(page, rect, rotation);
  const safeOpacity = Math.max(0, Math.min(1, opacity));
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f),
  );
  try {
    page.drawImage(image, { x: 0, y: 0, width: 1, height: 1, opacity: safeOpacity });
  } finally {
    page.pushOperators(popGraphicsState());
  }
}

/**
 * Dibuja una imagen en un rectángulo normalizado (x, y desde arriba; ancho y alto
 * relativos a la página tal como se ve). Soporta páginas con /Rotate.
 */
function drawImageInVisualRect(page: PDFPage, image: PDFImage, rect: NormalizedRect): void {
  const { rotation, rawWidth: w, rawHeight: h, width: vw, height: vh } = visualGeometry(page);
  const vx = rect.x * vw;
  const vyTop = rect.y * vh;
  const rw = rect.width * vw;
  const rh = rect.height * vh;
  switch (rotation) {
    case 90:
      page.drawImage(image, { x: vyTop + rh, y: vx, width: rw, height: rh, rotate: degrees(90) });
      break;
    case 180:
      page.drawImage(image, { x: w - vx, y: h - vyTop, width: rw, height: rh, rotate: degrees(180) });
      break;
    case 270:
      page.drawImage(image, { x: w - (vyTop + rh), y: h - vx, width: rw, height: rh, rotate: degrees(270) });
      break;
    default:
      page.drawImage(image, { x: vx, y: h - (vyTop + rh), width: rw, height: rh });
  }
}

/* ------------------------------------------------------------------ */
/* Editor de páginas                                                   */
/* ------------------------------------------------------------------ */

export async function exportEditedPdf(
  sources: Map<string, { pdf: PDFDocument }>,
  pages: EditablePage[],
): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error('El documento necesita al menos una página.');
  const output = await PDFDocument.create();

  for (const page of pages) {
    if (!page.sourceId) {
      const blank = output.addPage([A4_POINTS[0], A4_POINTS[1]]);
      if (page.extraRotation) blank.setRotation(degrees(normalizeRotation(page.extraRotation)));
      continue;
    }
    const source = sources.get(page.sourceId);
    if (!source) throw new Error('Se perdió una de las fuentes del documento. Vuelve a abrir el archivo.');
    const [copied] = await output.copyPages(source.pdf, [page.sourceIndex]);
    if (!copied) throw new Error('No se pudo copiar una de las páginas del documento.');
    const base = normalizeRotation(copied.getRotation().angle);
    copied.setRotation(degrees(normalizeRotation(base + page.extraRotation)));
    output.addPage(copied);
  }

  for (const page of pages) {
    if (page.sourceId) {
      const source = sources.get(page.sourceId);
      if (source) copyCoreMetadata(output, source.pdf);
      break;
    }
  }

  return saveStamped(output);
}

/* ------------------------------------------------------------------ */
/* Unir, dividir, eliminar, rotar                                      */
/* ------------------------------------------------------------------ */

export async function mergePdfs(inputs: { bytes: Uint8Array }[]): Promise<Uint8Array> {
  if (inputs.length < 2) throw new Error('Selecciona al menos dos PDF para unirlos.');
  const output = await PDFDocument.create();
  let first: PDFDocument | null = null;

  for (const input of inputs) {
    const source = await loadPdfDocument(input.bytes);
    if (!first) first = source;
    const indices = source.getPageIndices();
    const copied = await output.copyPages(source, indices);
    for (const page of copied) output.addPage(page);
  }
  if (first) copyCoreMetadata(output, first);
  if (output.getPageCount() === 0) throw new Error('Los archivos no contienen páginas.');
  return saveStamped(output);
}

export async function extractPdfPages(bytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  if (indices.length === 0) throw new Error('Elige al menos una página para extraer.');
  const source = await loadPdfDocument(bytes);
  const output = await PDFDocument.create();
  const copied = await output.copyPages(source, indices);
  for (const page of copied) output.addPage(page);
  copyCoreMetadata(output, source);
  return saveStamped(output);
}

export async function deletePdfPages(bytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  const doc = await loadPdfDocument(bytes);
  const pageCount = doc.getPageCount();
  const unique = [...new Set(indices)].filter((index) => index >= 0 && index < pageCount);
  if (unique.length === 0) throw new Error('Elige al menos una página para eliminar.');
  if (unique.length >= pageCount) throw new Error('No puedes eliminar todas las páginas del documento.');
  for (const index of unique.sort((a, b) => b - a)) doc.removePage(index);
  return saveStamped(doc);
}

export async function rotatePdfPages(bytes: Uint8Array, indices: number[], angle: number): Promise<Uint8Array> {
  const doc = await loadPdfDocument(bytes);
  const pages = doc.getPages();
  const unique = [...new Set(indices)].filter((index) => index >= 0 && index < pages.length);
  if (unique.length === 0) throw new Error('Elige al menos una página para rotar.');
  for (const index of unique) {
    const page = pages[index]!;
    const current = normalizeRotation(page.getRotation().angle);
    page.setRotation(degrees(normalizeRotation(current + angle)));
  }
  return saveStamped(doc);
}

/* ------------------------------------------------------------------ */
/* Metadatos                                                           */
/* ------------------------------------------------------------------ */

export interface PdfMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
}

export async function getPdfMetadata(bytes: Uint8Array): Promise<PdfMetadata> {
  const doc = await loadPdfDocument(bytes);
  return {
    title: doc.getTitle() ?? '',
    author: doc.getAuthor() ?? '',
    subject: doc.getSubject() ?? '',
    keywords: (doc.getKeywords() ?? '').trim(),
    creator: doc.getCreator() ?? '',
    producer: doc.getProducer() ?? '',
  };
}

export async function updatePdfMetadata(bytes: Uint8Array, metadata: PdfMetadata): Promise<Uint8Array> {
  const doc = await loadPdfDocument(bytes);
  doc.setTitle(metadata.title.trim());
  doc.setAuthor(metadata.author.trim());
  doc.setSubject(metadata.subject.trim());
  doc.setKeywords(
    metadata.keywords
      .split(/[,;]+/)
      .map((keyword) => keyword.trim())
      .filter(Boolean),
  );
  doc.setCreator(metadata.creator.trim() || 'GDO PDF');
  doc.setProducer(metadata.producer.trim() || APP_SIGNATURE);
  doc.setModificationDate(new Date());
  return doc.save({ useObjectStreams: true, addDefaultPage: true });
}

/* ------------------------------------------------------------------ */
/* Marca de agua                                                       */
/* ------------------------------------------------------------------ */

export type WatermarkLayout = 'center' | 'diagonal' | 'tile';

export interface WatermarkOptions {
  text: string;
  pageIndices: number[];
  layout: WatermarkLayout;
  family: FontFamily;
  fontSize: number;
  color: string;
  opacity: number;
}

export async function addWatermark(bytes: Uint8Array, options: WatermarkOptions, onProgress?: ProgressFn): Promise<Uint8Array> {
  const rawText = options.text.trim();
  if (!rawText) throw new Error('Escribe el texto de la marca de agua.');
  const doc = await loadPdfDocument(bytes);
  const font = await doc.embedFont(standardFontKey(options.family, true));
  const text = sanitizeTextForFont(rawText, font).replace(/\n+/g, ' ').trim();
  if (!text) throw new Error('El texto no contiene caracteres que se puedan dibujar con la fuente elegida.');
  const color = hexToRgb(options.color);
  const opacity = Math.min(0.9, Math.max(0.03, options.opacity));
  const pages = doc.getPages();
  const targets = [...new Set(options.pageIndices)].filter((index) => index >= 0 && index < pages.length).sort((a, b) => a - b);

  for (let order = 0; order < targets.length; order += 1) {
    const page = pages[targets[order]!]!;
    const { width: vw, height: vh } = visualGeometry(page);
    const minSide = Math.min(vw, vh);

    if (options.layout === 'tile') {
      let size = Math.max(11, Math.min(options.fontSize * 0.52, minSide * 0.085));
      let textWidth = font.widthOfTextAtSize(text, size);
      if (textWidth > vw * 0.62) {
        size = Math.max(8, size * ((vw * 0.62) / textWidth));
        textWidth = font.widthOfTextAtSize(text, size);
      }
      const angle = 35;
      const radians = (angle * Math.PI) / 180;
      const tileWidth = textWidth * 1.55 + size * 2;
      const tileHeight = Math.max(size * 4.4, 34);
      let row = 0;
      for (let cy = -tileHeight; cy <= vh + tileHeight; cy += tileHeight) {
        const offset = row % 2 === 0 ? 0 : tileWidth / 2;
        for (let cx = -tileWidth + offset; cx <= vw + tileWidth; cx += tileWidth) {
          const vx = cx - (textWidth / 2) * Math.cos(radians);
          const vyTop = cy + (textWidth / 2) * Math.sin(radians);
          drawVisualText(page, font, text, { vx, vyTop, size, color, opacity, extraAngle: angle });
        }
        row += 1;
      }
    } else {
      let size = Math.max(12, options.fontSize);
      let textWidth = font.widthOfTextAtSize(text, size);
      const maxWidth = vw * 0.86;
      if (textWidth > maxWidth) {
        size *= maxWidth / textWidth;
        textWidth = font.widthOfTextAtSize(text, size);
      }
      if (options.layout === 'center') {
        // Si no cabe a lo alto, se reduce proporcionalmente.
        if (size > vh * 0.3) {
          size = vh * 0.3;
          textWidth = font.widthOfTextAtSize(text, size);
        }
        const vx = vw / 2 - textWidth / 2;
        const vyTop = vh / 2 + size * 0.34;
        drawVisualText(page, font, text, { vx, vyTop, size, color, opacity });
      } else {
        const angle = 35;
        const radians = (angle * Math.PI) / 180;
        const diagonalSpan = textWidth * Math.cos(radians) + size;
        const diagonalHeight = textWidth * Math.sin(radians) + size;
        if (diagonalSpan > vw * 0.92 || diagonalHeight > vh * 0.92) {
          const shrink = Math.min((vw * 0.92) / diagonalSpan, (vh * 0.92) / diagonalHeight);
          size *= shrink;
          textWidth = font.widthOfTextAtSize(text, size);
        }
        const vx = vw / 2 - (textWidth / 2) * Math.cos(radians);
        const vyTop = vh / 2 + (textWidth / 2) * Math.sin(radians);
        drawVisualText(page, font, text, { vx, vyTop, size, color, opacity, extraAngle: angle });
      }
    }
    onProgress?.(order + 1, targets.length);
  }

  return saveStamped(doc);
}

/* ------------------------------------------------------------------ */
/* Numeración de páginas                                               */
/* ------------------------------------------------------------------ */

export type PageNumberPosition = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
export type PageNumberTemplate = 'n' | 'n-de-total' | 'pagina-n-de-total' | 'custom';

export interface PageNumberOptions {
  pageIndices: number[];
  template: PageNumberTemplate;
  customTemplate: string;
  position: PageNumberPosition;
  startNumber: number;
  fontSize: number;
  margin: number;
  color: string;
  family: FontFamily;
}

export async function addPageNumbers(bytes: Uint8Array, options: PageNumberOptions, onProgress?: ProgressFn): Promise<Uint8Array> {
  const doc = await loadPdfDocument(bytes);
  const font = await doc.embedFont(standardFontKey(options.family, false));
  const color = hexToRgb(options.color);
  const pages = doc.getPages();
  const targets = [...new Set(options.pageIndices)].filter((index) => index >= 0 && index < pages.length).sort((a, b) => a - b);
  if (targets.length === 0) throw new Error('Elige al menos una página para numerar.');
  const start = Math.max(0, Math.floor(options.startNumber));
  const total = start + targets.length - 1;
  const size = Math.max(6, Math.min(48, options.fontSize));
  const margin = Math.max(8, options.margin);

  for (let order = 0; order < targets.length; order += 1) {
    const page = pages[targets[order]!]!;
    const { width: vw, height: vh } = visualGeometry(page);
    const current = start + order;
    let template = '{n}';
    if (options.template === 'n-de-total') template = '{n} de {total}';
    if (options.template === 'pagina-n-de-total') template = 'Página {n} de {total}';
    if (options.template === 'custom') template = options.customTemplate.trim() || '{n}';
    const label = sanitizeTextForFont(
      template.replace(/\{n\}/g, String(current)).replace(/\{total\}/g, String(total)).replace(/\n+/g, ' '),
      font,
    );
    if (!label) continue;
    const textWidth = font.widthOfTextAtSize(label, size);
    const [vertical, horizontal] = options.position.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];
    let vx: number;
    if (horizontal === 'left') vx = margin;
    else if (horizontal === 'right') vx = vw - margin - textWidth;
    else vx = (vw - textWidth) / 2;
    const vyTop = vertical === 'top' ? margin + size * 0.82 : vh - margin;
    drawVisualText(page, font, label, { vx, vyTop, size, color });
    onProgress?.(order + 1, targets.length);
  }

  return saveStamped(doc);
}

/* ------------------------------------------------------------------ */
/* Firma con imagen                                                    */
/* ------------------------------------------------------------------ */

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export async function signPdfWithImage(
  bytes: Uint8Array,
  input: { pageIndex: number; pngBytes: Uint8Array; rect: NormalizedRect },
): Promise<Uint8Array> {
  if (input.rect.width <= 0 || input.rect.height <= 0) throw new Error('La firma no tiene tamaño visible.');
  const doc = await loadPdfDocument(bytes);
  const page = doc.getPages()[input.pageIndex];
  if (!page) throw new Error('La página elegida para firmar no existe.');
  const image = await doc.embedPng(input.pngBytes);
  const clamped: NormalizedRect = {
    x: Math.max(0, input.rect.x),
    y: Math.max(0, input.rect.y),
    width: Math.min(1, input.rect.width),
    height: Math.min(1, input.rect.height),
  };
  drawImageInVisualRect(page, image, clamped);
  return saveStamped(doc);
}

/* ------------------------------------------------------------------ */
/* Imágenes insertadas en páginas                                      */
/* ------------------------------------------------------------------ */

export interface ImageOverlayItem {
  pageIndex: number;
  /** Rectángulo normalizado (0–1) desde la esquina superior izquierda visual. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Bytes originales de la imagen (PNG o JPEG). */
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  /** Giro horario en grados: 0, 90, 180 o 270. */
  rotation?: number;
  /** Opacidad entre 0 y 1. */
  opacity?: number;
}

/**
 * Incrusta imágenes (PNG/JPEG) encima del contenido de la página, en el orden
 * recibido. Cada imagen se dibuja en su rectángulo visual con giro y opacidad,
 * sin aplanar ni modificar el resto de la página.
 */
export async function addImageOverlays(bytes: Uint8Array, items: ImageOverlayItem[]): Promise<Uint8Array> {
  const usable = items.filter((item) => item.bytes.byteLength > 0 && item.width > 0 && item.height > 0);
  if (usable.length === 0) throw new Error('No hay imágenes que insertar.');
  const doc = await loadPdfDocument(bytes);
  const pages = doc.getPages();
  for (const item of usable) {
    const page = pages[item.pageIndex];
    if (!page) continue;
    let image: PDFImage;
    try {
      image = item.mime === 'image/jpeg' ? await doc.embedJpg(item.bytes) : await doc.embedPng(item.bytes);
    } catch {
      throw new Error('No se pudo leer una de las imágenes insertadas. Prueba a convertirla a PNG o JPG.');
    }
    const { width: vw, height: vh } = visualGeometry(page);
    const rect = {
      x: Math.max(0, item.x) * vw,
      y: Math.max(0, item.y) * vh,
      width: Math.min(1, Math.max(0, item.width)) * vw,
      height: Math.min(1, Math.max(0, item.height)) * vh,
    };
    drawVisualImage(page, image, rect, normalizeQuarterRotation(item.rotation), item.opacity ?? 1);
  }
  return saveStamped(doc);
}

/**
 * Incrusta imágenes DEBAJO del contenido original de la página: antepone un
 * content stream al principio de /Contents, de modo que el texto, las líneas y
 * las imágenes que ya tenía el PDF se pintan por encima (como «Detrás del
 * texto» en Word). El resto de la página no se modifica ni se aplana.
 */
export async function addImageOverlaysBehind(bytes: Uint8Array, items: ImageOverlayItem[]): Promise<Uint8Array> {
  const usable = items.filter((item) => item.bytes.byteLength > 0 && item.width > 0 && item.height > 0);
  if (usable.length === 0) throw new Error('No hay imágenes que insertar.');
  const doc = await loadPdfDocument(bytes);
  const pages = doc.getPages();
  const operatorsByPage = new Map<number, PDFOperator[]>();
  for (const item of usable) {
    const page = pages[item.pageIndex];
    if (!page) continue;
    let image: PDFImage;
    try {
      image = item.mime === 'image/jpeg' ? await doc.embedJpg(item.bytes) : await doc.embedPng(item.bytes);
    } catch {
      throw new Error('No se pudo leer una de las imágenes insertadas. Prueba a convertirla a PNG o JPG.');
    }
    const { width: vw, height: vh } = visualGeometry(page);
    const rect = {
      x: Math.max(0, item.x) * vw,
      y: Math.max(0, item.y) * vh,
      width: Math.min(1, Math.max(0, item.width)) * vw,
      height: Math.min(1, Math.max(0, item.height)) * vh,
    };
    const matrix = visualImageMatrix(page, rect, normalizeQuarterRotation(item.rotation));
    const opacity = Math.max(0, Math.min(1, item.opacity ?? 1));
    const xObjectKey = page.node.newXObject('Image', image.ref);
    const operators = operatorsByPage.get(item.pageIndex) ?? [];
    operators.push(pushGraphicsState());
    if (opacity < 0.999) {
      const gsKey = page.node.newExtGState('GS', doc.context.obj({ Type: 'ExtGState', ca: opacity }));
      operators.push(setGraphicsState(gsKey));
    }
    operators.push(
      concatTransformationMatrix(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f),
      drawObject(xObjectKey),
      popGraphicsState(),
    );
    operatorsByPage.set(item.pageIndex, operators);
  }
  for (const [pageIndex, operators] of operatorsByPage) {
    const page = pages[pageIndex];
    if (!page) continue;
    page.node.normalize();
    const stream = PDFContentStream.of(doc.context.obj({}), operators);
    const streamRef = doc.context.register(stream);
    const contents = page.node.normalizedEntries().Contents;
    if (contents) {
      contents.insert(0, streamRef);
    } else {
      const array = doc.context.obj([]);
      page.node.set(PDFName.of('Contents'), array);
      array.push(streamRef);
    }
  }
  return saveStamped(doc);
}

/* ------------------------------------------------------------------ */
/* Edición de texto existente                                          */
/* ------------------------------------------------------------------ */

export interface TextEditPayload {
  pageIndex: number;
  text: string;
  fontSize: number;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  /** Tachado: línea horizontal a media altura de las letras. */
  strikethrough?: boolean;
  align: TextAlign;
  color: string;
  coverColor: string;
  deleted?: boolean;
  /** Texto nuevo (no existía en el PDF): no se quita texto original en su región. */
  inserted?: boolean;
  /** Si es true, no se pinta rectángulo de fondo detrás del texto. */
  transparentBackground?: boolean;
  /** Región original donde estaba el texto (para quitarlo aunque el bloque se haya desplazado). */
  stripRegion?: { x: number; y: number; width: number; height: number };
  /** Varias regiones originales que reemplaza un mismo texto (párrafos unificados en una región de flujo). */
  stripRegions?: { x: number; y: number; width: number; height: number }[];
  /** Párrafo sin editar que solo se redibuja desplazado por el flujo de los párrafos anteriores. */
  followOnly?: boolean;
  /** Si es true se intenta conservar la fuente original del PDF (incrustada o equivalente). */
  keepOriginalFont?: boolean;
  /** Fuente elegida de Word/Windows (p. ej. "Arial", "Georgia"); null si se usa la original o una estándar. */
  systemFontFamily?: string | null;
  /** Recurso /Font detectado al extraer el bloque; respaldo si el escaneo de la página falla. */
  sourceFontResource?: string | null;
  /** Rectángulo original del bloque en puntos visuales (desde arriba). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Línea base visual de la primera línea original. */
  firstBaselineY: number;
  lineHeightFactor: number;
  /** Sangría original de la primera línea (solo texto alineado a la izquierda). */
  firstLineIndent?: number;
  /** Texto original: tolera un pequeño exceso de ancho antes de partir líneas. */
  relaxedWrap?: boolean;
}

/**
 * Quita del content stream las órdenes de texto que dibujan los bloques que se
 * van a editar y devuelve, por cada región, los recursos /Font usados por esas
 * órdenes. Así el texto original desaparece de verdad (no queda debajo del
 * parche ni lo devuelve el buscador) y podemos reutilizar su tipografía. Si la
 * página tiene rotación, cajas con origen desplazado o el stream no se puede
 * interpretar, no hace nada y la edición sigue funcionando con el rectángulo de
 * fondo y las fuentes estándar.
 */
interface StrippedEditInfo {
  usage: RegionFontUsage;
  /** Mostraciones de texto quitadas del content stream para esta edición. */
  removed: number;
}

function stripOriginalTextFromPage(
  doc: PDFDocument,
  page: PDFPage,
  edits: TextEditPayload[],
): StrippedEditInfo[] | null {
  const geometry = visualGeometry(page);
  if (geometry.rotation !== 0) return null;

  // Regiones en coordenadas de usuario PDF, relativas a la caja visible (CropBox).
  const originX = geometry.originX;
  const originY = geometry.originY;

  const combined = readPageContentBytes(doc, page);
  if (!combined) return null;

  const padding = 2.5;
  const regions: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const ownerByRegion: number[] = [];
  edits.forEach((edit, editIndex) => {
    // Los párrafos que el flujo ha desplazado se quitan de su posición original;
    // una región de flujo puede reemplazar varios bloques originales a la vez.
    const rects = edit.stripRegions ?? [edit.stripRegion ?? edit];
    for (const region of rects) {
      regions.push({
        x0: originX + region.x - padding,
        x1: originX + region.x + region.width + padding,
        y0: originY + geometry.rawHeight - (region.y + region.height) - padding,
        y1: originY + geometry.rawHeight - region.y + padding,
      });
      ownerByRegion.push(editIndex);
    }
  });

  const filtered = removeTextInRegions(combined, regions);
  if (!filtered || filtered.removed === 0) return null;

  const usageByEdit: RegionFontUsage[] = edits.map(() => ({}));
  const removedByEdit: number[] = edits.map(() => 0);
  filtered.fontsByRegion.forEach((usage, regionIndex) => {
    const owner = ownerByRegion[regionIndex];
    if (owner === undefined || !usage) return;
    const target = usageByEdit[owner]!;
    for (const [font, weight] of Object.entries(usage)) target[font] = (target[font] ?? 0) + weight;
  });
  filtered.removedByRegion.forEach((count, regionIndex) => {
    const owner = ownerByRegion[regionIndex];
    if (owner !== undefined) removedByEdit[owner] = (removedByEdit[owner] ?? 0) + count;
  });

  const newStream = doc.context.flateStream(filtered.bytes);
  const newRef = doc.context.register(newStream);
  page.node.set(PDFName.of('Contents'), newRef);
  return usageByEdit.map((usage, index) => ({ usage, removed: removedByEdit[index] ?? 0 }));
}

type PdfFontkit = Parameters<PDFDocument['registerFontkit']>[0];

const bundledFontCache = new Map<string, Promise<Uint8Array | null>>();
const subsetCache = new Map<string, Promise<Uint8Array | null>>();
const fontCharsetCache = new WeakMap<PDFFont, Set<number>>();
const fontByteCoverage = new WeakMap<Uint8Array, Set<number> | null>();

/** Comprueba caracteres soportados sobre los bytes de una fuente antes de incrustarla. */
async function fontBytesCoverText(fontBytes: Uint8Array, text: string): Promise<boolean> {
  if (!text) return true;
  let charset = fontByteCoverage.get(fontBytes);
  if (charset === undefined) {
    try {
      const module = await import('@pdf-lib/fontkit');
      const candidate = module as unknown as {
        default?: { create?: (bytes: Uint8Array) => { characterSet?: number[] } };
        create?: (bytes: Uint8Array) => { characterSet?: number[] };
      };
      const fontkit = candidate.default ?? candidate;
      if (typeof fontkit?.create !== 'function') {
        fontByteCoverage.set(fontBytes, null);
        return true;
      }
      const parsed = fontkit.create(fontBytes) as { characterSet?: number[]; fonts?: { characterSet?: number[] }[] };
      const characterSet = Array.isArray(parsed.characterSet)
        ? parsed.characterSet
        : (parsed.fonts?.[0]?.characterSet ?? []);
      charset = new Set(characterSet);
    } catch {
      charset = null;
    }
    fontByteCoverage.set(fontBytes, charset);
  }
  if (charset === null) return false;
  for (const char of text) {
    if (char === '\n' || char === '\r' || char === '\t') continue;
    const codePoint = char.codePointAt(0);
    if (codePoint !== undefined && !charset.has(codePoint)) return false;
  }
  return true;
}

function loadBundledFont(file: string): Promise<Uint8Array | null> {
  let pending = bundledFontCache.get(file);
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(new URL(`/fonts/${file}`, window.location.origin).toString());
        if (!response.ok) return null;
        return new Uint8Array(await response.arrayBuffer());
      } catch {
        return null;
      }
    })();
    bundledFontCache.set(file, pending);
  }
  return pending;
}

/** Comprueba que la fuente tenga glifo para todos los caracteres del texto nuevo. */
function coversText(font: PDFFont, text: string): boolean {
  if (!text) return true;
  let charset = fontCharsetCache.get(font);
  if (!charset) {
    try {
      charset = new Set(font.getCharacterSet());
    } catch {
      return true;
    }
    fontCharsetCache.set(font, charset);
  }
  for (const char of text) {
    if (char === '\n' || char === '\r' || char === '\t') continue;
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) continue;
    if (!charset.has(codePoint)) return false;
  }
  return true;
}

/**
 * Aplica ediciones sobre texto ya existente en el PDF:
 *   1. Quita del content stream el texto original de los bloques editados.
 *   2. Redibuja el texto nuevo en la misma posición con su fuente original
 *      (incrustada del PDF o la equivalente métrica Carlito/Caladea) cuando no
 *      se elige otra tipografía, y con la fuente estándar elegida en caso contrario.
 *   3. Tapa el bloque con el color de fondo detectado (respaldo si no se pudo
 *      eliminar el texto original) y dibuja el reemplazo con el mismo ajuste de
 *      línea que la vista previa.
 * No refluye el resto de la página (PDF es de maquetación fija).
 */
export async function applyTextEdits(bytes: Uint8Array, edits: TextEditPayload[]): Promise<Uint8Array> {
  if (edits.length === 0) throw new Error('No hay ningún texto modificado para aplicar.');
  const doc = await loadPdfDocument(bytes);
  const pages = doc.getPages();
  const pageFontMaps = pages.map((page) => readPageFonts(doc, page));
  const fonts = new Map<string, PDFFont>();
  const failedFonts = new Set<string>();
  let fontkitReady: Promise<void> | null = null;

  const ensureFontkit = (): Promise<void> => {
    if (!fontkitReady) {
      fontkitReady = import('@pdf-lib/fontkit').then((module) => {
        const candidate = module as unknown as { default?: PdfFontkit };
        const fontkit = candidate.default ?? (module as unknown as PdfFontkit);
        doc.registerFontkit(fontkit);
      });
    }
    return fontkitReady;
  };

  // pdf-lib incrusta los bytes tal cual (subset: false): las fuentes del PDF ya
  // vienen subseteadas y las sustitutas se subsetean antes con HarfBuzz, porque
  // el subsetter propio de pdf-lib corrompe algunas fuentes modernas.
  const embedCustomFont = async (cacheKey: string, fontBytes: Uint8Array): Promise<PDFFont | null> => {
    const existing = fonts.get(cacheKey);
    if (existing) return existing;
    if (failedFonts.has(cacheKey)) return null;
    try {
      await ensureFontkit();
      const embedded = await doc.embedFont(fontBytes, {
        subset: false,
        // Sin ligaduras, sustituciones contextuales ni ccmp: cada carácter usa su
        // glifo directo (la «ó» precompuesta de su cmap) y el texto sigue siendo
        // seleccionable/buscable. Con ccmp activo, fontkit descompone «ó» en «o» +
        // acento combinante y, en fuentes subseteadas por HarfBuzz, no logra
        // recomponerla: el acento se perdía al dibujar y al extraer el texto.
        features: { liga: false, clig: false, dlig: false, calt: false, ccmp: false, rlig: false, locl: false },
      });
      fonts.set(cacheKey, embedded);
      return embedded;
    } catch {
      failedFonts.add(cacheKey);
      return null;
    }
  };

  const getStandardFont = async (family: FontFamily, bold: boolean, italic: boolean): Promise<PDFFont> => {
    const key = `std:${family}:${bold ? 1 : 0}:${italic ? 1 : 0}`;
    let font = fonts.get(key);
    if (!font) {
      font = await doc.embedFont(standardFontKey(family, bold, italic));
      fonts.set(key, font);
    }
    return font;
  };

  // Primero eliminamos el texto original de todas las páginas afectadas, antes
  // de que pdf-lib empiece a añadir content streams con el texto nuevo.
  const editsByPage = new Map<number, TextEditPayload[]>();
  for (const edit of edits) {
    // Los textos nuevos no sustituyen a nada: no se toca el contenido original.
    if (edit.inserted) continue;
    const list = editsByPage.get(edit.pageIndex) ?? [];
    list.push(edit);
    editsByPage.set(edit.pageIndex, list);
  }
  const regionUsageByEdit = new Map<TextEditPayload, RegionFontUsage | undefined>();
  // Ediciones cuyo texto original sí se quitó del content stream: no necesitan
  // rectángulo de fondo (taparlo ocultaría líneas, colores o fondos de la página).
  const strippedEdits = new Set<TextEditPayload>();
  // Páginas en las que sí se pudo quitar el texto original del content stream.
  const strippedPages = new Set<number>();
  for (const [pageIndex, pageEdits] of editsByPage) {
    const page = pages[pageIndex];
    const stripped = page ? stripOriginalTextFromPage(doc, page, pageEdits) : null;
    if (stripped) strippedPages.add(pageIndex);
    pageEdits.forEach((edit, index) => {
      const info = stripped?.[index];
      regionUsageByEdit.set(edit, info?.usage);
      if (info && info.removed > 0) strippedEdits.add(edit);
    });
  }

  /** Resuelve una fuente elegida explícitamente del catálogo de Word/Windows y la subsetea al texto. */
  const resolveChosenSystemFont = async (
    familyName: string,
    bold: boolean,
    italic: boolean,
    text: string,
  ): Promise<PDFFont | null> => {
    const key = `syssel:${familyName.toLowerCase()}|${bold ? 1 : 0}:${italic ? 1 : 0}|${text}`;
    const cached = fonts.get(key);
    if (cached) return cached;
    let pending = subsetCache.get(key);
    if (!pending) {
      pending = (async () => {
        const { resolveSystemFont } = await import('./systemFonts');
        const fullBytes = await resolveSystemFont(familyName, bold, italic, true);
        if (!fullBytes || !(await fontBytesCoverText(fullBytes, text))) return null;
        const { subsetTrueTypeFont } = await import('./fontSubset');
        return subsetTrueTypeFont(fullBytes, text);
      })();
      subsetCache.set(key, pending);
    }
    const subsetBytes = await pending;
    if (!subsetBytes) return null;
    const font = await embedCustomFont(key, subsetBytes);
    return font && coversText(font, text) ? font : null;
  };

  /** Elige la fuente con la que redibujar un bloque editado. */
  const resolveEditFont = async (
    edit: TextEditPayload,
    pageIndex: number,
  ): Promise<{ font: PDFFont; layoutFamily: FontFamily }> => {
    const bold = edit.bold;
    const italic = edit.italic;
    if (edit.inserted === true || edit.keepOriginalFont !== true) {
      if (edit.systemFontFamily) {
        const chosen = await resolveChosenSystemFont(edit.systemFontFamily, bold, italic, edit.text);
        if (chosen) return { font: chosen, layoutFamily: edit.family };
      }
      return { font: await getStandardFont(edit.family, bold, italic), layoutFamily: edit.family };
    }

    const fontsOnPage: Map<string, PageFontInfo> = pageFontMaps[pageIndex] ?? new Map();
    const usageResource = dominantFontResource(regionUsageByEdit.get(edit));
    // En párrafos solo desplazados por el flujo, su región puede solaparse con la
    // de otro bloque: se prioriza la fuente detectada para ese bloque.
    const resource = edit.followOnly
      ? (edit.sourceFontResource ?? usageResource ?? null)
      : (usageResource ?? edit.sourceFontResource ?? null);
    let sourceInfo = resource ? (fontsOnPage.get(resource) ?? null) : null;
    if (!sourceInfo) {
      for (const info of fontsOnPage.values()) {
        if (info.family === edit.family && info.bold === bold && info.italic === italic) {
          sourceInfo = info;
          break;
        }
      }
    }
    if (!sourceInfo) {
      return { font: await getStandardFont(edit.family, bold, italic), layoutFamily: edit.family };
    }
    const layoutFamily = sourceInfo.family;

    // 1) La misma fuente incrustada en el PDF (mejor fidelidad; puede ser un subconjunto).
    //    Se reincrusta tal cual (subset: false): pdf-lib puede corromper al volver a
    //    subsetear una fuente que ya venía subseteada en el PDF original.
    const variant = findVariantFont(fontsOnPage, sourceInfo, bold, italic);
    // Las fuentes subseteadas del PDF (prefijo ABCDEF+) no se reincrustan tal cual:
    // pdf-lib/fontkit pueden perder su mapa de glifos y dibujar caracteres basura.
    // En ese caso se usa la misma fuente instalada en Windows, la equivalente métrica
    // incluida o la estándar PDF.
    if (
      variant?.fontBytes &&
      !variant.subset &&
      variant.embedded !== null &&
      (await fontBytesCoverText(variant.fontBytes, edit.text))
    ) {
      const embedded = await embedCustomFont(`emb:${pageIndex}:${variant.resource}`, variant.fontBytes);
      if (embedded && coversText(embedded, edit.text)) return { font: embedded, layoutFamily };
    }

    // 2) La misma fuente instalada en Windows/Word (Arial, Calibri, Aptos, Georgia...),
    //    servida por el backend local y subseteada al texto exacto del bloque.
    {
      const systemKey = `sys:${sourceInfo.baseFont}|${bold ? 1 : 0}:${italic ? 1 : 0}|${edit.text}`;
      let systemFont = fonts.get(systemKey);
      if (!systemFont) {
        let pending = subsetCache.get(systemKey);
        if (!pending) {
          pending = (async () => {
            const { resolveSystemFont } = await import('./systemFonts');
            const fullBytes = await resolveSystemFont(sourceInfo.baseFont, bold, italic);
            if (!fullBytes || !(await fontBytesCoverText(fullBytes, edit.text))) return null;
            const { subsetTrueTypeFont } = await import('./fontSubset');
            return subsetTrueTypeFont(fullBytes, edit.text);
          })();
          subsetCache.set(systemKey, pending);
        }
        const subsetBytes = await pending;
        if (subsetBytes) systemFont = (await embedCustomFont(systemKey, subsetBytes)) ?? undefined;
      }
      if (systemFont && coversText(systemFont, edit.text)) return { font: systemFont, layoutFamily };
    }

    // 3) Equivalente métrica incluida con la aplicación (Carlito ≈ Calibri, Caladea ≈ Cambria,
    //    Liberation Sans ≈ Arial). Se subsetea con HarfBuzz al texto exacto del bloque.
    const substituteFile = bundledSubstituteFile(sourceInfo.familyKey, bold, italic);
    if (substituteFile) {
      const subsetKey = `sub:${substituteFile}|${edit.text}`;
      let substitute = fonts.get(subsetKey);
      if (!substitute) {
        let pending = subsetCache.get(subsetKey);
        if (!pending) {
          pending = (async () => {
            const fullBytes = await loadBundledFont(substituteFile);
            if (!fullBytes || !(await fontBytesCoverText(fullBytes, edit.text))) return null;
            const { subsetTrueTypeFont } = await import('./fontSubset');
            return subsetTrueTypeFont(fullBytes, edit.text);
          })();
          subsetCache.set(subsetKey, pending);
        }
        const subsetBytes = await pending;
        if (subsetBytes) substitute = (await embedCustomFont(subsetKey, subsetBytes)) ?? undefined;
      }
      if (substitute && coversText(substitute, edit.text)) return { font: substitute, layoutFamily };
    }

    // 4) Reserva: fuente estándar PDF equivalente según la familia detectada.
    return { font: await getStandardFont(layoutFamily, bold, italic), layoutFamily };
  };

  for (const edit of edits) {
    if (edit.followOnly && !strippedPages.has(edit.pageIndex)) {
      // Si no se pudo quitar el texto original (página girada, texto en XObject…),
      // se deja el párrafo en su sitio en vez de duplicarlo más abajo.
      continue;
    }
    const page = pages[edit.pageIndex];
    if (!page) continue;
    const geometry = visualGeometry(page);
    const safeSize = Math.max(4, Math.min(300, edit.fontSize || 12));
    const pad = 1.6;

    let top = edit.y - pad;
    let bottom = edit.y + edit.height + pad;
    let left = edit.x - pad;
    let right = edit.x + edit.width + pad;

    if (!edit.deleted) {
      const { font, layoutFamily } = await resolveEditFont(edit, edit.pageIndex);
      const layout = layoutText({
        text: edit.text,
        font,
        fontSize: safeSize,
        family: layoutFamily,
        align: edit.align,
        x: edit.x,
        width: edit.width,
        firstBaselineY: edit.firstBaselineY,
        lineHeightFactor: Math.max(0.5, Math.min(4, Number.isFinite(edit.lineHeightFactor) ? edit.lineHeightFactor : 1.2)),
        firstLineIndent: edit.firstLineIndent ?? 0,
        relaxedWrap: edit.relaxedWrap === true && edit.inserted !== true,
      });

      top = Math.min(top, layout.top - pad);
      bottom = Math.max(bottom, layout.bottom + pad);
      left = Math.min(left, edit.x - pad);
      right = Math.max(right, edit.x + edit.width + pad);

      // Tapar el texto original solo si no se pudo quitar del content stream.
      // Los cuadros nuevos sin fondo no pintan nada detrás del texto.
      if (edit.transparentBackground !== true && !strippedEdits.has(edit)) {
        const coverRect = {
          x: left / geometry.width,
          y: top / geometry.height,
          width: (right - left) / geometry.width,
          height: (bottom - top) / geometry.height,
        };
        drawVisualRect(page, coverRect, hexToRgb(edit.coverColor));
      }

      const color = hexToRgb(edit.color);
      const thickness = Math.max(0.6, safeSize * 0.055);
      for (const line of layout.lines) {
        if (!line.text) continue;
        drawVisualText(page, font, line.text, {
          vx: line.x,
          vyTop: line.baselineY,
          size: safeSize,
          color,
        });
        if (edit.underline && line.text.trim()) {
          drawVisualRect(
            page,
            {
              x: line.x / geometry.width,
              y: (line.baselineY + safeSize * 0.11) / geometry.height,
              width: line.width / geometry.width,
              height: thickness / geometry.height,
            },
            color,
          );
        }
        if (edit.strikethrough && line.text.trim()) {
          // Media altura de las minúsculas: ~0,3 em por encima de la línea base.
          drawVisualRect(
            page,
            {
              x: line.x / geometry.width,
              y: (line.baselineY - safeSize * 0.3) / geometry.height,
              width: line.width / geometry.width,
              height: thickness / geometry.height,
            },
            color,
          );
        }
      }
    } else if (!strippedEdits.has(edit)) {
      const coverRect = {
        x: left / geometry.width,
        y: top / geometry.height,
        width: (right - left) / geometry.width,
        height: (bottom - top) / geometry.height,
      };
      drawVisualRect(page, coverRect, hexToRgb(edit.coverColor));
    }
  }

  return saveStamped(doc);
}
