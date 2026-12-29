import type { FontFamily } from '../lib/pdf/engine';
import type { ExtractedTextBlock } from '../lib/pdf/textExtract';
import { baselineRatio, cssFontFamily } from '../lib/pdf/textLayout';
import { cssFontStackForFamily, cssFontStackForSource } from '../lib/pdf/textFonts';

/**
 * Utilidades para que la edición de texto se comporte como en Word dentro de un
 * PDF de maquetación fija: estimar el alto que ocupará un párrafo editado,
 * desplazar los párrafos siguientes de la misma columna y colocar el cursor
 * donde se hace clic.
 */

export interface FlowTextStyle {
  text: string;
  fontSize: number;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  lineHeightFactor: number;
  keepOriginalFont: boolean;
  systemFamily: string | null;
  deleted: boolean;
  align?: 'left' | 'center' | 'right';
}

/** Pila CSS con la que se dibuja el texto de un bloque en la vista previa. */
export function flowFontCss(block: ExtractedTextBlock, edit: FlowTextStyle): string {
  if (edit.keepOriginalFont && block.sourceFont) return cssFontStackForSource(block.sourceFont, edit.family);
  if (edit.systemFamily) return cssFontStackForFamily(edit.systemFamily, edit.family);
  return cssFontFamily(edit.family);
}

let measureContext: CanvasRenderingContext2D | null | undefined;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext !== undefined) return measureContext;
  if (typeof document === 'undefined') {
    measureContext = null;
    return null;
  }
  measureContext = document.createElement('canvas').getContext('2d');
  return measureContext;
}

function canvasFont(block: ExtractedTextBlock, edit: FlowTextStyle): string {
  return `${edit.italic ? 'italic ' : ''}${edit.bold ? 700 : 400} ${edit.fontSize}px ${flowFontCss(block, edit)}`;
}

/** Alto estimado (en puntos) del texto de un bloque al dibujarse en el PDF. */
export function estimateTextHeight(block: ExtractedTextBlock, edit: FlowTextStyle): number {
  if (edit.deleted) return 0;
  const width = Math.max(4, block.width + 1.5);
  const lineHeight = edit.lineHeightFactor * edit.fontSize;
  const paragraphs = edit.text.replace(/\r\n?/g, '\n').split('\n');
  const ctx = getMeasureContext();
  if (!ctx) {
    const charsPerLine = Math.max(1, Math.floor(width / Math.max(1, edit.fontSize * 0.52)));
    const lines = paragraphs.reduce((sum, paragraph) => sum + Math.max(1, Math.ceil(paragraph.length / charsPerLine)), 0);
    return Math.max(1, lines) * lineHeight;
  }
  ctx.font = canvasFont(block, edit);
  // Mismo margen de tolerancia que layoutText para textos originales: una línea
  // que solo se pasa un poco por diferencias de fuente no debe contar como dos.
  const tolerance = block.isNew ? 1 : 1.16;
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const normalized = paragraph.replace(/[ \t]+/g, ' ').trim();
    if (!normalized) {
      lines.push('');
      continue;
    }
    if (tolerance > 1 && ctx.measureText(normalized).width <= width * tolerance) {
      lines.push(normalized);
      continue;
    }
    const words = normalized.split(' ');
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= width) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (ctx.measureText(word).width <= width) {
        current = word;
      } else {
        // Palabra más larga que el ancho: se parte por caracteres, como en el PDF.
        let chunk = '';
        for (const char of word) {
          const next = chunk + char;
          if (chunk && ctx.measureText(next).width > width) {
            lines.push(chunk);
            chunk = char;
          } else {
            chunk = next;
          }
        }
        current = chunk;
      }
    }
    if (current || words.length === 0) lines.push(current);
  }
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return Math.max(1, lines.length) * lineHeight;
}

function baseStyle(block: ExtractedTextBlock): FlowTextStyle {
  return {
    text: block.text,
    fontSize: block.fontSize,
    family: block.family,
    bold: block.bold,
    italic: block.italic,
    lineHeightFactor: block.lineHeightFactor,
    keepOriginalFont: true,
    systemFamily: null,
    deleted: false,
  };
}

