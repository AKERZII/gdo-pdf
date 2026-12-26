import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { canonicalize, ManifestError, type SignedFeed } from './manifest.js';

/** Prefijo DER SPKI para una clave pública Ed25519 "cruda" de 32 bytes. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignatureError';
  }
}

/** Acepta la clave como SPKI/DER en Base64 o como clave cruda Ed25519 de 32 bytes. */
export function loadPublicKey(encoded: string): KeyObject {
  const trimmed = encoded.trim();
  if (!trimmed) throw new SignatureError('No hay clave pública configurada.');
  let der: Buffer;
  try {
    der = Buffer.from(trimmed, 'base64');
  } catch {
    throw new SignatureError('La clave pública no es Base64 válido.');
  }
  if (der.length === 32) {
    der = Buffer.concat([ED25519_SPKI_PREFIX, der]);
  }
  try {
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error('tipo de clave incorrecto');
    }
    return key;
  } catch {
    throw new SignatureError('La clave pública Ed25519 configurada no es válida.');
  }
}

export function verifySignedFeed(feed: SignedFeed, publicKey: KeyObject): void {
  let signature: Buffer;
  try {
    signature = Buffer.from(feed.signature, 'base64');
  } catch {
    throw new SignatureError('La firma no es Base64 válido.');
  }
  if (signature.length !== 64) {
    throw new SignatureError('La longitud de la firma Ed25519 no es correcta.');
  }
  let canonical: Buffer;
  try {
    canonical = Buffer.from(canonicalize(feed.payload), 'utf8');
  } catch (error) {
    if (error instanceof ManifestError) throw new SignatureError(error.message);
    throw error;
  }
  let valid = false;
  try {
    valid = verify(null, canonical, publicKey, signature);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new SignatureError('La firma del manifiesto no coincide con la clave pública de GDO PDF.');
  }
}
