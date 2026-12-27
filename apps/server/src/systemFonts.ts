import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';

/**
 * Catálogo de fuentes instaladas en Windows (las mismas que usa Word) para que
 * el editor pueda incrustar la tipografía real del documento en el PDF
 * exportado. La búsqueda se hace contra el registro de Windows; nunca se usa
 * una ruta enviada por el cliente, solo nombres de familia contrastados con el
 * catálogo.
 */

export interface InstalledFont {
  /** Nombre tal como aparece en el registro, p. ej. "Arial Bold". */
  displayName: string;
  family: string;
  familyKey: string;
  bold: boolean;
  italic: boolean;
  path: string;
  format: 'ttf' | 'otf' | 'ttc';
}

interface FontCatalog {
  byKey: Map<string, InstalledFont>;
  entries: InstalledFont[];
}

function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function cleanDisplayName(raw: string): string {
  return raw
    .replace(/\s*\((TrueType|OpenType|All res|TrueType Collection|OpenType Collection|Variable.*?)\)\s*$/i, '')
    .trim();
}

/** Separa "Arial Bold Italic" → familia "Arial", negrita y cursiva. */
export function parseInstalledName(displayName: string): { family: string; bold: boolean; italic: boolean } {
  let family = displayName.trim();
  let bold = false;
  let italic = false;
  const patterns: { re: RegExp; bold: boolean; italic: boolean }[] = [
    { re: /\s+(bold|negrita)\s+(italic|oblique|cursiva)$/i, bold: true, italic: true },
    { re: /\s+(bold\s*italic|bolditalic|boldoblique|negrita\s*cursiva)$/i, bold: true, italic: true },
    { re: /\s+(italic|oblique|cursiva)$/i, bold: false, italic: true },
    { re: /\s+(bold|negrita)$/i, bold: true, italic: false },
    { re: /\s+(regular|normal)$/i, bold: false, italic: false },
  ];
  for (const pattern of patterns) {
    if (pattern.re.test(family)) {
      bold = pattern.bold;
      italic = pattern.italic;
      family = family.replace(pattern.re, '').trim();
      break;
    }
  }
  return { family: family || displayName.trim(), bold, italic };
}

function stripVendorTokens(token: string): string {
  let value = token;
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of ['psmt', 'mt', 'ps', 'std']) {
      if (value.length > suffix.length + 1 && value.endsWith(suffix)) {
        value = value.slice(0, -suffix.length);
        changed = true;
      }
    }
  }
  return value;
}

/**
 * Extrae la familia y estilos del nombre BaseFont de un PDF:
 * "Arial-BoldItalicMT" → { familyKey: "arial", bold: true, italic: true }
 * "Calibri-Light" → { familyKey: "calibrilight", bold: false, italic: false }
 */
export function parseBaseFont(baseFont: string): { familyKey: string; bold: boolean; italic: boolean } {
  const tokens = baseFont
    .replace(/^[A-Z]{6}\+/, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => stripVendorTokens(token.toLowerCase()));

  let bold = false;
  let italic = false;
  const familyTokens: string[] = [];

  for (let token of tokens) {
    if (!token) continue;
    // Sufijos numéricos que añaden algunas fuentes reincrustadas ("CenturyGothic-2668"):
    // no forman parte del nombre de la familia instalada.
    if (/^\d+$/.test(token)) continue;
    if (/^(bolditalic|boldoblique)$/.test(token)) {
      bold = true;
      italic = true;
      continue;
    }
    if (token === 'bold' || token === 'negrita') {
      bold = true;
      continue;
    }
    if (token === 'italic' || token === 'oblique' || token === 'cursiva') {
      italic = true;
      continue;
    }
    if (token === 'regular') continue;

    // Estilos pegados al nombre: "ArialBold", "GeorgiaItalic", "CalibriBoldItalic".
    for (const suffix of ['bolditalic', 'boldoblique', 'bold', 'italic', 'oblique']) {
      if (token.length > suffix.length && token.endsWith(suffix)) {
        const prefix = token.slice(0, -suffix.length);
        if (suffix.startsWith('bold')) bold = true;
        if (suffix !== 'bold') italic = true;
        token = prefix;
        break;
      }
    }
    familyTokens.push(token);
  }

  return { familyKey: familyTokens.join(''), bold, italic };
}

function queryRegistry(key: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', key],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        if (error || !stdout) resolve([]);
        else resolve(stdout.split(/\r?\n/));
      },
    );
  });
}

function windowsFontsDir(): string {
  return join(process.env.WINDIR ?? process.env.SystemRoot ?? 'C:\\Windows', 'Fonts');
}

function userFontsDir(): string {
  const localAppData = process.env.LOCALAPPDATA ?? '';
  return localAppData ? join(localAppData, 'Microsoft', 'Windows', 'Fonts') : '';
}

function resolveFontPath(fileValue: string): string | null {
  const raw = fileValue.trim().replace(/^"|"$/g, '');
  if (!raw) return null;
  const candidates: string[] = [];
  if (isAbsolute(raw)) {
    candidates.push(raw);
  } else {
    candidates.push(join(windowsFontsDir(), raw));
    const userDir = userFontsDir();
    if (userDir) candidates.push(join(userDir, raw));
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      // Ruta inválida: seguimos.
    }
  }
  return null;
}

