/**
 * Elimina del content stream de una página las operaciones que dibujan texto
 * dentro de unas regiones dadas (coordenadas de usuario PDF, sin rotar).
 *
 * Es una pasada deliberadamente conservadora: si encuentra construcciones que
 * no sabe interpretar (imágenes inline, contenido corrupto) devuelve null y el
 * llamante conserva el texto original tapado con un rectángulo. Para PDF
 * habituales (texto en el content stream de la página) el texto original
 * desaparece de verdad: no queda debajo del parche ni lo encuentra el buscador.
 */

export interface UserRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function translation(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

interface Token {
  kind: 'num' | 'name' | 'str' | 'hex' | 'array' | 'dict' | 'op';
  value: unknown;
  start: number;
  end: number;
}

interface Operation {
  op: string;
  operands: Token[];
  start: number;
  end: number;
  opStart: number;
}

function isWhite(byte: number): boolean {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  for (let index = start; index < end; index += 1) text += String.fromCharCode(bytes[index]!);
  return text;
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0x7f;
  return bytes;
}

function isDelimiter(byte: number): boolean {
  return (
    byte === 40 || // (
    byte === 41 || // )
    byte === 60 || // <
    byte === 62 || // >
    byte === 91 || // [
    byte === 93 || // ]
    byte === 123 || // {
    byte === 125 || // }
    byte === 47 || // /
    byte === 37 // %
  );
}

class StreamScanner {
  private index = 0;
  constructor(private readonly bytes: Uint8Array) {}

  private skipSpace(): void {
    const bytes = this.bytes;
    while (this.index < bytes.length) {
      const byte = bytes[this.index]!;
      if (isWhite(byte)) {
        this.index += 1;
      } else if (byte === 37) {
        while (this.index < bytes.length && bytes[this.index] !== 10 && bytes[this.index] !== 13) this.index += 1;
      } else {
        break;
      }
    }
  }

  private readLiteralString(): Token {
    const bytes = this.bytes;
    const start = this.index;
    let depth = 1;
    this.index += 1;
    while (this.index < bytes.length) {
      const byte = bytes[this.index]!;
      if (byte === 92) {
        this.index += 2;
        continue;
      }
      if (byte === 40) depth += 1;
      else if (byte === 41) {
        depth -= 1;
        if (depth === 0) {
          this.index += 1;
          return { kind: 'str', value: '', start, end: this.index };
        }
      }
      this.index += 1;
    }
    throw new Error('Cadena sin cerrar');
  }

  private readHexString(): Token {
    const bytes = this.bytes;
    const start = this.index;
    this.index += 1;
    while (this.index < bytes.length && bytes[this.index] !== 62) this.index += 1;
    if (this.index >= bytes.length) throw new Error('Cadena hexadecimal sin cerrar');
    this.index += 1;
    return { kind: 'hex', value: '', start, end: this.index };
  }

  private readName(): Token {
    const bytes = this.bytes;
    const start = this.index;
    this.index += 1;
    let value = '';
    while (this.index < bytes.length) {
      const byte = bytes[this.index]!;
      if (isWhite(byte) || isDelimiter(byte)) break;
      value += String.fromCharCode(byte);
      this.index += 1;
    }
    return { kind: 'name', value, start, end: this.index };
  }

  private readArray(): Token {
    const bytes = this.bytes;
    const start = this.index;
    this.index += 1;
    const items: unknown[] = [];
    for (;;) {
      this.skipSpace();
      if (this.index >= bytes.length) throw new Error('Array sin cerrar');
      if (bytes[this.index] === 93) {
        this.index += 1;
        return { kind: 'array', value: items, start, end: this.index };
      }
      const token = this.readValue();
      if (!token) throw new Error('Array incompleto');
      if (token.kind === 'num') items.push(token.value);
      else if (token.kind === 'name') items.push(token.value);
      else if (token.kind === 'str' || token.kind === 'hex') items.push('');
      else if (token.kind === 'array') items.push(token.value);
      else items.push(null);
    }
  }

  private readDictionary(): Token {
    const bytes = this.bytes;
    const start = this.index;
    this.index += 2;
    for (;;) {
      this.skipSpace();
      if (this.index >= bytes.length) throw new Error('Diccionario sin cerrar');
      if (bytes[this.index] === 62 && bytes[this.index + 1] === 62) {
        this.index += 2;
        return { kind: 'dict', value: null, start, end: this.index };
      }
      const token = this.readValue();
      if (!token) throw new Error('Diccionario incompleto');
    }
  }

  private readNumber(): Token {
    const bytes = this.bytes;
    const start = this.index;
    while (this.index < bytes.length) {
      const byte = bytes[this.index]!;
      if (isWhite(byte) || isDelimiter(byte)) break;
      // Un número seguido de operador sin espacio no es válido en PDF; nos detenemos.
      const isNumericChar = (byte >= 48 && byte <= 57) || byte === 43 || byte === 45 || byte === 46 || byte === 69 || byte === 101;
      if (!isNumericChar) break;
      this.index += 1;
    }
    const text = latin1(bytes, start, this.index);
    const value = Number.parseFloat(text);
    if (!Number.isFinite(value)) throw new Error(`Número inválido: ${text}`);
    return { kind: 'num', value, start, end: this.index };
  }

  readValue(): Token | null {
    this.skipSpace();
    const bytes = this.bytes;
    if (this.index >= bytes.length) return null;
    const byte = bytes[this.index]!;
    if (byte === 40) return this.readLiteralString();
    if (byte === 60) {
      if (bytes[this.index + 1] === 60) return this.readDictionary();
      return this.readHexString();
    }
    if (byte === 47) return this.readName();
    if (byte === 91) return this.readArray();
    if ((byte >= 48 && byte <= 57) || byte === 43 || byte === 45 || byte === 46) return this.readNumber();
    const start = this.index;
    while (this.index < bytes.length) {
      const current = bytes[this.index]!;
      if (isWhite(current) || isDelimiter(current)) break;
      this.index += 1;
    }
    if (this.index === start) throw new Error(`Byte inesperado: ${byte}`);
    return {
      kind: 'op',
      value: latin1(bytes, start, this.index),
      start,
      end: this.index,
    };
  }
}

function tokenizeOperations(bytes: Uint8Array): Operation[] | null {
  try {
    const scanner = new StreamScanner(bytes);
    const operations: Operation[] = [];
    let operands: Token[] = [];
    let operandStart: number | null = null;
    for (;;) {
      const token = scanner.readValue();
      if (!token) break;
      if (token.kind === 'op') {
        const op = String(token.value);
        // Las imágenes inline contienen bytes binarios que no vamos a interpretar.
        if (op === 'BI' || op === 'EI') return null;
        operations.push({
          op,
          operands,
          start: operandStart ?? token.start,
          end: token.end,
          opStart: token.start,
        });
        operands = [];
        operandStart = null;
      } else {
        if (operandStart === null) operandStart = token.start;
        operands.push(token);
      }
    }
    return operations;
  } catch {
    return null;
  }
}

function numberOf(token: Token | undefined): number | null {
  if (!token) return null;
  if (token.kind === 'num') return typeof token.value === 'number' ? token.value : null;
  return null;
}

function matrixOf(operands: Token[], offset = 0): Matrix | null {
  const values = [0, 1, 2, 3, 4, 5].map((index) => numberOf(operands[offset + index]));
  if (values.some((value) => value === null)) return null;
  return values as Matrix;
}

interface Removal {
  start: number;
  end: number;
  replacement: string;
}

export interface RegionFontUsage {
  [fontResource: string]: number;
}

export interface TextRemovalResult {
  bytes: Uint8Array;
  removed: number;
  /** Recursos de fuente (operando de Tf) usados por cada región, ponderados por bytes de texto. */
  fontsByRegion: RegionFontUsage[];
  /** Número de mostraciones de texto eliminadas dentro de cada región. */
  removedByRegion: number[];
}

/**
 * Filtra las operaciones de texto que empiezan dentro de alguna región.
 * Devuelve el content stream reconstruido, cuántas mostraciones de texto se
 * quitaron y qué fuentes se usaron en cada región, o null si no se pudo
 * interpretar el stream.
 */
export function removeTextInRegions(
  content: Uint8Array,
  regions: UserRect[],
): TextRemovalResult | null {
  if (regions.length === 0) return { bytes: content, removed: 0, fontsByRegion: [], removedByRegion: [] };
  const operations = tokenizeOperations(content);
  if (!operations) return null;

  const regionIndexAt = (x: number, y: number): number => {
    for (let index = 0; index < regions.length; index += 1) {
      const region = regions[index]!;
      if (x >= region.x0 && x <= region.x1 && y >= region.y0 && y <= region.y1) return index;
    }
    return -1;
  };

  let ctm: Matrix = IDENTITY;
  const stack: { ctm: Matrix; font: string | null }[] = [];
  let currentFont: string | null = null;
  let textMatrix: Matrix = IDENTITY;
  let lineMatrix: Matrix = IDENTITY;
  let leading = 0;
  const removals: (Removal & { regionIndex: number })[] = [];
  const fontsByRegion: RegionFontUsage[] = regions.map(() => ({}));
  const removedByRegion: number[] = regions.map(() => 0);

  const currentOrigin = (): { x: number; y: number } => {
    const combined = multiply(ctm, textMatrix);
    return { x: combined[4], y: combined[5] };
  };

  const recordShow = (operation: Operation, replacement: string): void => {
    const origin = currentOrigin();
    const regionIndex = regionIndexAt(origin.x, origin.y);
    if (regionIndex < 0) return;
    removals.push({ start: operation.start, end: operation.end, replacement, regionIndex });
    removedByRegion[regionIndex] = (removedByRegion[regionIndex] ?? 0) + 1;
    if (currentFont) {
      const usage = fontsByRegion[regionIndex]!;
      usage[currentFont] = (usage[currentFont] ?? 0) + (operation.end - operation.start);
    }
  };

  for (const operation of operations) {
    const { op, operands } = operation;
    switch (op) {
      case 'q':
        stack.push({ ctm: [...ctm] as Matrix, font: currentFont });
        break;
      case 'Q':
        if (stack.length > 0) {
          const saved = stack.pop()!;
          ctm = saved.ctm;
          currentFont = saved.font;
        }
        break;
      case 'cm': {
        const matrix = matrixOf(operands);
        if (matrix) ctm = multiply(ctm, matrix);
        break;
      }
      case 'Tf': {
        const name = operands[0];
        if (name && name.kind === 'name') currentFont = String(name.value);
        break;
      }
      case 'BT':
        textMatrix = [...IDENTITY] as Matrix;
        lineMatrix = [...IDENTITY] as Matrix;
        break;
      case 'Tm': {
        const matrix = matrixOf(operands);
        if (matrix) {
          textMatrix = matrix;
          lineMatrix = [...matrix] as Matrix;
        }
        break;
      }
      case 'Td':
      case 'TD': {
        const tx = numberOf(operands[0]);
        const ty = numberOf(operands[1]);
        if (tx !== null && ty !== null) {
          if (op === 'TD') leading = -ty;
          lineMatrix = multiply(lineMatrix, translation(tx, ty));
          textMatrix = lineMatrix;
        }
        break;
      }
      case 'TL': {
        const value = numberOf(operands[0]);
        if (value !== null) leading = value;
        break;
      }
      case 'T*':
        lineMatrix = multiply(lineMatrix, translation(0, -leading));
        textMatrix = lineMatrix;
        break;
      case 'Tj':
        recordShow(operation, '');
        break;
      case 'TJ':
        recordShow(operation, '');
        break;
      case "'": {
        lineMatrix = multiply(lineMatrix, translation(0, -leading));
        textMatrix = lineMatrix;
        recordShow(operation, 'T*');
        break;
      }
      case '"': {
        lineMatrix = multiply(lineMatrix, translation(0, -leading));
        textMatrix = lineMatrix;
        const aw = numberOf(operands[0]) ?? 0;
        const ac = numberOf(operands[1]) ?? 0;
        recordShow(operation, `${aw} Tw ${ac} Tc T*`);
        break;
      }
      default:
        break;
    }
  }

  if (removals.length === 0) return { bytes: content, removed: 0, fontsByRegion, removedByRegion };

  const chunks: Uint8Array[] = [];
  let cursor = 0;
  for (const removal of removals.sort((a, b) => a.start - b.start)) {
    if (removal.start > cursor) chunks.push(content.subarray(cursor, removal.start));
    if (removal.replacement) chunks.push(asciiBytes(removal.replacement));
    // Separador para no pegar el token anterior con el siguiente.
    chunks.push(asciiBytes('\n'));
    cursor = Math.max(cursor, removal.end);
  }
  if (cursor < content.length) chunks.push(content.subarray(cursor));

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, removed: removals.length, fontsByRegion, removedByRegion };
}