/**
 * Diferencia de alto (puntos) entre el texto original y el editado. Si solo han
 * cambiado propiedades que no afectan a la maquetación (color, alineación…),
 * el resultado es 0 para no mover los párrafos siguientes sin motivo.
 */
export function estimateFlowDelta(block: ExtractedTextBlock, edit: FlowTextStyle, changed: boolean): number {
  if (!changed && !edit.deleted) return 0;
  // Alto original real: líneas extraídas × interlineado (no una estimación con
  // otra fuente, que podría contar una línea de más y mover toda la página).
  const originalLines = block.lines.length > 0 ? block.lines.length : Math.max(1, block.text.split('\n').length);
  const lineHeight = block.lineHeightFactor * block.fontSize;
  const originalHeight = Math.max(1, originalLines) * lineHeight;
  if (edit.deleted) return -originalHeight;
  const nextHeight = estimateTextHeight(block, edit);
  // Si la diferencia es menor que un píxel, no se desplaza nada.
  const delta = nextHeight - originalHeight;
  return Math.abs(delta) < 0.75 ? 0 : delta;
}

/** ¿Hay otro bloque a su lado, en la misma franja vertical? (celdas, columnas, rótulos) */
function hasSideNeighbor(block: ExtractedTextBlock, allBlocks: ExtractedTextBlock[]): boolean {
  const height = Math.max(1, block.height);
  return allBlocks.some((other) => {
    if (other.id === block.id) return false;
    const overlapY = Math.min(block.y + block.height, other.y + other.height) - Math.max(block.y, other.y);
    if (overlapY < Math.min(height, Math.max(1, other.height)) * 0.45) return false;
    const sideBySide = other.x + other.width <= block.x + 4 || other.x >= block.x + block.width - 4;
    return sideBySide;
  });
}

/**
 * ¿`candidate` es un párrafo de la misma columna que debe acompañar al bloque
 * `source` cuando este cambia de alto? Los títulos/encabezados de la franja
 * superior y los pies de la franja inferior se quedan en su sitio.
 *
 * Solo se desplaza texto de prosa ancha y en una sola columna: en tablas,
 * formularios o varias columnas, mover bloques de abajo desalinearía celdas,
 * columnas y rótulos (por eso se exige que ninguno tenga vecinos laterales).
 */
export function isFlowFollower(
  source: ExtractedTextBlock,
  candidate: ExtractedTextBlock,
  pageHeight: number,
  allBlocks?: ExtractedTextBlock[],
): boolean {
  if (source.id === candidate.id) return false;
  const candidateCenter = candidate.y + candidate.height / 2;
  if (candidateCenter <= pageHeight * 0.1 || candidateCenter >= pageHeight * 0.9) return false;
  // Tiene que empezar por debajo del bloque editado (con un margen por redondeos).
  if (candidate.y < source.y + source.height - 1.5) return false;
  const overlap = Math.min(source.x + source.width, candidate.x + candidate.width) - Math.max(source.x, candidate.x);
  const reference = Math.max(1, Math.min(source.width, candidate.width));
  if (overlap < reference * 0.5) return false;
  const pageWidth = Math.max(source.pageWidth, candidate.pageWidth, 1);
  if (source.width < pageWidth * 0.45 || candidate.width < pageWidth * 0.45) return false;
  if (allBlocks && allBlocks.length > 0) {
    if (hasSideNeighbor(source, allBlocks) || hasSideNeighbor(candidate, allBlocks)) return false;
  }
  return true;
}

/**
 * Desplazamiento vertical (puntos, positivo hacia abajo) de cada bloque de la
 * página. Los bloques editados no se mueven; los párrafos siguientes de su
 * misma columna suman los cambios de alto de los bloques editados que tienen
 * encima.
 */
