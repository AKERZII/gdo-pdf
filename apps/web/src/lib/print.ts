import type { OutputFile } from '../types';
import { openPdfJs, renderPageToCanvas } from './pdf/render';

/** Resolución de tinta para imprimir PDFs: 160 ppp es nítido en papel y ligero en memoria. */
const PRINT_DPI = 160;
const PRINT_SCALE = PRINT_DPI / 72;

let activeRoot: HTMLElement | null = null;

function clearPrintRoot() {
  if (activeRoot) {
    activeRoot.remove();
    activeRoot = null;
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mime });
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('No se pudo preparar la imagen para imprimir.'));
    reader.readAsDataURL(blob);
  });
}

function appendPage(root: HTMLElement, image: HTMLImageElement) {
  const page = document.createElement('div');
  page.className = 'print-page';
  page.appendChild(image);
  root.appendChild(page);
}

async function appendPdf(root: HTMLElement, bytes: Uint8Array) {
  const handle = await openPdfJs(bytes);
  const canvas = document.createElement('canvas');
  try {
    const total = handle.doc.numPages;
    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
      await renderPageToCanvas(handle.doc, { pageNumber, canvas, scale: PRINT_SCALE, dpr: 1 });
      const image = document.createElement('img');
      image.alt = '';
      image.src = canvas.toDataURL('image/jpeg', 0.92);
      appendPage(root, image);
      // Deja respirar al hilo principal entre páginas grandes.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    await handle.destroy();
  }
}

async function appendFile(root: HTMLElement, file: OutputFile) {
  const mime = file.mime.toLowerCase();
  if (mime.includes('pdf')) {
    await appendPdf(root, file.bytes);
    return;
  }
  if (mime.startsWith('image/')) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = await bytesToDataUrl(file.bytes, file.mime);
    appendPage(root, image);
    return;
  }
  if (mime.startsWith('text/')) {
    const text = new TextDecoder('utf-8').decode(file.bytes).replace(/^\uFEFF/, '');
    const pre = document.createElement('pre');
    pre.className = 'print-text';
    pre.textContent = text;
    root.appendChild(pre);
    return;
  }
  throw new Error(`No se puede imprimir el archivo «${file.name}».`);
}

async function launchPrint(root: HTMLElement) {
  clearPrintRoot();
  activeRoot = root;
  document.body.appendChild(root);
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    if (activeRoot === root) clearPrintRoot();
  };
  window.addEventListener('afterprint', cleanup);
  // En algunos motores el evento afterprint no llega si se cancela el diálogo.
  window.setTimeout(() => {
    if (activeRoot === root) cleanup();
  }, 300_000);
  // Espera a que las imágenes estén decodificadas antes de abrir el diálogo.
  const images = Array.from(root.querySelectorAll('img'));
  await Promise.all(
    images.map((image) =>
      image.decode ? image.decode().catch(() => undefined) : Promise.resolve(undefined),
    ),
  );
  window.print();
}

/** Imprime uno o varios archivos resultantes (PDF, imágenes o texto) tal como se generarían. */
export async function printOutputFiles(files: OutputFile[]): Promise<void> {
  if (files.length === 0) throw new Error('No hay nada que imprimir.');
  const root = document.createElement('div');
  root.className = 'print-root';
  root.setAttribute('aria-hidden', 'true');
  try {
    for (const file of files) {
      await appendFile(root, file);
    }
    if (!root.firstChild) throw new Error('No hay nada que imprimir.');
    await launchPrint(root);
  } catch (error) {
    root.remove();
    throw new Error(error instanceof Error ? error.message : 'No se pudo preparar la impresión.');
  }
}
