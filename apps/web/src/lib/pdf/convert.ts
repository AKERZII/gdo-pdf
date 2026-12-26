import { zip } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import type { OutputFile } from '../../types';
import {
  A4_POINTS,
  APP_SIGNATURE,
  getPdfMetadata,
  loadPdfDocument,
  type ProgressFn,
} from './engine';
import { canvasToBlob, openPdfJs, renderPageToCanvas } from './render';
import { padNumber } from './ranges';

/* ------------------------------------------------------------------ */
/* ZIP                                                                 */
/* ------------------------------------------------------------------ */

export function zipOutputFiles(files: OutputFile[]): Promise<Uint8Array> {
  if (files.length === 0) throw new Error('No hay archivos que empaquetar.');
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  const used = new Set<string>();
  for (const file of files) {
    let name = file.name;
    let counter = 2;
    while (used.has(name)) {
      const dot = file.name.lastIndexOf('.');
      name = dot > 0 ? `${file.name.slice(0, dot)}-${counter}${file.name.slice(dot)}` : `${file.name}-${counter}`;
      counter += 1;
    }
    used.add(name);
    // Los formatos ya comprimidos (JPG, PNG) no ganan nada con deflate.
    entries[name] = [file.bytes, { level: 0 }];
  }
  return new Promise((resolve, reject) => {
    zip(entries, { level: 6 }, (error, data) => {
      if (error) reject(new Error('No se pudo crear el archivo ZIP.'));
      else resolve(data);
    });
  });
}

/* ------------------------------------------------------------------ */
/* Comprimir PDF                                                       */
/* ------------------------------------------------------------------ */

export type CompressionMode = 'lossless' | 'recommended' | 'strong';

export interface CompressOptions {
  mode: CompressionMode;
}

const MAX_RASTER_PIXELS = 26_000_000;

/**
 * - lossless: reescribe el PDF con flujos de objetos comprimidos, sin tocar el contenido.
 * - recommended / strong: rasteriza cada página a JPEG y reconstruye el PDF. El texto
 *   deja de ser seleccionable; ideal para documentos escaneados o para adjuntos de correo.
 */
export async function compressPdf(bytes: Uint8Array, options: CompressOptions, onProgress?: ProgressFn): Promise<Uint8Array> {
  if (options.mode === 'lossless') {
    const doc = await loadPdfDocument(bytes);
    const optimized = await doc.save({ useObjectStreams: true, addDefaultPage: true });
    onProgress?.(1, 1);
    return optimized.byteLength < bytes.byteLength ? optimized : bytes.slice();
  }

  const dpi = options.mode === 'recommended' ? 120 : 96;
  const quality = options.mode === 'recommended' ? 0.72 : 0.55;
  const meta = await getPdfMetadata(bytes).catch(() => null);
  const handle = await openPdfJs(bytes);
  try {
    const total = handle.doc.numPages;
    const output = await PDFDocument.create();
    const canvas = document.createElement('canvas');

    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
      const page = await handle.doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const limit = Math.sqrt(MAX_RASTER_PIXELS / Math.max(1, base.width * base.height));
      const scale = Math.min(dpi / 72, limit);
      const rendered = await renderPageToCanvas(handle.doc, {
        pageNumber,
        canvas,
        scale,
        dpr: 1,
        background: '#ffffff',
      });
      const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
      const jpegBytes = new Uint8Array(await blob.arrayBuffer());
      const image = await output.embedJpg(jpegBytes);
      const pageWidth = rendered.baseWidthPt;
      const pageHeight = rendered.baseHeightPt;
      const targetPage = output.addPage([pageWidth, pageHeight]);
      targetPage.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      canvas.width = 1;
      canvas.height = 1;
      onProgress?.(pageNumber, total);
    }

    if (meta?.title) output.setTitle(meta.title);
    if (meta?.author) output.setAuthor(meta.author);
    output.setCreator('GDO PDF');
    output.setProducer(APP_SIGNATURE);
    output.setModificationDate(new Date());
    const compressed = await output.save({ useObjectStreams: true });
    // Nunca devolvemos un archivo más grande que el original.
    return compressed.byteLength < bytes.byteLength ? compressed : bytes.slice();
  } finally {
    await handle.destroy();
  }
}

