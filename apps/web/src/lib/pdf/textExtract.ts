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
  /** Sangría de la primera línea respecto al cuerpo del párrafo (solo texto a la izquierda). */
  firstLineIndent?: number;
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
  /** Estilo dominante de la línea: no se mezclan estilos distintos en una línea. */
  styleKey: string;
}

interface BlockAccumulator {
  lines: LineAccumulator[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  lastBaselineY: number;
  lastFontSize: number;
  /** Borde derecho de la última línea añadida (para detectar final de párrafo). */
  lastX1: number;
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

  // El texto son los píxeles más alejados del fondo. El núcleo de las letras es
  // el tono de máxima distancia; los bordes suavizados (antialiasing) se acercan
  // al fondo y a veces se tiñen, así que no deben decidir el color.
  let maxDist2 = 0;
  for (const candidate of averages) {
    if (candidate === background) continue;
    const dist2 = distanceSq(candidate, background);
    if (dist2 > maxDist2) maxDist2 = dist2;
  }
  if (maxDist2 < 55 * 55) return { color: '#18191B', coverColor };
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumWeight = 0;
  for (const candidate of averages) {
    if (candidate === background) continue;
    const dist2 = distanceSq(candidate, background);
    if (dist2 < maxDist2 * 0.72) continue;
    const weight = candidate.count * dist2;
    sumR += candidate.r * weight;
    sumG += candidate.g * weight;
    sumB += candidate.b * weight;
    sumWeight += weight;
  }
  const color = sumWeight > 0 ? toHex(sumR / sumWeight, sumG / sumWeight, sumB / sumWeight) : '#18191B';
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
    // Texto con caracteres de control (fuentes con codificación rota, sin
    // ToUnicode): si se editara se redibujaría como basura y se perdería el
    // párrafo legible. Se omite para no ofrecer una edición destructiva.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(item.str)) continue;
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

    const itemStyle = styleKey(item.family, item.bold, item.italic);
    for (const line of lines) {
      if (Math.abs(line.baselineY - item.baselineY) > tolerance) continue;
      // Una negrita, cursiva o familia distinta dentro de la misma línea es otro
      // bloque editable: redibujar todo junto en un solo estilo perdería el formato.
      if (line.styleKey !== itemStyle) continue;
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
      weights.set(itemStyle, item.text.length);
      lines.push({
        text: item.text,
        x0: item.x,
        x1: item.x + item.width,
        baselineY: item.baselineY,
        fontSize: item.fontSize,
        styleWeights: weights,
        primaryFamily: item.family,
        styleKey: itemStyle,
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

  // 1b) Corregir el estilo de cada línea con la fuente real del content stream.
  // PDF.js a veces no marca como negrita fuentes Type0 (p. ej. OpenSans-Bold):
  // sin esto, un encabezado se fusionaría con el texto normal que tiene debajo.
  if (pdfBytes) {
    try {
      const lineRegions = lines.map((line) => {
        const half = Math.max(2, line.fontSize * 0.42);
        // Se encoge 0.4 pt el borde derecho: si dos estilos están pegados en la
        // misma línea, el origen del siguiente no debe caer en esta región.
        return {
          x: line.x0 - 0.15,
          y: line.baselineY - half,
          width: Math.max(1, line.x1 - line.x0 - 0.25),
          height: half * 2,
          pageHeight,
        };
      });
      // Sin padding extra: las líneas de una misma línea base (negrita + normal)
      // están pegadas y no deben robarse la fuente entre sí.
      const lineFonts = await resolveBlockSourceFonts(pdfBytes, pageIndex, lineRegions, 0);
      lines.forEach((line, index) => {
        const sourceFont = lineFonts[index];
        if (!sourceFont) return;
        const corrected = styleKey(sourceFont.family, sourceFont.bold, sourceFont.italic);
        line.styleWeights = new Map([[corrected, Math.max(1, line.text.length)]]);
        line.primaryFamily = sourceFont.family;
        line.styleKey = corrected;
      });
    } catch {
      // Sin fuentes del content stream: se conserva la detección de PDF.js.
    }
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
      // Un salto vertical claramente mayor que el interlineado normal separa
      // párrafos, filas de tabla o celdas: no se funden en un mismo bloque.
      const maxDelta = Math.max(block.lastFontSize, line.fontSize) * 1.78 + 0.6;
      if (deltaY > maxDelta) continue;
      // No mezclar líneas de distinto tamaño (rótulo/valor, título/texto…).
      if (Math.abs(line.fontSize - block.lastFontSize) > 0.6) continue;
      const sizeRatio = line.fontSize / Math.max(0.1, block.lastFontSize);

      const blockStyle = dominantStyle(block.styleWeights);
      const lineStyle = dominantStyle(line.styleWeights);
      if (blockStyle.bold !== lineStyle.bold || blockStyle.italic !== lineStyle.italic) continue;

      // La línea debe compartir alguno de los ejes del bloque: borde izquierdo
      // (párrafo normal), centro (texto centrado) o borde derecho (alineado a la
      // derecha). Un fragmento suelto (p. ej. una fracción de fórmula) que solo
      // cae dentro del ancho del bloque no se fusiona con el párrafo.
      const alignTolerance = Math.max(6, line.fontSize * 0.6);
      const leftEdgeClose = Math.abs(line.x0 - block.minX) <= alignTolerance;
      const rightEdgeClose = Math.abs(line.x1 - block.maxX) <= Math.max(4, line.fontSize * 0.5);
      const blockCenter = (block.minX + block.maxX) / 2;
      const lineCenter = (line.x0 + line.x1) / 2;
      const centeredLine = Math.abs(lineCenter - blockCenter) <= Math.max(3, line.fontSize * 0.45);
      if (!leftEdgeClose && !rightEdgeClose && !centeredLine) continue;

      // Nueva sangría de primera línea: la línea anterior terminó antes del margen
      // derecho y esta empieza más a la derecha que el cuerpo del párrafo. En texto
      // centrado los centros coinciden, así que no se parte.
      const centeredForIndent = Math.abs(lineCenter - blockCenter) <= Math.max(2.5, line.fontSize * 0.35);
      const indentedStart = line.x0 > block.minX + Math.max(6, line.fontSize * 1.0);
      const previousShort = block.lastX1 < block.maxX - Math.max(8, line.fontSize * 1.2);
      if (!centeredForIndent && indentedStart && previousShort) continue;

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
        lastX1: line.x1,
        styleWeights: weights,
      });
      continue;
    }

    target.lines.push(line);
    target.minX = Math.min(target.minX, line.x0);
    target.maxX = Math.max(target.maxX, line.x1);
    target.lastX1 = line.x1;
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
    // En párrafos con sangría de primera línea, el cuerpo empieza más a la izquierda
    // que la primera línea; guardarla evita que al redibujar se pierda el margen.
    const rawFirstLineIndent = align === 'left' && firstLine ? firstLine.x0 - x : 0;
    const firstLineIndent = rawFirstLineIndent > fontSize * 0.5 ? rawFirstLineIndent : 0;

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
      firstLineIndent,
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
