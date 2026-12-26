#!/usr/bin/env node
/**
 * GDO PDF — firma de manifiestos de actualización.
 *
 * Uso:
 *   node scripts/sign-update.mjs keygen
 *       Genera updates/signing-key.pem (privada) y updates/signing-key.pub.pem.
 *       Imprime la clave pública en Base64 (SPKI/DER) para GDO_UPDATE_PUBLIC_KEY.
 *
 *   node scripts/sign-update.mjs sign updates/manifest.json --out updates/feed.json
 *       Firma el manifiesto y escribe el sobre { payload, signature, keyId }.
 *       La clave privada se toma de --key, GDO_UPDATE_PRIVATE_KEY o
 *       updates/signing-key.pem.
 *
 * La canonicalización (claves ordenadas de forma recursiva) es la misma que
 * aplica el servidor antes de verificar. Nunca firmes un JSON ya formateado a
 * mano: firma siempre el objeto canónico.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const defaultKeyDir = resolve(root, 'updates');

export function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('No se pueden firmar números no finitos.');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const part = argv[i];
    if (part.startsWith('--')) {
      const key = part.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(part);
    }
  }
  return { positional, flags };
}

function keygen(flags) {
  const dir = resolve(String(flags.dir ?? defaultKeyDir));
  mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const publicDer = publicKey.export({ type: 'spki', format: 'der' });

  const privatePath = resolve(dir, 'signing-key.pem');
  const publicPath = resolve(dir, 'signing-key.pub.pem');
  if (existsSync(privatePath) && !flags.force) {
    throw new Error(`Ya existe ${privatePath}. Usa --force solo si sabes que invalidarás las firmas anteriores.`);
  }
  writeFileSync(privatePath, privatePem, { mode: 0o600 });
  writeFileSync(publicPath, publicPem);

  console.log('Claves Ed25519 generadas:');
  console.log(`  privada : ${privatePath}  (no la publiques ni la subas al repositorio)`);
  console.log(`  pública : ${publicPath}`);
  console.log('');
  console.log('Clave pública para GDO_UPDATE_PUBLIC_KEY (Base64 SPKI/DER):');
  console.log(publicDer.toString('base64'));
}

function loadPrivateKey(flags) {
  if (flags.key) {
    return createPrivateKey(readFileSync(resolve(String(flags.key)), 'utf8'));
  }
  if (process.env.GDO_UPDATE_PRIVATE_KEY) {
    const raw = process.env.GDO_UPDATE_PRIVATE_KEY.replace(/\\n/g, '\n');
    return raw.includes('BEGIN')
      ? createPrivateKey(raw)
      : createPrivateKey({ key: Buffer.from(raw, 'base64'), format: 'der', type: 'pkcs8' });
  }
  const fallback = resolve(defaultKeyDir, 'signing-key.pem');
  if (existsSync(fallback)) {
    return createPrivateKey(readFileSync(fallback, 'utf8'));
  }
  throw new Error('No hay clave privada. Usa --key, GDO_UPDATE_PRIVATE_KEY o ejecuta antes "keygen".');
}

function signManifest(flags, positional) {
  const input = positional[1] ?? flags.in;
  if (!input) {
    throw new Error('Indica el manifiesto de entrada: sign <manifest.json>');
  }
  const manifestPath = resolve(String(input));
  const payload = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (flags.version) payload.version = String(flags.version);
  if (flags.releasedAt) payload.releasedAt = String(flags.releasedAt);
  if (payload !== null && typeof payload === 'object' && 'payload' in payload && 'signature' in payload) {
    throw new Error('La entrada ya es un sobre firmado. Pasa el manifiesto (payload) sin firmar.');
  }
  const privateKey = loadPrivateKey(flags);
  const canonical = Buffer.from(canonicalize(payload), 'utf8');
  const signature = sign(null, canonical, privateKey).toString('base64');
  const envelope = {
    payload,
    signature,
    keyId: String(flags['key-id'] ?? process.env.GDO_UPDATE_KEY_ID ?? 'gdo-demo-2026'),
  };
  const output = resolve(String(flags.out ?? input.replace(/manifest(\.json)?$/i, 'feed.json')));
  writeFileSync(output, `${JSON.stringify(envelope, null, 2)}\n`);

  // Comprobación inmediata con la clave pública derivada de la privada.
  const publicKey = createPublicKey(privateKey);
  const ok = verify(null, canonical, publicKey, Buffer.from(signature, 'base64'));
  if (!ok) throw new Error('La firma generada no se pudo verificar; revisa la clave.');
  console.log(`Feed firmado: ${output}`);
  console.log(`  versión   : ${payload.version ?? '(sin versión)'}`);
  console.log(`  algoritmo : Ed25519`);
  console.log(`  clave     : ${envelope.keyId}`);
  console.log(`  firma     : ${signature.slice(0, 24)}…`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];
  try {
    if (command === 'keygen') {
      keygen(flags);
    } else if (command === 'sign') {
      signManifest(flags, positional);
    } else {
      console.log('GDO PDF · firma de actualizaciones');
      console.log('  node scripts/sign-update.mjs keygen');
      console.log('  node scripts/sign-update.mjs sign <manifest.json> [--out feed.json] [--key ruta.pem]');
      process.exitCode = command ? 1 : 0;
    }
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
