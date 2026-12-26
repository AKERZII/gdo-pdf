import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type PdfJsModule = typeof import('pdfjs-dist');

let pdfJsPromise: Promise<PdfJsModule> | null = null;

async function getPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import('pdfjs-dist').then((module) => {
      module.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return module;
    });
  }
  return pdfJsPromise;
}

export function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const normalized = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  return normalized as 0 | 90 | 180 | 270;
}

export function friendlyPdfJsError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'PasswordException' || /password/i.test(message)) {
    return 'Este PDF está protegido con contraseña. Quita la protección e inténtalo de nuevo.';
  }
  if (name === 'InvalidPDFException' || /invalid pdf|missing pdf/i.test(message)) {
    return 'El archivo no parece un PDF válido o está dañado.';
  }
  return 'No se pudo leer el PDF. Comprueba que no esté dañado.';
}

export interface PdfJsHandle {
  doc: PDFDocumentProxy;
  destroy: () => Promise<void>;
}

/** Abre una copia de los bytes en PDF.js (el original no se transfiere ni se modifica). */
export async function openPdfJs(bytes: Uint8Array): Promise<PdfJsHandle> {
  const pdfjs = await getPdfJs();
  const copy = bytes.slice();
  const task = pdfjs.getDocument({
    data: copy,
    useSystemFonts: true,
    disableAutoFetch: true,
  });
  try {
    const doc = await task.promise;
    return {
      doc,
      destroy: async () => {
        try {
          await task.destroy();
        } catch {
          // El documento ya estaba destruido.
        }
      },
    };
  } catch (error) {
    try {
      await task.destroy();
    } catch {
      // Ignorar errores de limpieza.
    }
    throw new Error(friendlyPdfJsError(error));
  }
}

export interface RenderPageOptions {
  pageNumber: number;
  canvas: HTMLCanvasElement;
  extraRotation?: number;
  /** Ancho CSS deseado; se usa para calcular la escala con nitidez de pantalla. */
  targetWidthCss?: number;
  /** Escala directa (1 = 72 ppp). Tiene prioridad sobre targetWidthCss. */
  scale?: number;
  dpr?: number;
  background?: string;
  /** Fondo transparente (sin relleno blanco): permite pintar capas debajo del contenido. */
  transparent?: boolean;
  signal?: AbortSignal;
}

export interface RenderPageResult {
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  scale: number;
  totalRotation: number;
  baseWidthPt: number;
  baseHeightPt: number;
}

export async function renderPageToCanvas(
  doc: PDFDocumentProxy,
  options: RenderPageOptions,
): Promise<RenderPageResult> {
  const { canvas, pageNumber } = options;
  if (options.signal?.aborted) throw new DOMException('Render cancelado', 'AbortError');
  const page = await doc.getPage(pageNumber);
  if (options.signal?.aborted) throw new DOMException('Render cancelado', 'AbortError');
  const pageRotation = page.rotate || 0;
  const totalRotation = normalizeRotation(pageRotation + (options.extraRotation ?? 0));
  const baseViewport = page.getViewport({ scale: 1, rotation: totalRotation });
  const dpr = options.dpr ?? Math.min(window.devicePixelRatio || 1, 2);

  let scale: number;
  let cssWidth: number;
  let cssHeight: number;
  if (options.scale !== undefined) {
    scale = options.scale;
    const viewport = page.getViewport({ scale, rotation: totalRotation });
    cssWidth = viewport.width / dpr;
    cssHeight = viewport.height / dpr;
  } else {
    const targetWidthCss = options.targetWidthCss && options.targetWidthCss > 0 ? options.targetWidthCss : 420;
    scale = (targetWidthCss * dpr) / baseViewport.width;
    cssWidth = targetWidthCss;
    cssHeight = (baseViewport.height / baseViewport.width) * targetWidthCss;
  }

  const viewport = page.getViewport({ scale, rotation: totalRotation });
  const pixelWidth = Math.max(1, Math.round(viewport.width));
  const pixelHeight = Math.max(1, Math.round(viewport.height));
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;

  const transparent = options.transparent === true;
  const context = canvas.getContext('2d', { alpha: transparent });
  if (!context) throw new Error('El navegador no pudo preparar el lienzo de vista previa.');
  if (transparent) {
    context.clearRect(0, 0, pixelWidth, pixelHeight);
  } else {
    context.save();
    context.fillStyle = options.background ?? '#ffffff';
    context.fillRect(0, 0, pixelWidth, pixelHeight);
    context.restore();
  }

  const task = page.render({
    canvas,
    canvasContext: context,
    viewport,
    background: transparent ? 'rgba(0, 0, 0, 0)' : (options.background ?? '#ffffff'),
  });
  const onAbort = () => {
    try {
      task.cancel();
    } catch {
      // La tarea ya había terminado.
    }
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await task.promise;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }

  return {
    cssWidth,
    cssHeight,
    pixelWidth,
    pixelHeight,
    scale,
    totalRotation,
    baseWidthPt: baseViewport.width,
    baseHeightPt: baseViewport.height,
  };
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('El navegador no pudo exportar la imagen de la página.'));
      },
      type,
      quality,
    );
  });
}
