import { readFile } from 'node:fs/promises';
import type { KeyObject } from 'node:crypto';
import {
  compareSemver,
  isSemver,
  ManifestError,
  parseSignedFeed,
  type UpdateAsset,
  type UpdatePayload,
} from './manifest.js';
import { loadPublicKey, SignatureError, verifySignedFeed } from './verify.js';

export const RUNTIMES = ['web', 'desktop'] as const;
export const PLATFORMS = ['web', 'windows', 'macos', 'linux', 'android', 'ios'] as const;
export type Runtime = (typeof RUNTIMES)[number];
export type Platform = (typeof PLATFORMS)[number];

export interface UpdateServiceOptions {
  appVersion: string;
  channel: string;
  publicKey: string;
  keyId: string;
  feedUrl?: string;
  localFeedPath?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface UpdateCheckInput {
  runtime: Runtime;
  platform: Platform;
  currentVersion?: string;
  channel?: string;
}

export interface UpdateCheckResult {
  ok: true;
  status: 'up-to-date' | 'update-available';
  currentVersion: string;
  latestVersion: string;
  channel: string;
  runtime: Runtime;
  platform: Platform;
  checkedAt: string;
  releasedAt: string;
  notes: string[];
  asset: UpdateAsset | null;
  verified: {
    algorithm: 'Ed25519';
    keyId: string;
    source: 'remote-feed' | 'local-demo-feed';
  };
}

export class UpdateFeedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'UpdateFeedError';
    this.code = code;
  }
}

const MAX_FEED_BYTES = 256 * 1024;

export function createUpdateService(options: UpdateServiceOptions) {
  const cacheTtlMs = options.cacheTtlMs ?? 5 * 60 * 1000;
  const timeoutMs = options.timeoutMs ?? 6000;
  const doFetch = options.fetchImpl ?? fetch;

  let publicKey: KeyObject;
  try {
    publicKey = loadPublicKey(options.publicKey);
  } catch (error) {
    throw new UpdateFeedError('public-key', error instanceof Error ? error.message : 'Clave pública inválida.');
  }

  let cache: { expiresAt: number; payload: UpdatePayload } | null = null;

  async function readRawFeed(): Promise<unknown> {
    if (options.feedUrl) {
      let response: Response;
      try {
        response = await doFetch(options.feedUrl, {
          headers: { accept: 'application/json', 'user-agent': `GDO-PDF-Updater/${options.appVersion}` },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'follow',
        });
      } catch {
        throw new UpdateFeedError('feed-unreachable', 'No se pudo contactar con el servidor de actualizaciones.');
      }
      if (!response.ok) {
        throw new UpdateFeedError('feed-http', `El servidor de actualizaciones respondió ${response.status}.`);
      }
      const text = await response.text().catch(() => '');
      if (text.length > MAX_FEED_BYTES) {
        throw new UpdateFeedError('feed-too-large', 'El manifiesto de actualizaciones supera el tamaño permitido.');
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new UpdateFeedError('feed-invalid-json', 'El servidor de actualizaciones no devolvió JSON válido.');
      }
    }

    if (!options.localFeedPath) {
      throw new UpdateFeedError('feed-not-configured', 'No hay un feed de actualizaciones configurado.');
    }
    let text: string;
    try {
      text = await readFile(options.localFeedPath, 'utf8');
    } catch {
      throw new UpdateFeedError('feed-missing', 'No se encontró el feed local de actualizaciones.');
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new UpdateFeedError('feed-invalid-json', 'El feed local de actualizaciones no es JSON válido.');
    }
  }

  async function getVerifiedPayload(): Promise<UpdatePayload> {
    if (cache && cache.expiresAt > Date.now()) return cache.payload;

    const raw = await readRawFeed();
    let feed;
    try {
      feed = parseSignedFeed(raw);
    } catch (error) {
      const message = error instanceof ManifestError ? error.message : 'El manifiesto no tiene el formato esperado.';
      throw new UpdateFeedError('manifest-invalid', message);
    }
    try {
      verifySignedFeed(feed, publicKey);
    } catch (error) {
      const message = error instanceof SignatureError ? error.message : 'No se pudo verificar la firma del manifiesto.';
      throw new UpdateFeedError('signature-invalid', message);
    }
    cache = { expiresAt: Date.now() + cacheTtlMs, payload: feed.payload };
    return feed.payload;
  }

  async function check(input: UpdateCheckInput): Promise<UpdateCheckResult> {
    const runtime = RUNTIMES.includes(input.runtime) ? input.runtime : null;
    if (!runtime) throw new UpdateFeedError('bad-request', 'Runtime no válido.');
    const platform = PLATFORMS.includes(input.platform) ? input.platform : null;
    if (!platform) throw new UpdateFeedError('bad-request', 'Plataforma no válida.');
    if (runtime === 'web' && platform !== 'web') {
      throw new UpdateFeedError('bad-request', 'La versión web solo puede consultar el paquete web.');
    }
    if (runtime === 'desktop' && platform === 'web') {
      throw new UpdateFeedError('bad-request', 'La versión de escritorio debe indicar su plataforma.');
    }
    const channel = input.channel ?? options.channel;
    if (!/^[a-z][a-z0-9-]{1,23}$/.test(channel)) {
      throw new UpdateFeedError('bad-request', 'Canal no válido.');
    }
    if (channel !== options.channel) {
      throw new UpdateFeedError('channel-unavailable', `El canal "${channel}" no está disponible en este servidor.`);
    }

    const payload = await getVerifiedPayload();
    if (payload.channel !== channel) {
      throw new UpdateFeedError('channel-mismatch', 'El manifiesto remoto pertenece a otro canal.');
    }

    // La versión web la manda el servidor. En escritorio, la app instalada puede
    // declarar su versión actual (el resultado solo es informativo para la UI).
    let currentVersion = options.appVersion;
    if (runtime === 'desktop' && input.currentVersion && isSemver(input.currentVersion)) {
      currentVersion = input.currentVersion;
    }
    const hasUpdate = compareSemver(payload.version, currentVersion) > 0;
    const assetKey = runtime === 'desktop' ? platform : 'web';

    return {
      ok: true,
      status: hasUpdate ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion: payload.version,
      channel,
      runtime,
      platform,
      checkedAt: new Date().toISOString(),
      releasedAt: payload.releasedAt,
      notes: payload.notes,
      asset: hasUpdate ? (payload.assets[assetKey] ?? null) : null,
      verified: {
        algorithm: 'Ed25519',
        keyId: options.keyId,
        source: options.feedUrl ? 'remote-feed' : 'local-demo-feed',
      },
    };
  }

  function clearCache(): void {
    cache = null;
  }

  return { check, clearCache };
}

export type UpdateService = ReturnType<typeof createUpdateService>;