export function computeFlowShifts<T extends FlowTextStyle>(
  blocks: ExtractedTextBlock[],
  edits: Record<string, T>,
  pageHeight: number,
  changed: (block: ExtractedTextBlock, edit: T) => boolean,
): Map<string, number> {
  const deltas = new Map<string, number>();
  const byId = new Map<string, ExtractedTextBlock>();
  for (const block of blocks) {
    byId.set(block.id, block);
    const edit = edits[block.id];
    if (!edit) continue;
    const delta = estimateFlowDelta(block, edit, changed(block, edit));
    if (Math.abs(delta) > 0.01) deltas.set(block.id, delta);
  }
  const shifts = new Map<string, number>();
  if (deltas.size === 0) return shifts;
  for (const candidate of blocks) {
    let shift = 0;
    for (const [sourceId, delta] of deltas) {
      const source = byId.get(sourceId);
      if (source && isFlowFollower(source, candidate, pageHeight, blocks)) shift += delta;
    }
    if (Math.abs(shift) > 0.01) shifts.set(candidate.id, shift);
  }
  return shifts;
}

/**
 * Convierte un clic (puntos PDF, desde arriba) en la línea y el desplazamiento
 * dentro de esa línea. Devuelve null si el bloque no tiene líneas utilizables.
 */
export function caretLocationFromPoint(
  block: ExtractedTextBlock,
  edit: FlowTextStyle,
  vx: number,
  vy: number,
): { lineIndex: number; offset: number } | null {
  if (block.lines.length === 0) return null;
  const ctx = getMeasureContext();
  if (!ctx) return null;
  let lineIndex = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < block.lines.length; index += 1) {
    const line = block.lines[index]!;
    const center = line.baselineY - line.fontSize * 0.3;
    const distance = Math.abs(vy - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      lineIndex = index;
    }
  }
  const targetLine = block.lines[lineIndex]!;
  ctx.font = canvasFont(block, edit);
  const relativeX = Math.max(0, vx - targetLine.x);
  let offset = 0;
  let bestX = Infinity;
  for (let k = 0; k <= targetLine.text.length; k += 1) {
    const w = ctx.measureText(targetLine.text.slice(0, k)).width;
    const distance = Math.abs(w - relativeX);
    if (distance < bestX) {
      bestX = distance;
      offset = k;
    }
  }
  return { lineIndex, offset };
}

/**
 * Índice de carácter más cercano a un punto (en puntos PDF, desde arriba) dentro
 * de un bloque sin editar. Devuelve null si no se puede calcular con fiabilidad.
 */
export function caretIndexFromPoint(
  block: ExtractedTextBlock,
  edit: FlowTextStyle,
  vx: number,
  vy: number,
): number | null {
  if (block.isNew || block.lines.length === 0) return null;
  if (block.lines.map((line) => line.text).join('\n') !== block.text) return null;
  const location = caretLocationFromPoint(block, edit, vx, vy);
  if (!location) return null;
  let base = 0;
  for (let index = 0; index < location.lineIndex; index += 1) base += block.lines[index]!.text.length + 1;
  return Math.min(block.text.length, base + location.offset);
}

/* ------------------------------------------------------------------ */
/* Cursor en textos ya modificados                                     */
/* ------------------------------------------------------------------ */

interface FlowWrappedLine {
  /** Inicio (incluido) y fin (excluido) de la línea en el texto completo. */
  start: number;
  end: number;
  /** Ancho medido de la línea (sin contar espacios sobrantes). */
  width: number;
}

/**
 * Parte `text` en líneas visuales como lo haría el textarea del editor:
 * respeta los saltos de línea explícitos y ajusta las palabras al ancho.
 */
