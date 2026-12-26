import type { CurrentFile, HealthResponse, UpdateCheckResponse } from '../types';

export class ApiError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

async function parseError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as { error?: string; code?: string };
    return new ApiError(body.error || `El servidor respondió ${response.status}.`, body.code);
  } catch {
    return new ApiError(`El servidor respondió ${response.status}.`);
  }
}

export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  let response: Response;
  try {
    response = await fetch('/api/health', { signal, headers: { accept: 'application/json' } });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('No se pudo contactar con el servidor de GDO PDF.', 'network');
  }
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as HealthResponse;
}

export interface RuntimeInfo {
  runtime: 'web' | 'desktop';
  platform: 'web' | 'windows' | 'macos' | 'linux';
  version?: string;
}

export function detectRuntime(): RuntimeInfo {
  const desktop = typeof window !== 'undefined' ? window.gdoDesktop : undefined;
  if (desktop && desktop.runtime === 'desktop') {
    return { runtime: 'desktop', platform: desktop.platform, version: desktop.version };
  }
  return { runtime: 'web', platform: 'web' };
}

export async function checkUpdates(info: RuntimeInfo, channel = 'stable', signal?: AbortSignal): Promise<UpdateCheckResponse> {
  const params = new URLSearchParams({
    runtime: info.runtime,
    platform: info.platform,
    channel,
  });
  if (info.runtime === 'desktop' && info.version) params.set('current', info.version);
  let response: Response;
  try {
    response = await fetch(`/api/updates/check?${params.toString()}`, {
      signal,
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('No se pudo contactar con el servidor de actualizaciones.', 'network');
  }
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as UpdateCheckResponse;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export type { CurrentFile };
