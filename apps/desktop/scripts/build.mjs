import { rmSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const distDir = resolve(appDir, 'dist');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  sourcemap: false,
  minify: false,
  logLevel: 'info',
};

// Proceso principal (ESM). Incluye el backend Express y sus dependencias para
// que el paquete instalado no necesite node_modules ni Node.js instalado.
await build({
  ...shared,
  entryPoints: [resolve(appDir, 'src/main.ts')],
  outfile: resolve(distDir, 'main.mjs'),
  format: 'esm',
  banner: {
    js: "import { createRequire as __gdoCreateRequire } from 'node:module'; const require = __gdoCreateRequire(import.meta.url);",
  },
});

// Preload aislado (CJS, requerido por el sandbox de Electron).
await build({
  ...shared,
  entryPoints: [resolve(appDir, 'src/preload.ts')],
  outfile: resolve(distDir, 'preload.cjs'),
  format: 'cjs',
});

console.log('GDO PDF escritorio compilado en', distDir);
