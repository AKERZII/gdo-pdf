import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, '..');
const APPS_DIR = resolve(SERVER_DIR, '..');
export const REPO_ROOT = resolve(APPS_DIR, '..');

const envFile = resolve(REPO_ROOT, '.env');
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // Un .env ilegible no debe impedir el arranque; se usan las variables del entorno.
  }
}

/**
 * Clave pública Ed25519 de demostración, generada con scripts/sign-update.mjs.
 * Sirve para verificar updates/feed.json en local. En producción hay que
 * sustituirla por la clave pública del proyecto con GDO_UPDATE_PUBLIC_KEY.
 */
export const DEMO_PUBLIC_KEY = 'MCowBQYDK2VwAyEAtyRduihJCYRDT4ZGSku5bgf3mphMv9Y/eYE/vvqMTUk=';
export const DEMO_KEY_ID = 'gdo-demo-2026';

export function readAppVersion(): string {
  try {
    const raw = readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    if (parsed.version && /^\d+\.\d+\.\d+/.test(parsed.version)) return parsed.version;
  } catch {
    // Se usa la versión de respaldo.
  }
  return '1.0.0';
}

export interface AppConfig {
  version: string;
  host: string;
  port: number;
  webDist: string;
  updateChannel: string;
  updateFeedUrl?: string;
  updateLocalFeed: string;
  updatePublicKey: string;
  updateKeyId: string;
  updateCacheTtlMs: number;
}

export function loadConfig(): AppConfig {
  const port = Number.parseInt(process.env.PORT ?? '8787', 10);
  return {
    version: process.env.GDO_APP_VERSION ?? readAppVersion(),
    host: process.env.HOST ?? '0.0.0.0',
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : 8787,
    webDist: process.env.GDO_WEB_DIR ? resolve(process.env.GDO_WEB_DIR) : resolve(APPS_DIR, 'web', 'dist'),
    updateChannel: process.env.GDO_UPDATE_CHANNEL ?? 'stable',
    updateFeedUrl: process.env.GDO_UPDATE_FEED_URL || undefined,
    updateLocalFeed: process.env.GDO_UPDATE_LOCAL_FEED
      ? resolve(process.env.GDO_UPDATE_LOCAL_FEED)
      : resolve(REPO_ROOT, 'updates', 'feed.json'),
    updatePublicKey: process.env.GDO_UPDATE_PUBLIC_KEY || DEMO_PUBLIC_KEY,
    updateKeyId: process.env.GDO_UPDATE_KEY_ID || DEMO_KEY_ID,
    updateCacheTtlMs: 5 * 60 * 1000,
  };
}
