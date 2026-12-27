#!/usr/bin/env node
/**
 * GDO PDF — genera el manifiesto de actualización para una release de escritorio.
 *
 * Uso:
 *   node scripts/build-release-manifest.mjs <instalador> --version 1.0.0 --tag v1.0.0 \
 *        --repo AKERZII/gdo-pdf --out release-feed/manifest.json
 *
 * Calcula SHA-256 y tamaño del instalador, arma el payload con el activo
 * `windows` apuntando a GitHub Releases y lo deja listo para firmar con
 * scripts/sign-update.mjs.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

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

const { positional, flags } = parseArgs(process.argv.slice(2));
const installerArg = positional[0];
if (!installerArg) {
  console.error('Indica la ruta del instalador: node scripts/build-release-manifest.mjs <instalador> --version 1.0.0 --tag v1.0.0');
  process.exit(1);
}

const installer = resolve(installerArg);
const fileName = basename(installer);
const version = String(flags.version ?? readFileSync(resolve('apps/desktop/package.json'), 'utf8').match(/"version"\s*:\s*"([^"]+)"/)?.[1] ?? '');
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Versión inválida. Usa --version X.Y.Z.');
  process.exit(1);
}
const tag = String(flags.tag ?? `v${version}`);
const repo = String(flags.repo ?? process.env.GITHUB_REPOSITORY ?? 'AKERZII/gdo-pdf');
const assetUrl = `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(fileName)}`;
const bytes = readFileSync(installer);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const size = statSync(installer).size;
const releasedAt = flags['released-at'] ? String(flags['released-at']) : new Date().toISOString();
const notes = typeof flags.notes === 'string'
  ? flags.notes.split('|').map((line) => line.trim()).filter(Boolean)
  : [
      `GDO PDF ${version} para escritorio (Windows x64).`,
      'Incluye las 14 herramientas: edición de texto con fuentes originales y cuadros nuevos, imágenes insertadas y el resto de utilidades PDF.',
      'Para actualizar, descarga el instalador y ejecútalo sobre la versión anterior.',
    ];

const manifest = {
  version,
  channel: 'stable',
  releasedAt,
  notes,
  assets: {
    windows: {
      url: assetUrl,
      sha256,
      size,
    },
  },
};

const output = resolve(String(flags.out ?? 'release-feed/manifest.json'));
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`Manifiesto: ${output}`);
console.log(`  versión : ${version} (${tag})`);
console.log(`  activo  : ${assetUrl}`);
console.log(`  sha256  : ${sha256}`);
console.log(`  tamaño  : ${size} bytes`);