function wrapFlowLines(ctx: CanvasRenderingContext2D, text: string, width: number): FlowWrappedLine[] {
  const lines: FlowWrappedLine[] = [];
  let cursor = 0;
  const length = text.length;
  do {
    const newline = text.indexOf('\n', cursor);
    const paragraphEnd = newline === -1 ? length : newline;
    const paragraph = text.slice(cursor, paragraphEnd);
    if (paragraph.length === 0) {
      lines.push({ start: cursor, end: cursor, width: 0 });
    } else {
      const words: { start: number; end: number; text: string }[] = [];
      const wordPattern = /\S+/g;
      let match: RegExpExecArray | null;
      while ((match = wordPattern.exec(paragraph)) !== null) {
        words.push({ start: cursor + match.index, end: cursor + match.index + match[0].length, text: match[0] });
      }
      let firstWord = words[0]!;
      let lineStart = firstWord.start;
      let lineEnd = firstWord.end;
      let lineText = firstWord.text;
      for (let index = 1; index < words.length; index += 1) {
        const word = words[index]!;
        const candidate = `${lineText} ${word.text}`;
        if (ctx.measureText(candidate).width <= width) {
          lineText = candidate;
          lineEnd = word.end;
          continue;
        }
        lines.push({ start: lineStart, end: lineEnd, width: ctx.measureText(lineText).width });
        // Palabra más larga que el ancho: se parte por caracteres, como en el PDF.
        if (ctx.measureText(word.text).width <= width) {
          lineStart = word.start;
          lineEnd = word.end;
          lineText = word.text;
          continue;
        }
        let chunk = '';
        let chunkStart = word.start;
        for (let pos = 0; pos < word.text.length; pos += 1) {
          const char = word.text[pos]!;
          const next = chunk + char;
          if (chunk && ctx.measureText(next).width > width) {
            lines.push({ start: chunkStart, end: chunkStart + chunk.length, width: ctx.measureText(chunk).width });
            chunk = char;
            chunkStart = word.start + pos;
          } else {
            chunk = next;
          }
        }
        lineStart = chunkStart;
        lineEnd = chunkStart + chunk.length;
        lineText = chunk;
      }
      lines.push({ start: lineStart, end: lineEnd, width: ctx.measureText(lineText).width });
    }
    cursor = newline === -1 ? length + 1 : paragraphEnd + 1;
  } while (cursor <= length);
  return lines.length > 0 ? lines : [{ start: 0, end: 0, width: 0 }];
}

/**
 * Índice de carácter más cercano a un clic dentro de un bloque cuyo texto ya
 * está editado (vista previa con el texto reajustado por el editor). Se usa
 * para que al volver a hacer clic sobre un texto modificado el cursor caiga
 * donde se pulsa y no al final del bloque.
 */
export function caretIndexFromFlowPoint(
  block: ExtractedTextBlock,
  edit: FlowTextStyle,
  vx: number,
  vy: number,
): number | null {
  const ctx = getMeasureContext();
  if (!ctx) return null;
  const text = edit.text;
  if (text.length === 0) return null;
  const width = Math.max(4, block.width + 1.5);
  ctx.font = canvasFont(block, edit);
  const lines = wrapFlowLines(ctx, text, width);
  const lineHeight = Math.max(1, edit.lineHeightFactor * edit.fontSize);
  // Borde superior de la caja de texto: la primera línea base queda en
  // firstBaselineY, igual que en el textarea y en el PDF.
  const textTop = block.firstBaselineY - baselineRatio(block.family, edit.lineHeightFactor) * edit.fontSize;
  const rawLine = Math.floor((vy - textTop) / lineHeight);
  const lineIndex = Math.max(0, Math.min(lines.length - 1, rawLine));
  const line = lines[lineIndex]!;
  const lineText = text.slice(line.start, line.end);
  // Línea en blanco (separador entre párrafos o línea vacía): el cursor se
  // coloca en esa misma línea, igual que al moverse con las flechas, para poder
  // escribir ahí un texto o párrafo nuevo.
  if (lineText.length === 0) return Math.max(0, Math.min(text.length, line.start));
  const align = edit.align ?? block.align;
  let lineLeft = block.x;
  if (align === 'center') lineLeft = block.x + (width - line.width) / 2;
  else if (align === 'right') lineLeft = block.x + width - line.width;
  const relativeX = vx - lineLeft;
  let offset = 0;
  let bestDistance = Infinity;
  for (let k = 0; k <= lineText.length; k += 1) {
    // Los espacios al final de una línea no se dibujan: se miden sin recortar
    // para que el cursor pueda quedar al final de la palabra.
    const measured = lineText.slice(0, k);
    const w = ctx.measureText(measured).width;
    const distance = Math.abs(w - relativeX);
    if (distance < bestDistance) {
      bestDistance = distance;
      offset = k;
    }
  }
  return Math.max(0, Math.min(text.length, line.start + offset));
}

