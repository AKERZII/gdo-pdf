import type { FontFamily } from '../lib/pdf/engine';
import type { ExtractedTextBlock } from '../lib/pdf/textExtract';
import { cssFontFamily } from '../lib/pdf/textLayout';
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
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const normalized = paragraph.replace(/[ \t]+/g, ' ').trim();
    if (!normalized) {
      lines.push('');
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
  const originalHeight = estimateTextHeight(block, baseStyle(block));
  if (edit.deleted) return -originalHeight;
  return estimateTextHeight(block, edit) - originalHeight;
}

/**
 * ¿`candidate` es un párrafo de la misma columna que debe acompañar al bloque
 * `source` cuando este cambia de alto? Los títulos/encabezados de la franja
 * superior y los pies de la franja inferior se quedan en su sitio.
 */
export function isFlowFollower(source: ExtractedTextBlock, candidate: ExtractedTextBlock, pageHeight: number): boolean {
  if (source.id === candidate.id) return false;
  const candidateCenter = candidate.y + candidate.height / 2;
  if (candidateCenter <= pageHeight * 0.1 || candidateCenter >= pageHeight * 0.9) return false;
  // Tiene que empezar por debajo del bloque editado (con un margen por redondeos).
  if (candidate.y < source.y + source.height - 1.5) return false;
  const overlap = Math.min(source.x + source.width, candidate.x + candidate.width) - Math.max(source.x, candidate.x);
  const reference = Math.max(1, Math.min(source.width, candidate.width));
  return overlap >= reference * 0.5;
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
      if (source && isFlowFollower(source, candidate, pageHeight)) shift += delta;
    }
    if (Math.abs(shift) > 0.01) shifts.set(candidate.id, shift);
  }
  return shifts;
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
  const ctx = getMeasureContext();
  if (!ctx) return null;
  let targetLine = block.lines[0]!;
  let bestDistance = Infinity;
  for (const line of block.lines) {
    const center = line.baselineY - line.fontSize * 0.3;
    const distance = Math.abs(vy - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      targetLine = line;
    }
  }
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
  let base = 0;
  for (const line of block.lines) {
    if (line === targetLine) break;
    base += line.text.length + 1;
  }
  return Math.min(block.text.length, base + offset);
}
