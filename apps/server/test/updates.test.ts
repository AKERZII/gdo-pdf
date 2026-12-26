import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createApp } from '../src/app.js';
import { DEMO_KEY_ID, DEMO_PUBLIC_KEY } from '../src/config.js';
import { canonicalize, compareSemver, parseSignedFeed, type UpdatePayload } from '../src/updates/manifest.js';
import { createUpdateService, UpdateFeedError } from '../src/updates/service.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCAL_FEED = resolve(HERE, '../../../updates/feed.json');
const SHA = 'a'.repeat(64);

function envelope(payload: UpdatePayload, privateKey: KeyObject, keyId = 'test-key') {
  const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), privateKey).toString('base64');
  return { payload, signature, keyId };
}

function basePayload(overrides: Partial<UpdatePayload> = {}): UpdatePayload {
  return {
    version: '1.1.0',
    channel: 'stable',
    releasedAt: '2027-01-15T10:00:00.000Z',
    notes: ['Mejoras de rendimiento', 'Nueva herramienta de firma'],
    assets: {
      web: { url: 'https://cdn.gdo.example/pdf/1.1.0/web.tar.gz', sha256: SHA, size: 1024 },
      windows: { url: 'https://cdn.gdo.example/pdf/1.1.0/GDO-PDF_1.1.0_x64.exe', sha256: SHA, size: 2048 },
      linux: { url: 'https://cdn.gdo.example/pdf/1.1.0/GDO-PDF_1.1.0_amd64.AppImage', sha256: SHA, size: 2049 },
    },
    ...overrides,
  };
}

describe('semver y canonicalización', () => {
  test('ordena versiones correctamente', () => {
    assert.ok(compareSemver('1.1.0', '1.0.0') > 0);
    assert.ok(compareSemver('1.0.0', '1.0.1') < 0);
    assert.equal(compareSemver('2.0.0', '2.0.0'), 0);
    assert.ok(compareSemver('2.0.0', '2.0.0-beta.1') > 0);
    assert.ok(compareSemver('2.0.0-beta.2', '2.0.0-beta.1') > 0);
    assert.throws(() => compareSemver('v1', '1.0.0'));
  });

  test('canonicaliza con claves ordenadas y estable', () => {
    assert.equal(canonicalize({ b: 1, a: { d: true, c: [2, { z: 1, y: 2 }] } }), '{"a":{"c":[2,{"y":2,"z":1}],"d":true},"b":1}');
  });
});

describe('servicio de actualizaciones', () => {
  test('feed local de demo: versión al día y firma verificada', async () => {
    const service = createUpdateService({
      appVersion: '1.0.0',
      channel: 'stable',
      publicKey: DEMO_PUBLIC_KEY,
      keyId: DEMO_KEY_ID,
      localFeedPath: LOCAL_FEED,
    });
    const result = await service.check({ runtime: 'web', platform: 'web' });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'up-to-date');
    assert.equal(result.currentVersion, '1.0.0');
    assert.equal(result.latestVersion, '1.0.0');
    assert.equal(result.verified.algorithm, 'Ed25519');
    assert.equal(result.verified.source, 'local-demo-feed');
    assert.equal(result.verified.keyId, 'gdo-demo-2026');
    assert.equal(result.asset, null);
  });

  test('detecta actualización remota para escritorio y elige el activo de su plataforma', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const feed = envelope(basePayload(), privateKey);

    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(feed));
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const address = server.address();
    assert.ok(address && typeof address === 'object');

    try {
      const service = createUpdateService({
        appVersion: '1.0.0',
        channel: 'stable',
        publicKey: publicDer,
        keyId: 'release-key',
        feedUrl: `http://127.0.0.1:${address.port}/feed.json`,
      });
      const desktop = await service.check({ runtime: 'desktop', platform: 'windows', currentVersion: '1.0.0' });
      assert.equal(desktop.status, 'update-available');
      assert.equal(desktop.latestVersion, '1.1.0');
      assert.equal(desktop.asset?.url, 'https://cdn.gdo.example/pdf/1.1.0/GDO-PDF_1.1.0_x64.exe');
      assert.equal(desktop.verified.source, 'remote-feed');
      assert.deepEqual(desktop.notes, ['Mejoras de rendimiento', 'Nueva herramienta de firma']);

      // La web siempre usa la versión del servidor, no la que declare el cliente.
      const web = await service.check({ runtime: 'web', platform: 'web', currentVersion: '0.1.0' });
      assert.equal(web.currentVersion, '1.0.0');
      assert.equal(web.status, 'update-available');
      assert.equal(web.asset?.url, 'https://cdn.gdo.example/pdf/1.1.0/web.tar.gz');
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  test('rechaza un manifiesto manipulado tras firmarlo', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const signed = envelope(basePayload(), privateKey);
    signed.payload.notes.push('Nota añadida después de firmar');

    const service = createUpdateService({
      appVersion: '1.0.0',
      channel: 'stable',
      publicKey: publicDer,
      keyId: 'release-key',
      localFeedPath: LOCAL_FEED,
      fetchImpl: async () => new Response(JSON.stringify(signed), { status: 200 }),
      feedUrl: 'https://updates.gdo.example/feed.json',
    });
    await assert.rejects(
      () => service.check({ runtime: 'web', platform: 'web' }),
      (error: unknown) => error instanceof UpdateFeedError && error.code === 'signature-invalid',
    );
  });

  test('rechaza URLs de descarga sin HTTPS y firmas de otra clave', async () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    const publicDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const signedByOther = envelope(basePayload(), other.privateKey);

    const badUrl = envelope(basePayload({ assets: { windows: { url: 'http://cdn.gdo.example/app.exe', sha256: SHA, size: 1 } } }), other.privateKey);
    assert.throws(() => parseSignedFeed(badUrl), /HTTPS/);
    assert.equal(parseSignedFeed(envelope(basePayload(), other.privateKey)).payload.version, '1.1.0');

    const service = createUpdateService({
      appVersion: '1.0.0',
      channel: 'stable',
      publicKey: publicDer,
      keyId: 'release-key',
      feedUrl: 'https://updates.gdo.example/feed.json',
      cacheTtlMs: 0,
      fetchImpl: async () => new Response(JSON.stringify(envelope(basePayload(), other.privateKey)), { status: 200 }),
    });
    await assert.rejects(
      () => service.check({ runtime: 'web', platform: 'web' }),
      (error: unknown) => error instanceof UpdateFeedError && error.code === 'signature-invalid',
    );
  });

  test('gestiona fallos de red, HTTP y canal inexistente', async () => {
    const base = {
      appVersion: '1.0.0',
      channel: 'stable',
      publicKey: DEMO_PUBLIC_KEY,
      keyId: DEMO_KEY_ID,
      feedUrl: 'https://updates.gdo.example/feed.json',
    };
    const down = createUpdateService({
      ...base,
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await assert.rejects(() => down.check({ runtime: 'web', platform: 'web' }), (error: unknown) => error instanceof UpdateFeedError && error.code === 'feed-unreachable');

    const unauthorized = createUpdateService({
      ...base,
      fetchImpl: async () => new Response('no', { status: 503 }),
    });
    await assert.rejects(() => unauthorized.check({ runtime: 'web', platform: 'web' }), (error: unknown) => error instanceof UpdateFeedError && error.code === 'feed-http');

    const local = createUpdateService({
      appVersion: '1.0.0',
      channel: 'stable',
      publicKey: DEMO_PUBLIC_KEY,
      keyId: DEMO_KEY_ID,
      localFeedPath: LOCAL_FEED,
    });
    await assert.rejects(() => local.check({ runtime: 'web', platform: 'web', channel: 'beta' }), (error: unknown) => error instanceof UpdateFeedError && error.code === 'channel-unavailable');
  });
});