function parseRegistryLines(lines: string[], catalog: FontCatalog): void {
  for (const line of lines) {
    const match = line.match(/^\s*(.+?)\s+REG_SZ\s+(.+?)\s*$/);
    if (!match) continue;
    const displayName = cleanDisplayName(match[1]!).split('&')[0]!.trim();
    const fileValue = match[2]!;
    if (!displayName) continue;
    const ext = extname(fileValue).toLowerCase();
    // .ttc (colecciones, p. ej. Cambria & Cambria Math): se sirve la colección y
    // HarfBuzz extrae/subsetea la primera cara; .fon/.pfm no son TrueType.
    if (ext !== '.ttf' && ext !== '.otf' && ext !== '.ttc') continue;
    const fontPath = resolveFontPath(fileValue);
    if (!fontPath) continue;

    const parsed = parseInstalledName(displayName);
    const familyKey = normalizeKey(parsed.family);
    if (!familyKey) continue;
    const entry: InstalledFont = {
      displayName,
      family: parsed.family,
      familyKey,
      bold: parsed.bold,
      italic: parsed.italic,
      path: fontPath,
      format: ext === '.otf' ? 'otf' : ext === '.ttc' ? 'ttc' : 'ttf',
    };
    const key = `${familyKey}|${entry.bold ? 1 : 0}|${entry.italic ? 1 : 0}`;
    if (!catalog.byKey.has(key)) catalog.byKey.set(key, entry);
    catalog.entries.push(entry);
  }
}

let catalogPromise: Promise<FontCatalog> | null = null;

async function buildCatalog(): Promise<FontCatalog> {
  const catalog: FontCatalog = { byKey: new Map(), entries: [] };
  if (process.platform !== 'win32') return catalog;
  const lines = [
    ...(await queryRegistry('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts')),
    ...(await queryRegistry('HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts')),
  ];
  parseRegistryLines(lines, catalog);
  return catalog;
}

export function getFontCatalog(): Promise<FontCatalog> {
  if (!catalogPromise) catalogPromise = buildCatalog();
  return catalogPromise;
}

export function clearFontCatalogCache(): void {
  catalogPromise = null;
}

const WEIGHT_SUFFIXES = /(extrabold|ultrabold|semibold|demibold|semilight|light|black|heavy|medium|narrow|condensed)$/;

export interface InstalledFontFamily {
  family: string;
  styles: { regular: boolean; bold: boolean; italic: boolean; boldItalic: boolean };
}

const EXCLUDED_FAMILY = /wingdings|webdings|symbol|marlett|mtextra|segmdl2|segoeuiemoji|seguiemj|seguisym|holomdl2|fluenticons|mdl2|icons|emoji|math/;

/** Familias tipográficas instaladas (las que aparecen en Word), con sus estilos disponibles. */
export async function listInstalledFontFamilies(): Promise<InstalledFontFamily[]> {
  const catalog = await getFontCatalog();
  const groups = new Map<string, InstalledFontFamily>();
  for (const entry of catalog.entries) {
    if (entry.family.startsWith('@') || EXCLUDED_FAMILY.test(entry.familyKey)) continue;
    let group = groups.get(entry.familyKey);
    if (!group) {
      group = {
        family: entry.family.replace(/^@/, ''),
        styles: { regular: false, bold: false, italic: false, boldItalic: false },
      };
      groups.set(entry.familyKey, group);
    }
    const style = entry.bold ? (entry.italic ? 'boldItalic' : 'bold') : entry.italic ? 'italic' : 'regular';
    group.styles[style] = true;
    if (style === 'regular') group.family = entry.family.replace(/^@/, '');
  }
  return [...groups.values()].sort((a, b) => a.family.localeCompare(b.family, 'es', { sensitivity: 'base' }));
}

/**
 * Busca una fuente instalada en Windows para el nombre BaseFont de un PDF (o
 * una familia elegida en el editor) y los estilos deseados. Si el estilo pedido
 * no existe para una variante de peso (p. ej. Calibri Light + negrita), prueba
 * con la familia base. Con `allowStyleFallback`, si la fuente elegida no tiene
 * ese estilo (p. ej. Tahoma sin cursiva) devuelve la variante más cercana.
 */
export async function resolveInstalledFont(
  baseFont: string,
  bold: boolean,
  italic: boolean,
  allowStyleFallback = false,
): Promise<InstalledFont | null> {
  const catalog = await getFontCatalog();
  const parsed = parseBaseFont(baseFont);
  const candidates: string[] = [];
  if (parsed.familyKey) candidates.push(parsed.familyKey);
  // Por si el nombre llegó pegado sin separador ("CenturyGothic2668").
  const withoutDigits = parsed.familyKey.replace(/\d{2,6}$/, '');
  if (withoutDigits && withoutDigits !== parsed.familyKey && !candidates.includes(withoutDigits)) {
    candidates.push(withoutDigits);
  }
  let stripped = parsed.familyKey.replace(WEIGHT_SUFFIXES, '');
  while (stripped && stripped !== parsed.familyKey) {
    if (!candidates.includes(stripped)) candidates.push(stripped);
    const next = stripped.replace(WEIGHT_SUFFIXES, '');
    if (next === stripped) break;
    stripped = next;
  }

  const styles: [boolean, boolean][] = [[bold, italic]];
  if (allowStyleFallback) {
    for (const option of [[bold, false], [false, italic], [false, false], [true, false], [true, true], [false, true]] as [boolean, boolean][]) {
      if (!styles.some(([b, i]) => b === option[0] && i === option[1])) styles.push(option);
    }
  }

  for (const [wantedBold, wantedItalic] of styles) {
    for (const key of candidates) {
      const entry = catalog.byKey.get(`${key}|${wantedBold ? 1 : 0}|${wantedItalic ? 1 : 0}`);
      if (entry) return entry;
    }
  }
  return null;
}

export async function readInstalledFontBytes(entry: InstalledFont): Promise<Buffer> {
  return readFile(entry.path);
}
