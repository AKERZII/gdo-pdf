import type { PDFFont } from 'pdf-lib';
import { sanitizeTextForFont, type FontFamily } from './engine';

export type TextAlign = 'left' | 'center' | 'right';

/**
 * Métricas aproximadas de las fuentes equivalentes del navegador (Arial ≈ Helvetica,
 * Times New Roman ≈ Times, Courier New ≈ Courier). Sirven para colocar el área de
 * edición exactamente sobre la línea base del texto original.
 */
export const CSS_FONT_METRICS: Record<FontFamily, { contentHeight: number; ascent: number; css: string }> = {
  sans: {
    contentHeight: 1.117,
    ascent: 0.905,
    css: '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif',
  },
  serif: {
    contentHeight: 1.107,
    ascent: 0.891,
    css: '"Times New Roman", Times, "Liberation Serif", serif',
  },
  mono: {
    contentHeight: 1.133,
    ascent: 0.833,
    css: '"Courier New", Courier, "Liberation Mono", monospace',
  },
};

/** Distancia desde la parte superior de la caja de línea hasta la línea base, en em. */
export function baselineRatio(family: FontFamily, lineHeightFactor: number): number {
  const metrics = CSS_FONT_METRICS[family];
  return (lineHeightFactor - metrics.contentHeight) / 2 + metrics.ascent;
}

export function cssFontFamily(family: FontFamily): string {
  return CSS_FONT_METRICS[family].css;
}

export interface TextLayoutInput {
  text: string;
  font: PDFFont;
  fontSize: number;
  family: FontFamily;
  align: TextAlign;
  /** Rectángulo horizontal original del bloque (pt, coordenadas visuales). */
  x: number;
  width: number;
  firstBaselineY: number;
  lineHeightFactor: number;
  /** Sangría opcional de la primera línea (solo alineación izquierda). */
  firstLineIndent?: number;
  /**
   * Texto original de un PDF: tolera un pequeño exceso de ancho (por diferencias
   * métricas de la fuente sustituta) antes de partir una línea, para no cambiar
   * el número de líneas ni desplazar el resto de la página.
   */
  relaxedWrap?: boolean;
}

export interface LaidOutLine {
  text: string;
  x: number;
  baselineY: number;
  width: number;
}

export interface TextLayoutResult {
  lines: LaidOutLine[];
  top: number;
  bottom: number;
  height: number;
}

function breakLongWord(word: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const char of word) {
    const candidate = current + char;
    if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      chunks.push(current);
      current = char;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
}

function wrapParagraphs(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
  firstLineIndent = 0,
  tolerance = 1,
): string[] {
  const fullWidth = Math.max(4, maxWidth);
  let pendingIndent = Math.max(0, firstLineIndent);
  const output: string[] = [];
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');

  for (const paragraph of paragraphs) {
    const normalized = paragraph.replace(/[ \t]+/g, ' ').trim();
    if (!normalized) {
      output.push('');
      pendingIndent = 0;
      continue;
    }
    // Si la línea cabe (con un margen de tolerancia para fuentes sustitutas), se
    // conserva entera: así no aparecen saltos de línea nuevos ni se mueve el flujo.
    const availableFirst = Math.max(4, fullWidth - pendingIndent);
    if (tolerance > 1 && font.widthOfTextAtSize(normalized, size) <= availableFirst * tolerance) {
      output.push(normalized);
      pendingIndent = 0;
      continue;
    }
    const words = normalized.split(' ');
    let current = '';
    for (const word of words) {
      const safeWidth = Math.max(4, fullWidth - pendingIndent);
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= safeWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        output.push(current);
        current = '';
        pendingIndent = 0;
      }
      const nextWidth = Math.max(4, fullWidth - pendingIndent);
      if (font.widthOfTextAtSize(word, size) <= nextWidth) {
        current = word;
      } else {
        const chunks = breakLongWord(word, font, size, nextWidth);
        for (let index = 0; index < chunks.length - 1; index += 1) output.push(chunks[index]!);
        current = chunks[chunks.length - 1] ?? '';
        pendingIndent = 0;
      }
    }
    if (current || words.length === 0) {
      output.push(current);
      pendingIndent = 0;
    }
  }

  return output;
}

/**
 * Calcula las líneas exactas que se dibujarán en el PDF (saltos de línea, ajuste al
 * ancho del bloque y alineación) usando las métricas reales de la fuente pdf-lib.
 * El editor visual usa las mismas medidas para que la vista previa coincida.
 */
export function layoutText(input: TextLayoutInput): TextLayoutResult {
  const size = Math.max(2, input.fontSize);
  const safeText = sanitizeTextForFont(input.text, input.font);
  const indent = input.align === 'left' ? Math.max(0, input.firstLineIndent ?? 0) : 0;
  const tolerance = input.relaxedWrap ? 1.16 : 1;
  const rawLines = wrapParagraphs(safeText, input.font, size, input.width, indent, tolerance);
  // Si el texto original terminaba en salto de línea, no generamos una línea vacía extra al final.
  while (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const linesToUse = rawLines.length > 0 ? rawLines : [''];

  const lines: LaidOutLine[] = linesToUse.map((lineText, index) => {
    const lineWidth = lineText ? input.font.widthOfTextAtSize(lineText, size) : 0;
    let x = input.x;
    if (input.align === 'center') x = input.x + (input.width - lineWidth) / 2;
    else if (input.align === 'right') x = input.x + input.width - lineWidth;
    else if (index === 0 && indent > 0) x = input.x + indent;
    return {
      text: lineText,
      x,
      baselineY: input.firstBaselineY + index * input.lineHeightFactor * size,
      width: lineWidth,
    };
  });

  const ratio = baselineRatio(input.family, input.lineHeightFactor);
  const top = input.firstBaselineY - ratio * size;
  const height = lines.length * input.lineHeightFactor * size;
  return { lines, top, bottom: top + height, height };
}
