import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { FontFamily } from './engine';
import { renderPageToCanvas } from './render';
import { resolveBlockSourceFonts, type PdfSourceFont } from './textFonts';
import { baselineRatio, type TextAlign } from './textLayout';

export interface ExtractedTextLine {
  text: string;
  x: number;
  width: number;
  baselineY: number;
  fontSize: number;
}

export interface ExtractedTextBlock {
  id: string;
  pageIndex: number;
  pageNumber: number;
  text: string;
  /** Rectángulo visual del bloque en puntos (desde arriba). */
  x: number;
  y: number;
  width: number;
  height: number;
  firstBaselineY: number;
  lineHeightFactor: number;
  fontSize: number;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
  color: string;
  coverColor: string;
  lines: ExtractedTextLine[];
  pageWidth: number;
  pageHeight: number;
  /** Fuente original detectada en los recursos del PDF (null si no se pudo resolver). */
  sourceFont?: PdfSourceFont | null;
  /** Cuadro de texto nuevo creado dentro del editor (no procede del PDF original). */
  isNew?: boolean;
  /** Bloque sintético que agrupa varios párrafos consecutivos para editarlos como un texto continuo. */
  isRegion?: boolean;
}

interface RawItem {
  text: string;
  x: number;
  baselineY: number;
  width: number;
  fontSize: number;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
}

interface LineAccumulator {
  text: string;
  x0: number;
  x1: number;
  baselineY: number;
  fontSize: number;
  styleWeights: Map<string, number>;
  primaryFamily: FontFamily;
}