/* ------------------------------------------------------------------ */
/* Regiones de flujo: párrafos consecutivos con el mismo estilo que se */
/* editan como un solo texto continuo, como en Word.                   */
/* ------------------------------------------------------------------ */

export interface RegionMemberRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowRegion {
  id: string;
  pageIndex: number;
  blockIds: string[];
  memberRects: RegionMemberRect[];
  /** Índice de inicio en el texto de la región de cada línea original, por bloque. */
  lineStarts: Record<string, number[]>;
  /** Bloque sintético que representa la región completa. */
  block: ExtractedTextBlock;
  /** Alto original que ocupaban los bloques (desde region.y hasta el último). */
  originalBottom: number;
}

export interface FlowRegionsResult {
  regions: FlowRegion[];
  byBlockId: Map<string, FlowRegion>;
  byId: Map<string, FlowRegion>;
}

function inEdgeZone(block: ExtractedTextBlock): boolean {
  const center = block.y + block.height / 2;
  return center <= block.pageHeight * 0.1 || center >= block.pageHeight * 0.9;
}

/**
 * ¿El bloque está visualmente centrado en la página? Algunos PDFs escriben cada
 * línea centrada en una posición x distinta, pero el extractor las marca como
 * «left» porque cada una es un bloque suelto; si su centro coincide con el de la
 * página y no ocupan casi todo el ancho, se tratan como centradas para poder
 * unirlas en una misma región.
 */
function looksCentered(block: ExtractedTextBlock): boolean {
  if (block.align === 'center') return true;
  if (block.align !== 'left') return false;
  const center = block.x + block.width / 2;
  const tolerance = Math.max(3, block.fontSize * 0.8);
  return Math.abs(center - block.pageWidth / 2) <= tolerance && block.width < block.pageWidth * 0.8;
}

function lastBaselineOf(block: ExtractedTextBlock): number {
  const lastLine = block.lines[block.lines.length - 1];
  return lastLine ? lastLine.baselineY : block.firstBaselineY;
}

function compatibleForRegion(previous: ExtractedTextBlock, next: ExtractedTextBlock): boolean {
  if (inEdgeZone(previous) || inEdgeZone(next)) return false;
  const previousCentered = looksCentered(previous);
  const nextCentered = looksCentered(next);
  if (previousCentered !== nextCentered) return false;
  if (!previousCentered && previous.align !== next.align) return false;
  if (previous.bold !== next.bold || previous.italic !== next.italic) return false;
  if (Math.abs(previous.fontSize - next.fontSize) > 0.5) return false;
  if (Math.abs(previous.lineHeightFactor - next.lineHeightFactor) > 0.08) return false;
  if (previous.family !== next.family) return false;
  if (previous.color.toUpperCase() !== next.color.toUpperCase()) return false;
  if (previous.coverColor.toUpperCase() !== next.coverColor.toUpperCase()) return false;
  const previousFont = previous.sourceFont?.baseFont ?? null;
  const nextFont = next.sourceFont?.baseFont ?? null;
  if (previousFont && nextFont && previousFont !== nextFont) return false;
  const tolerance = Math.max(6, previous.fontSize * 0.6);
  if (previousCentered) {
    const previousCenter = previous.x + previous.width / 2;
    const nextCenter = next.x + next.width / 2;
    if (Math.abs(previousCenter - nextCenter) > tolerance) return false;
  } else if (previous.align === 'right') {
    if (Math.abs(previous.x + previous.width - (next.x + next.width)) > tolerance) return false;
  } else if (Math.abs(previous.x - next.x) > tolerance) {
    return false;
  }
  // Tiene que estar debajo (no en la misma línea) y no demasiado lejos (máx. 2 líneas en blanco).
  const step = Math.max(1, previous.lineHeightFactor * previous.fontSize);
  const deltaBaseline = next.firstBaselineY - lastBaselineOf(previous);
  return deltaBaseline >= step * 0.75 && deltaBaseline <= step * 3.5;
}

/**
 * Agrupa los bloques de una página en regiones de texto continuo. Cada región
 * une párrafos consecutivos de la misma columna y estilo, con líneas en blanco
 * equivalentes a la separación original. Los bloques sueltos no forman región.
 */