/* ------------------------------------------------------------------ */
/* PDF → imágenes                                                      */
/* ------------------------------------------------------------------ */

export type ImageFormat = 'png' | 'jpeg';

export interface PdfToImagesOptions {
  format: ImageFormat;
  dpi: number;
  quality: number;
  pageIndices: number[];
}

export async function pdfToImages(bytes: Uint8Array, options: PdfToImagesOptions, onProgress?: ProgressFn): Promise<OutputFile[]> {
  const handle = await openPdfJs(bytes);
  const outputs: OutputFile[] = [];
  try {
    const total = handle.doc.numPages;
    const digits = total >= 100 ? 3 : 2;
    const extension = options.format === 'png' ? 'png' : 'jpg';
    const mime = options.format === 'png' ? 'image/png' : 'image/jpeg';
    const canvas = document.createElement('canvas');
    const targets = [...new Set(options.pageIndices)].filter((index) => index >= 0 && index < total).sort((a, b) => a - b);
    const dpi = Math.min(600, Math.max(72, options.dpi));

    for (let order = 0; order < targets.length; order += 1) {
      const pageIndex = targets[order]!;
      const pageNumber = pageIndex + 1;
      const page = await handle.doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const limit = Math.min(Math.sqrt(MAX_RASTER_PIXELS / Math.max(1, base.width * base.height)), 6500 / Math.max(base.width, base.height));
      const scale = Math.min(dpi / 72, limit);
      await renderPageToCanvas(handle.doc, { pageNumber, canvas, scale, dpr: 1, background: '#ffffff' });
      const blob = await canvasToBlob(canvas, mime, options.format === 'jpeg' ? options.quality : undefined);
      outputs.push({
        name: `pagina-${padNumber(pageNumber, digits)}.${extension}`,
        bytes: new Uint8Array(await blob.arrayBuffer()),
        mime,
      });
      canvas.width = 1;
      canvas.height = 1;
      onProgress?.(order + 1, targets.length);
    }
    return outputs;
  } finally {
    await handle.destroy();
  }
}

/* ------------------------------------------------------------------ */
/* Imágenes → PDF                                                      */
/* ------------------------------------------------------------------ */

export type ImagePdfPageSize = 'fit' | 'a4' | 'letter';
export type ImagePdfOrientation = 'auto' | 'portrait' | 'landscape';

export interface ImagesToPdfOptions {
  pageSize: ImagePdfPageSize;
  orientation: ImagePdfOrientation;
  margin: number;
}

export interface InputImage {
  name: string;
  bytes: Uint8Array;
  type: string;
}

function loadHtmlImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo decodificar la imagen.'));
    };
    image.src = url;
  });
}

