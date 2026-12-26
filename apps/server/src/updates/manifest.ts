/**
 * Contrato del manifiesto de actualizaciones de GDO PDF.
 * El mismo objeto `payload` es el que firma scripts/sign-update.mjs.
 */

export interface UpdateAsset {
  url: string;
  sha256: string;
  size: number;
}

export interface UpdatePayload {
  version: string;
  channel: string;
  releasedAt: string;
  notes: string[];
  assets: Record<string, UpdateAsset>;
}

export interface SignedFeed {
  payload: UpdatePayload;
  signature: string;
  keyId?: string;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const CHANNEL = /^[a-z][a-z0-9-]{1,23}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_NOTES = 30;
const MAX_ASSETS = 24;

/** JSON canónico: claves de objeto ordenadas de forma recursiva, sin espacios. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new ManifestError('El manifiesto contiene un número no finito.');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

export function isSemver(value: string): boolean {
  return SEMVER.test(value);
}

/** Devuelve >0 si a>b, <0 si a<b y 0 si son equivalentes (semver). */
export function compareSemver(a: string, b: string): number {
  const left = SEMVER.exec(a);
  const right = SEMVER.exec(b);
  if (!left || !right) throw new ManifestError('Versión con formato inválido.');
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(left[index]) - Number(right[index]);
    if (diff !== 0) return diff;
  }
  const aPre = left[4];
  const bPre = right[4];
  if (!aPre && !bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  const aParts = aPre.split('.');
  const bParts = bPre.split('.');
  const length = Math.max(aParts.length, bParts.length);
  for (let index = 0; index < length; index += 1) {
    const x = aParts[index];
    const y = bParts[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateAsset(key: string, value: unknown): UpdateAsset {
  if (!isRecord(value)) throw new ManifestError(`El activo "${key}" no es un objeto válido.`);
  const { url, sha256, size } = value;
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048) {
    throw new ManifestError(`El activo "${key}" tiene una URL inválida.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ManifestError(`El activo "${key}" debe usar una URL absoluta.`);
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new ManifestError(`El activo "${key}" debe servirse por HTTPS.`);
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    throw new ManifestError(`El activo "${key}" no incluye un SHA-256 válido.`);
  }
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
    throw new ManifestError(`El activo "${key}" tiene un tamaño inválido.`);
  }
  return { url, sha256, size };
}

export function validatePayload(raw: unknown): UpdatePayload {
  if (!isRecord(raw)) throw new ManifestError('El manifiesto no es un objeto.');
  const { version, channel, releasedAt, notes, assets } = raw;
  if (typeof version !== 'string' || !isSemver(version)) {
    throw new ManifestError('El manifiesto no tiene una versión semver válida.');
  }
  if (typeof channel !== 'string' || !CHANNEL.test(channel)) {
    throw new ManifestError('El manifiesto no tiene un canal válido.');
  }
  if (typeof releasedAt !== 'string' || Number.isNaN(Date.parse(releasedAt))) {
    throw new ManifestError('El manifiesto no tiene una fecha de publicación válida.');
  }
  if (!Array.isArray(notes) || notes.length > MAX_NOTES || notes.some((note) => typeof note !== 'string' || note.length > 500)) {
    throw new ManifestError('Las notas de la versión no son válidas.');
  }
  if (!isRecord(assets)) throw new ManifestError('El manifiesto no incluye el mapa de activos.');
  const entries = Object.entries(assets);
  if (entries.length > MAX_ASSETS) throw new ManifestError('El manifiesto incluye demasiados activos.');
  const cleanAssets: Record<string, UpdateAsset> = {};
  for (const [key, value] of entries) {
    if (!/^[a-z0-9-]{2,24}$/.test(key)) throw new ManifestError(`Nombre de activo inválido: "${key}".`);
    cleanAssets[key] = validateAsset(key, value);
  }
  return { version, channel, releasedAt, notes: notes as string[], assets: cleanAssets };
}

export function parseSignedFeed(raw: unknown): SignedFeed {
  if (!isRecord(raw)) throw new ManifestError('El feed no es un objeto.');
  const { payload, signature, keyId } = raw;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
    throw new ManifestError('El feed no incluye una firma Base64 válida.');
  }
  const clean = validatePayload(payload);
  return {
    payload: clean,
    signature,
    keyId: typeof keyId === 'string' && keyId.length <= 64 ? keyId : undefined,
  };
}