interface BlockAccumulator {
  lines: LineAccumulator[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  lastBaselineY: number;
  lastFontSize: number;
  styleWeights: Map<string, number>;
}

function styleKey(family: FontFamily, bold: boolean, italic: boolean): string {
  return `${family}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
}

function dominantStyle(weights: Map<string, number>): { family: FontFamily; bold: boolean; italic: boolean } {
  let best = 'sans|0|0';
  let bestWeight = -1;
  for (const [key, weight] of weights) {
    if (weight > bestWeight) {
      best = key;
      bestWeight = weight;
    }
  }
  const [family, bold, italic] = best.split('|');
  return { family: (family as FontFamily) ?? 'sans', bold: bold === '1', italic: italic === '1' };
}

/** Multiplica matrices afines [a,b,c,d,e,f] como hace PDF.js Util.transform. */
function multiplyTransform(m1: number[], m2: number[]): number[] {
  return [
    m1[0]! * m2[0]! + m1[2]! * m2[1]!,
    m1[1]! * m2[0]! + m1[3]! * m2[1]!,
    m1[0]! * m2[2]! + m1[2]! * m2[3]!,
    m1[1]! * m2[2]! + m1[3]! * m2[3]!,
    m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
    m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!,
  ];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function roundToHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

function toHex(r: number, g: number, b: number): string {
  const part = (channel: number) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

function distanceSq(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr + dg * dg + db * db;
}

/**
 * Detecta el color de fondo y el color dominante del texto de un bloque a partir
 * de los píxeles renderizados de la página. Así el parche que tapa el texto
 * original se integra con el fondo (blanco, gris, color, etc.).
 */
function sampleBlockPalette(
  pixels: ImageData,
  scale: number,
  block: { x: number; y: number; width: number; height: number },
): { color: string; coverColor: string } {
  const left = Math.max(0, Math.floor(block.x * scale) - 1);
  const top = Math.max(0, Math.floor(block.y * scale) - 1);
  const right = Math.min(pixels.width, Math.ceil((block.x + block.width) * scale) + 1);
  const bottom = Math.min(pixels.height, Math.ceil((block.y + block.height) * scale) + 1);
  if (right <= left || bottom <= top) return { color: '#18191B', coverColor: '#FFFFFF' };

  interface Bucket {
    count: number;
    r: number;
    g: number;
    b: number;
  }
  const buckets = new Map<number, Bucket>();
  for (let y = top; y < bottom; y += 1) {
    let index = (y * pixels.width + left) * 4;
    for (let x = left; x < right; x += 1) {
      const r = pixels.data[index]!;
      const g = pixels.data[index + 1]!;
      const b = pixels.data[index + 2]!;
      index += 4;
      // Cuantización a 32 niveles por canal (5 bits).
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { count: 0, r: 0, g: 0, b: 0 };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
    }
  }

  const averages = [...buckets.values()].map((bucket) => ({
    count: bucket.count,
    r: bucket.r / bucket.count,
    g: bucket.g / bucket.count,
    b: bucket.b / bucket.count,
  }));

  let background = averages[0]!;
  for (const candidate of averages) {
    if (candidate.count > background.count) background = candidate;
  }
  const coverColor = toHex(background.r, background.g, background.b);

  // El texto son los píxeles claramente distintos del fondo. Ponderamos por
  // contraste para quedarnos con el color del núcleo de las letras y no con los
  // bordes suavizados (antialiasing), que pueden teñirse del fondo.
  let textCluster: (typeof averages)[number] | null = null;
  let bestScore = 0;
  for (const candidate of averages) {
    if (candidate === background) continue;
    const dist2 = distanceSq(candidate, background);
    if (dist2 < 55 * 55) continue;
    const score = candidate.count * Math.min(dist2, 400 * 400);
    if (score > bestScore) {
      bestScore = score;
      textCluster = candidate;
    }
  }
  const color = textCluster ? toHex(textCluster.r, textCluster.g, textCluster.b) : '#18191B';
  return { color, coverColor };
}

/**
 * Extrae bloques de texto editables de una página: agrupa fragmentos de PDF.js en
 * líneas y párrafos, detecta tipografía, estilos, alineación original y colores.
 * Omite texto girado (páginas rotadas 90/270) para no deformarlo.
 */
export async function extractPageTextBlocks(
  doc: PDFDocumentProxy,
  pageNumber: number,
  pageIndex: number,
  pdfBytes?: Uint8Array,
): Promise<ExtractedTextBlock[]> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const pageWidth = viewport.width;
  const pageHeight = viewport.height;

  // Necesario para que commonObjs contenga la información de las fuentes (bold/italic).
  try {
    await page.getOperatorList();
  } catch {
    // Si falla, seguimos con la información básica de getTextContent.
  }

  const textContent = await page.getTextContent();
  const items: RawItem[] = [];

  for (const rawItem of textContent.items) {
    if (!('str' in rawItem)) continue;
    const item = rawItem;
    const rawText = item.str.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!rawText) continue;
    if (item.dir !== 'ltr' && item.dir !== 'rtl') continue;

    const itemTransform = item.transform as number[];
    const tx = multiplyTransform(viewport.transform, itemTransform);
    // Solo texto horizontal y derecho en la página tal como se ve.
    if (!(tx[0]! > 0)) continue;
    if (Math.abs(tx[1]!) > 0.12 * Math.abs(tx[0]!)) continue;
    if (!(item.width > 0.3)) continue;

    const fontSize = Math.abs(item.height) > 0.5 ? Math.abs(item.height) : Math.hypot(itemTransform[2] ?? 0, itemTransform[3] ?? 0);
    if (!(fontSize > 1.5)) continue;

    const x = tx[4]!;
    const baselineY = tx[5]!;
    if (baselineY < -fontSize || baselineY > pageHeight + fontSize) continue;
    if (x > pageWidth + 2 || x + item.width < -2) continue;

    const style = textContent.styles[item.fontName] as { fontFamily?: string } | undefined;
    interface FontObjectInfo {
      bold?: boolean;
      italic?: boolean;
      loadedName?: string;
    }
    let fontObject: FontObjectInfo | null = null;
    try {
      fontObject = page.commonObjs.get(item.fontName) as unknown as FontObjectInfo;
    } catch {
      fontObject = null;
    }
    const loadedName = String(fontObject?.loadedName ?? '');
    const styleFamily = String(style?.fontFamily ?? '').toLowerCase();
    const label = `${loadedName} ${styleFamily} ${item.fontName}`;
    let family: FontFamily = 'sans';
    if (/courier|mono/i.test(label)) family = 'mono';
    else if (/times|serif/i.test(loadedName) || (styleFamily.includes('serif') && !styleFamily.includes('sans-serif'))) family = 'serif';
    const bold = fontObject?.bold === true || /bold|black|heavy|semibold|demi/i.test(label);
    const italic = fontObject?.italic === true || /italic|oblique/i.test(label);

    items.push({
      text: rawText,
      x,
      baselineY,
      width: item.width,
      fontSize,
      family,
      bold,
      italic,
    });
  }

  if (items.length === 0) return [];

  // 1) Agrupar fragmentos en líneas visuales.
  items.sort((a, b) => (Math.abs(a.baselineY - b.baselineY) > 0.5 ? a.baselineY - b.baselineY : a.x - b.x));
  const lines: LineAccumulator[] = [];

  for (const item of items) {
    const tolerance = Math.max(0.9, Math.min(item.fontSize, 9) * 0.18);
    let target: LineAccumulator | null = null;
    let bestGap = Number.POSITIVE_INFINITY;

    for (const line of lines) {
      if (Math.abs(line.baselineY - item.baselineY) > tolerance) continue;
      const gap = item.x - line.x1;
      const maxGap = Math.max(10, Math.max(item.fontSize, line.fontSize) * 1.7);
      if (gap < -Math.max(2, item.fontSize * 0.45) || gap > maxGap) continue;
      if (gap < bestGap) {
        bestGap = gap;
        target = line;
      }
    }

    if (!target) {
      const weights = new Map<string, number>();
      weights.set(styleKey(item.family, item.bold, item.italic), item.text.length);
      lines.push({
        text: item.text,
        x0: item.x,
        x1: item.x + item.width,
        baselineY: item.baselineY,
        fontSize: item.fontSize,
        styleWeights: weights,
        primaryFamily: item.family,
      });
      continue;
    }

    const gap = item.x - target.x1;
    const needsSpace =
      gap > target.fontSize * 0.16 &&
      !/\s$/.test(target.text) &&
      !/^\s/.test(item.text);
    target.text = `${target.text}${needsSpace ? ' ' : ''}${item.text}`;
    target.x1 = Math.max(target.x1, item.x + item.width);
    if (item.fontSize > target.fontSize) target.fontSize = item.fontSize;
    const key = styleKey(item.family, item.bold, item.italic);
    target.styleWeights.set(key, (target.styleWeights.get(key) ?? 0) + item.text.length);
  }

  // 2) Agrupar líneas en bloques (párrafos) por proximidad y alineación.
  lines.sort((a, b) => (Math.abs(a.baselineY - b.baselineY) > 0.5 ? a.baselineY - b.baselineY : a.x0 - b.x0));
  const blocks: BlockAccumulator[] = [];

  for (const line of lines) {
    const lineWidth = Math.max(1, line.x1 - line.x0);
    let target: BlockAccumulator | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const block of blocks) {
      const deltaY = line.baselineY - block.lastBaselineY;
      if (deltaY <= line.fontSize * 0.45) continue;
      const maxDelta = Math.max(block.lastFontSize, line.fontSize) * 1.95 + 1.5;
      if (deltaY > maxDelta) continue;
      // No mezclar títulos grandes con párrafos de otro tamaño.
      const sizeRatio = line.fontSize / Math.max(0.1, block.lastFontSize);
      if (sizeRatio < 0.64 || sizeRatio > 1.56) continue;

      const blockWidth = Math.max(1, block.maxX - block.minX);
      const overlap = Math.min(line.x1, block.maxX) - Math.max(line.x0, block.minX);
      const overlapRatio = overlap / Math.min(lineWidth, blockWidth);
      const leftEdgeClose = Math.abs(line.x0 - block.minX) <= Math.max(7, line.fontSize * 0.6);
      if (overlapRatio < 0.42 && !leftEdgeClose) continue;

      // Preferimos el bloque inmediatamente anterior (mayor línea base).
      const score = block.lastBaselineY - Math.abs(1 - sizeRatio) * 2;
      if (score > bestScore) {
        bestScore = score;
        target = block;
      }
    }

    if (!target) {
      const weights = new Map<string, number>();
      for (const [key, weight] of line.styleWeights) weights.set(key, (weights.get(key) ?? 0) + weight);
      blocks.push({
        lines: [line],
        minX: line.x0,
        maxX: line.x1,
        minY: line.baselineY,
        maxY: line.baselineY,
        lastBaselineY: line.baselineY,
        lastFontSize: line.fontSize,
        styleWeights: weights,
      });
      continue;
    }

    target.lines.push(line);
    target.minX = Math.min(target.minX, line.x0);
    target.maxX = Math.max(target.maxX, line.x1);
    target.lastBaselineY = line.baselineY;
    target.lastFontSize = line.fontSize;
    for (const [key, weight] of line.styleWeights) {
      target.styleWeights.set(key, (target.styleWeights.get(key) ?? 0) + weight);
    }
  }

  // 3) Renderizar la página una vez para muestrear colores de cada bloque.
  const sampleScale = 1.4;
  const canvas = document.createElement('canvas');
  let pixels: ImageData | null = null;
  try {
    await renderPageToCanvas(doc, {
      pageNumber,
      canvas,
      scale: sampleScale,
      dpr: 1,
      background: '#ffffff',
    });
    pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
  } catch {
    pixels = null;
  }

  const result: ExtractedTextBlock[] = [];
  let blockCounter = 0;

  for (const block of blocks) {
    const style = dominantStyle(block.styleWeights);
    const originalText = block.lines.map((line) => line.text).join('\n');
    if (!originalText.trim()) continue;

    const totalChars = Math.max(1, originalText.replace(/\s+/g, '').length);
    const weightedSize =
      block.lines.reduce((sum, line) => sum + line.fontSize * Math.max(1, line.text.replace(/\s+/g, '').length), 0) / totalChars;
    const fontSize = Math.max(4, Math.min(200, roundToHalf(weightedSize || block.lines[0]!.fontSize)));

    let lineHeightFactor = 1.2;
    if (block.lines.length > 1) {
      const ratios: number[] = [];
      for (let index = 1; index < block.lines.length; index += 1) {
        const previous = block.lines[index - 1]!;
        const current = block.lines[index]!;
        const delta = current.baselineY - previous.baselineY;
        const averageSize = (previous.fontSize + current.fontSize) / 2;
        if (delta > 0.5 && averageSize > 0) ratios.push(delta / averageSize);
      }
      if (ratios.length > 0) lineHeightFactor = Math.max(0.85, Math.min(2.2, median(ratios)));
    }

    const [firstLine, ...restLines] = block.lines;
    const x = block.minX;
    const right = block.maxX;
    const width = Math.max(4, right - x);
    const firstBaselineY = firstLine!.baselineY;
    const lineBoxHeight = lineHeightFactor * fontSize;
    const ratio = baselineRatio(style.family, lineHeightFactor);
    const y = firstBaselineY - ratio * fontSize;
    let bottom = y + block.lines.length * lineBoxHeight;
    // Si el espaciado original no era uniforme, cubrimos también la última línea real.
    const lastLine = restLines[restLines.length - 1] ?? firstLine!;
    bottom = Math.max(bottom, lastLine.baselineY + (lineHeightFactor - ratio) * fontSize);
    const height = Math.max(fontSize * 0.8, bottom - y);

    // Alineación original a partir de las líneas.
    let align: TextAlign = 'left';
    const multi = block.lines.length > 1;
    if (multi) {
      const lefts = block.lines.map((line) => line.x0);
      const rights = block.lines.map((line) => line.x1);
      const centers = block.lines.map((line) => (line.x0 + line.x1) / 2);
      const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
      if (spread(lefts) <= Math.max(2.5, fontSize * 0.25)) align = 'left';
      else if (spread(rights) <= Math.max(2.5, fontSize * 0.25)) align = 'right';
      else if (spread(centers) <= Math.max(3, fontSize * 0.3)) align = 'center';
      else align = 'left';
    }

    const palette = pixels
      ? sampleBlockPalette(pixels, sampleScale, { x, y, width, height })
      : { color: '#18191B', coverColor: '#FFFFFF' };

    result.push({
      id: `txt_${pageIndex}_${blockCounter}`,
      pageIndex,
      pageNumber,
      text: originalText,
      x,
      y,
      width,
      height,
      firstBaselineY,
      lineHeightFactor,
      fontSize,
      family: style.family,
      bold: style.bold,
      italic: style.italic,
      align,
      color: palette.color,
      coverColor: palette.coverColor,
      lines: block.lines.map((line) => ({
        text: line.text,
        x: line.x0,
        width: Math.max(0, line.x1 - line.x0),
        baselineY: line.baselineY,
        fontSize: line.fontSize,
      })),
      pageWidth,
      pageHeight,
    });
    blockCounter += 1;
  }

  // Orden de lectura: arriba → abajo, izquierda → derecha.
  result.sort((a, b) => (Math.abs(a.y - b.y) > 3 ? a.y - b.y : a.x - b.x));
  // Reasignar ids estables tras ordenar.
  result.forEach((block, index) => {
    block.id = `txt_${pageIndex}_${index}`;
  });

  // Asociar cada bloque con su fuente real del PDF (nombre, estilos y programa
  // incrustado). Si falla, se mantiene la detección aproximada de PDF.js.
  if (pdfBytes) {
    try {
      const sourceFonts = await resolveBlockSourceFonts(
        pdfBytes,
        pageIndex,
        result.map((block) => ({ x: block.x, y: block.y, width: block.width, height: block.height, pageHeight: block.pageHeight })),
      );
      result.forEach((block, index) => {
        const sourceFont = sourceFonts[index] ?? null;
        block.sourceFont = sourceFont;
        if (sourceFont) {
          block.family = sourceFont.family;
          block.bold = sourceFont.bold;
          block.italic = sourceFont.italic;
        }
      });
    } catch {
      // Sin fuentes originales: se conserva la heurística sans/serif/mono.
    }
  }

  return result;
}