async function convertImageToJpeg(file: InputImage): Promise<Uint8Array> {
  const blob = new Blob([file.bytes.slice()], { type: file.type || 'application/octet-stream' });
  let source: ImageBitmap | HTMLImageElement;
  try {
    source = await createImageBitmap(blob);
  } catch {
    try {
      source = await loadHtmlImage(blob);
    } catch {
      throw new Error(`No se pudo leer "${file.name}". Usa JPG, PNG o WebP.`);
    }
  }
  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  if (!width || !height) throw new Error(`"${file.name}" no tiene dimensiones válidas.`);
  const canvas = document.createElement('canvas');
  const limit = Math.sqrt(MAX_RASTER_PIXELS / (width * height));
  const scale = Math.min(1, limit);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('El navegador no pudo preparar la imagen.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  if ('close' in source && typeof source.close === 'function') source.close();
  const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', 0.93);
  canvas.width = 1;
  canvas.height = 1;
  return new Uint8Array(await jpegBlob.arrayBuffer());
}

function detectImageKind(file: InputImage): 'png' | 'jpg' | 'other' {
  const type = file.type.toLowerCase();
  if (type === 'image/png' || /\.png$/i.test(file.name)) return 'png';
  if (type === 'image/jpeg' || type === 'image/jpg' || /\.jpe?g$/i.test(file.name)) return 'jpg';
  return 'other';
}

export async function imagesToPdf(files: InputImage[], options: ImagesToPdfOptions, onProgress?: ProgressFn): Promise<Uint8Array> {
  if (files.length === 0) throw new Error('Añade al menos una imagen.');
  const doc = await PDFDocument.create();

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]!;
    let kind = detectImageKind(file);
    let data = file.bytes;
    let embedded = null;

    try {
      if (kind === 'png') embedded = await doc.embedPng(data);
      else if (kind === 'jpg') embedded = await doc.embedJpg(data);
      else {
        data = await convertImageToJpeg(file);
        kind = 'jpg';
        embedded = await doc.embedJpg(data);
      }
    } catch {
      // Un PNG/JPG con extensión correcta pero contenido raro (o WebP/AVIF):
      // se recodifica a JPEG mediante el decodificador del navegador.
      try {
        data = await convertImageToJpeg(file);
        embedded = await doc.embedJpg(data);
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : `No se pudo procesar "${file.name}".`);
      }
    }

    const imageWidth = embedded.width;
    const imageHeight = embedded.height;
    let pageWidth: number;
    let pageHeight: number;
    let margin = 0;

    if (options.pageSize === 'fit') {
      const factor = 0.75; // 96 ppp → puntos (1 px = 0,75 pt)
      pageWidth = imageWidth * factor;
      pageHeight = imageHeight * factor;
      const maxSide = 1684;
      if (Math.max(pageWidth, pageHeight) > maxSide) {
        const shrink = maxSide / Math.max(pageWidth, pageHeight);
        pageWidth *= shrink;
        pageHeight *= shrink;
      }
    } else {
      const base = options.pageSize === 'a4' ? A4_POINTS : ([612, 792] as [number, number]);
      const landscape =
        options.orientation === 'landscape' || (options.orientation === 'auto' && imageWidth > imageHeight);
      pageWidth = landscape ? base[1] : base[0];
      pageHeight = landscape ? base[0] : base[1];
      margin = Math.min(options.margin, Math.min(pageWidth, pageHeight) / 4);
    }

    const availableWidth = pageWidth - margin * 2;
    const availableHeight = pageHeight - margin * 2;
    const scale = Math.min(availableWidth / imageWidth, availableHeight / imageHeight);
    const drawWidth = imageWidth * scale;
    const drawHeight = imageHeight * scale;
    const page = doc.addPage([pageWidth, pageHeight]);
    page.drawImage(embedded, {
      x: (pageWidth - drawWidth) / 2,
      y: (pageHeight - drawHeight) / 2,
      width: drawWidth,
      height: drawHeight,
    });
    onProgress?.(index + 1, files.length);
  }

  doc.setTitle('Documento creado con GDO PDF');
  doc.setCreator('GDO PDF');
  doc.setProducer(APP_SIGNATURE);
  doc.setModificationDate(new Date());
  return doc.save({ useObjectStreams: true });
}

/* ------------------------------------------------------------------ */
/* PDF → texto                                                         */
/* ------------------------------------------------------------------ */

export async function pdfToText(bytes: Uint8Array, onProgress?: ProgressFn): Promise<string> {
  const handle = await openPdfJs(bytes);
  try {
    const total = handle.doc.numPages;
    const pageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
      const page = await handle.doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let current = '';
      let lastY: number | null = null;

      for (const rawItem of content.items) {
        if (!('str' in rawItem)) continue;
        const item = rawItem;
        const str = item.str;
        if (!str) continue;
        const y = item.transform[5] ?? 0;
        const threshold = Math.max(2, (item.height || 10) * 0.45);
        if (lastY !== null && Math.abs(y - lastY) > threshold) {
          if (current.trim()) lines.push(current.replace(/\s+/g, ' ').trim());
          current = '';
        }
        if (current && !/\s$/.test(current) && !/^\s/.test(str)) current += ' ';
        current += str;
        if (item.hasEOL) {
          if (current.trim()) lines.push(current.replace(/\s+/g, ' ').trim());
          current = '';
          lastY = null;
        } else {
          lastY = y;
        }
      }
      if (current.trim()) lines.push(current.replace(/\s+/g, ' ').trim());
      const pageText = lines.join('\n').trim();
      pageTexts.push(pageText || `[La página ${pageNumber} no contiene texto seleccionable]`);
      onProgress?.(pageNumber, total);
    }
    return `${pageTexts.join('\n\n')}\n`;
  } finally {
    await handle.destroy();
  }
}