export function buildFlowRegions(blocks: ExtractedTextBlock[]): FlowRegionsResult {
  const result: FlowRegionsResult = { regions: [], byBlockId: new Map(), byId: new Map() };
  if (blocks.length < 2) return result;
  const sorted = [...blocks].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: ExtractedTextBlock[][] = [];
  for (const block of sorted) {
    let placed = false;
    for (const group of groups) {
      const last = group[group.length - 1]!;
      if (compatibleForRegion(last, block)) {
        group.push(block);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([block]);
  }
  for (const group of groups) {
    if (group.length < 2) continue;
    const first = group[0]!;
    const id = `flow_${first.pageIndex}_${first.id}`;
    const minX = Math.min(...group.map((block) => block.x));
    const maxRight = Math.max(...group.map((block) => block.x + block.width));
    const originalBottom = Math.max(...group.map((block) => block.y + block.height));
    const centered = looksCentered(first);
    let text = '';
    const lineStarts: Record<string, number[]> = {};
    let gapStepProduct = 0;
    let gapSquareSum = 0;
    group.forEach((block, groupIndex) => {
      const starts: number[] = [];
      if (block.lines.length === 0) {
        starts.push(text.length);
      } else {
        block.lines.forEach((line, lineIndex) => {
          if (lineIndex > 0) text += ' ';
          starts.push(text.length);
          text += line.text;
        });
      }
      lineStarts[block.id] = starts;
      if (groupIndex < group.length - 1) {
        const next = group[groupIndex + 1]!;
        const step = Math.max(1, block.lineHeightFactor * block.fontSize);
        const gap = next.firstBaselineY - lastBaselineOf(block);
        // Número de saltos de línea (incluidos los de líneas en blanco) para
        // reproducir la separación original entre párrafos.
        const steps = Math.max(1, Math.round(gap / step));
        gapStepProduct += steps * gap;
        gapSquareSum += steps * steps;
        text += '\n'.repeat(steps);
      }
    });
    // Interlineado que mejor reproduce la separación original con esos saltos:
    // si los párrafos están más separados que una línea normal, la región usa un
    // interlineado ligeramente mayor (y viceversa) en vez de desviarse.
    const fittedLineHeight =
      gapSquareSum > 0
        ? Math.max(0.8, Math.min(3, gapStepProduct / (gapSquareSum * first.fontSize)))
        : first.lineHeightFactor;
    const lineHeightFactor = Math.abs(fittedLineHeight - first.lineHeightFactor) < 0.02 ? first.lineHeightFactor : fittedLineHeight;
    // La primera línea base de la región se mantiene exactamente en la del primer
    // párrafo original; el borde superior se deriva del interlineado ajustado.
    const firstBaselineY = first.firstBaselineY;
    const regionTop = firstBaselineY - baselineRatio(first.family, lineHeightFactor) * first.fontSize;
    const block: ExtractedTextBlock = {
      id,
      pageIndex: first.pageIndex,
      pageNumber: first.pageNumber,
      text,
      x: minX,
      y: regionTop,
      width: Math.max(4, maxRight - minX),
      height: 0,
      firstBaselineY,
      lineHeightFactor,
      fontSize: first.fontSize,
      family: first.family,
      bold: first.bold,
      italic: first.italic,
      align: centered ? 'center' : first.align,
      color: first.color,
      coverColor: first.coverColor,
      lines: [],
      pageWidth: first.pageWidth,
      pageHeight: first.pageHeight,
      sourceFont: first.sourceFont ?? null,
      isRegion: true,
    };
    block.height = estimateTextHeight(block, baseStyle(block));
    const region: FlowRegion = {
      id,
      pageIndex: first.pageIndex,
      blockIds: group.map((item) => item.id),
      memberRects: group.map((item) => ({
        id: item.id,
        x: item.x,
        y: item.y,
        width: item.width + 1.5,
        height: item.height,
      })),
      lineStarts,
      block,
      originalBottom,
    };
    result.regions.push(region);
    result.byId.set(id, region);
    for (const item of group) result.byBlockId.set(item.id, region);
  }
  return result;
}