describe('API HTTP', () => {
  let server: Server;
  let baseUrl: string;

  before(async () => {
    const service = createUpdateService({
      appVersion: '1.0.0',
      channel: 'stable',
      publicKey: DEMO_PUBLIC_KEY,
      keyId: DEMO_KEY_ID,
      localFeedPath: LOCAL_FEED,
    });
    const app = createApp({ version: '1.0.0', updateService: service, serveStatic: false });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolveListen) => server.once('listening', () => resolveListen()));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  test('GET /api/health declara que no hay base de datos', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.name, 'GDO PDF');
    assert.equal(body.version, '1.0.0');
    assert.equal(body.database, false);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-gdo-data-policy'), 'stateless; no-database; no-document-storage');
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.ok(response.headers.get('content-security-policy')?.includes("default-src 'self'"));
    // La app local se sirve por HTTP: el navegador no debe intentar cargar los assets por HTTPS.
    assert.ok(!response.headers.get('content-security-policy')?.includes('upgrade-insecure-requests'));
    assert.equal(response.headers.get('strict-transport-security'), null);
  });

  test('GET /api/updates/check responde con el estado verificado', async () => {
    const response = await fetch(`${baseUrl}/api/updates/check?runtime=web&platform=web`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, any>;
    assert.equal(body.ok, true);
    assert.equal(body.status, 'up-to-date');
    assert.equal(body.verified.algorithm, 'Ed25519');
  });

  test('rechaza parámetros inválidos y rutas desconocidas', async () => {
    const badRuntime = await fetch(`${baseUrl}/api/updates/check?runtime=wasm&platform=web`);
    assert.equal(badRuntime.status, 400);
    const badPlatform = await fetch(`${baseUrl}/api/updates/check?runtime=desktop&platform=web`);
    assert.equal(badPlatform.status, 400);
    const missing = await fetch(`${baseUrl}/api/no-existe`);
    assert.equal(missing.status, 404);
    const body = (await missing.json()) as Record<string, unknown>;
    assert.equal(body.code, 'not-found');
  });

  test('lista las familias tipográficas instaladas para el selector del editor', async () => {
    const response = await fetch(`${baseUrl}/api/system-fonts/list`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      ok: boolean;
      families: { family: string; styles: Record<string, boolean> }[];
    };
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.families));
    const arialFile = join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'arial.ttf');
    if (process.platform === 'win32' && existsSync(arialFile)) {
      const arial = body.families.find((family) => family.family === 'Arial');
      assert.ok(arial, 'Arial debe aparecer en las fuentes instaladas');
      assert.equal(arial.styles.regular, true);
      assert.equal(arial.styles.bold, true);
      assert.equal(arial.styles.italic, true);
      assert.equal(arial.styles.boldItalic, true);
    }
  });

  test('sirve fuentes instaladas de Windows solo si existen en el catálogo', async () => {
    const missingParam = await fetch(`${baseUrl}/api/system-fonts/resolve`);
    assert.equal(missingParam.status, 400);
    const unknown = await fetch(`${baseUrl}/api/system-fonts/resolve?baseFont=NoExisteFuenteXYZ&bold=0&italic=0`);
    assert.equal(unknown.status, 404);
    const arial = await fetch(`${baseUrl}/api/system-fonts/resolve?baseFont=Arial-BoldMT&bold=1&italic=0`);
    const arialFile = join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'arialbd.ttf');
    if (process.platform === 'win32' && existsSync(arialFile)) {
      assert.equal(arial.status, 200);
      assert.equal(arial.headers.get('content-type'), 'font/ttf');
      assert.ok((await arial.arrayBuffer()).byteLength > 1000);
    } else {
      assert.ok(arial.status === 200 || arial.status === 404);
    }
  });
});
