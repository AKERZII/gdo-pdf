import type { CurrentFile } from '../types';
import { inspectPdfBytes } from './pdf/engine';

export const MAX_FILE_MB = 150;
export const WARN_FILE_MB = 60;

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exponent;
  const fixed = exponent === 0 ? 0 : value >= 100 ? 0 : decimals;
  return `${value.toLocaleString('es-ES', { maximumFractionDigits: fixed, minimumFractionDigits: fixed })} ${units[exponent]}`;
}

export function fileBaseName(name: string): string {
  const clean = name.replace(/\.[^.]+$/, '').trim();
  return clean || 'documento';
}

export function buildOutputName(originalName: string, suffix: string, extension: string): string {
  const rawBase = fileBaseName(originalName);
  const base = rawBase.length > 58 ? rawBase.slice(0, 58).replace(/[\s\-_.]+$/g, '') : rawBase;
  const tail = suffix ? `-${suffix}` : '';
  return `${base || 'documento'}${tail}.${extension.replace(/^\./, '')}`;
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
}

export async function downloadBlob(blob: Blob, filename: string): Promise<void> {
  const safeName = sanitizeFileName(filename);
  // En la app de escritorio se usa el diálogo nativo «Guardar como».
  const desktop = typeof window !== 'undefined' ? window.gdoDesktop : undefined;
  if (desktop?.saveFile) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await desktop.saveFile(safeName, bytes);
      return;
    } catch {
      // Si el diálogo nativo falla, se continúa con la descarga del navegador.
    }
  }

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function downloadBytes(bytes: Uint8Array, filename: string, mime: string): void {
  // Copia a un ArrayBuffer propio: algunos navegadores no aceptan vistas compartidas en Blob.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  downloadBlob(new Blob([copy.buffer], { type: mime }), filename);
}

export function downloadText(text: string, filename: string): void {
  downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), filename);
}

export function newId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export async function readFileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Carga y valida un PDF en memoria. Lanza errores con mensajes en español. */
export async function openPdfFile(file: File): Promise<CurrentFile> {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    throw new Error(`"${file.name}" no es un PDF. Elige un archivo con extensión .pdf.`);
  }
  if (file.size > MAX_FILE_MB * 1024 * 1024) {
    throw new Error(`"${file.name}" pesa ${formatBytes(file.size)} y supera el límite de ${MAX_FILE_MB} MB.`);
  }
  if (file.size === 0) throw new Error(`"${file.name}" está vacío.`);
  const bytes = await readFileBytes(file);
  const info = await inspectPdfBytes(bytes);
  return {
    id: newId('file'),
    name: file.name,
    bytes,
    pageCount: info.pageCount,
    size: bytes.byteLength,
    origin: 'upload',
  };
}

export function isPdfFile(file: File): boolean {
  return /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
}
