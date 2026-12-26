/**
 * Interpreta expresiones de páginas escritas por una persona:
 * "1-3, 5, 8-10" → [0, 1, 2, 4, 7, 8, 9] (índices basados en cero).
 * Conserva el orden de escritura, elimina duplicados y explica los errores en español.
 */
export function parsePageRanges(input: string, pageCount: number): number[] {
  const raw = input.trim();
  if (!raw) throw new Error('Indica al menos una página o un rango, por ejemplo: 1-3, 5.');
  if (pageCount < 1) throw new Error('El documento no tiene páginas.');

  const tokens = raw
    .split(/[,;]+|\s+(?=\d)/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new Error('Indica al menos una página o un rango, por ejemplo: 1-3, 5.');

  const seen = new Set<number>();
  const result: number[] = [];

  for (const token of tokens) {
    const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(token);
    if (!match) {
      throw new Error(`"${token}" no es una página ni un rango válido. Usa, por ejemplo: 1-3, 5.`);
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (start < 1 || end < 1) throw new Error('Las páginas empiezan en 1.');
    if (start > pageCount || end > pageCount) {
      throw new Error(`El documento tiene ${pageCount} ${pageCount === 1 ? 'página' : 'páginas'}; no existe la página ${Math.max(start, end)}.`);
    }
    if (end < start) {
      throw new Error(`El rango "${token}" está al revés. Escribe primero la página menor.`);
    }
    for (let page = start; page <= end; page += 1) {
      const index = page - 1;
      if (!seen.has(index)) {
        seen.add(index);
        result.push(index);
      }
    }
  }
  return result;
}

/** Convierte una lista de índices 0-based en algo legible: "1-3, 5". */
export function formatPageSelection(indices: number[]): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  const parts: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i <= sorted.length; i += 1) {
    const current = sorted[i];
    if (current !== undefined && current === prev + 1) {
      prev = current;
      continue;
    }
    parts.push(start === prev ? String(start + 1) : `${start + 1}-${prev + 1}`);
    if (current !== undefined) {
      start = current;
      prev = current;
    }
  }
  return parts.join(', ');
}

export function allPages(pageCount: number): number[] {
  return Array.from({ length: pageCount }, (_, index) => index);
}

export function chunk<T>(items: T[], size: number): T[][] {
  const safe = Math.max(1, Math.floor(size));
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += safe) {
    groups.push(items.slice(index, index + safe));
  }
  return groups;
}

export function padNumber(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}
