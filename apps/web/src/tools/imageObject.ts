import { canvasToBlob } from '../lib/pdf/render';

export type ImageLayer = 'front' | 'back';
export type ImageRotation = 0 | 90 | 180 | 270;
export type ImageHandle = 'nw' | 'ne' | 'sw' | 'se';

export interface ImageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InsertedImage extends ImageRect {
  id: string;
  pageIndex: number;
  name: string;
  /** Giro horario en grados. El rectángulo guarda la caja visual ya girada. */
  rotation: ImageRotation;
  /** Opacidad entre 0.05 y 1. */
  opacity: number;
  /** «front» se dibuja encima del texto editado; «back», debajo. */
  layer: ImageLayer;
  /** Bytes PNG o JPEG listos para incrustar en el PDF. */
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  naturalWidth: number;
  naturalHeight: number;
  /** URL de objeto para la vista previa (se libera al salir del editor). */
  url: string;
  /** Estado inicial para poder restablecer la imagen. */
  initial: ImageRect & { rotation: ImageRotation; opacity: number; layer: ImageLayer };
}

export interface PreparedImage {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  naturalWidth: number;
  naturalHeight: number;
  url: string;
}

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
/** Lado mínimo de una imagen en puntos PDF. */
export const MIN_IMAGE_PT = 14;
const MAX_RASTER_SIDE = 2400;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function cloneImages(images: InsertedImage[]): InsertedImage[] {
  return images.map((image) => ({ ...image, initial: { ...image.initial } }));
}

/** Ancho / alto visibles de la imagen en puntos (según su caja actual). */
export function imageAspect(image: InsertedImage, pageWidthPt: number, pageHeightPt: number): number {
  return (image.width * pageWidthPt) / Math.max(0.0001, image.height * pageHeightPt);
}

export function imageSizePt(
  image: InsertedImage,
  pageWidthPt: number,
  pageHeightPt: number,
): { width: number; height: number } {
  return { width: image.width * pageWidthPt, height: image.height * pageHeightPt };
}

/**
 * Posición y tamaño iniciales para una imagen recién insertada: 38 % del ancho
 * de la página, centrada y algo por encima del centro, con un pequeño
 * desplazamiento en cascada si ya hay imágenes en esa página.
 */
export function initialImageRect(
  aspect: number,
  pageWidthPt: number,
  pageHeightPt: number,
  indexOnPage: number,
): ImageRect {
  const pageRatio = pageWidthPt / Math.max(1, pageHeightPt);
  let width = 0.38;
  let height = (width * pageRatio) / Math.max(0.01, aspect);
  if (height > 0.55) {
    height = 0.55;
    width = (height * aspect) / pageRatio;
  }
  width = Math.min(width, 0.94);
  height = Math.min(height, 0.94);
  const offset = Math.min(0.06, indexOnPage * 0.03);
  return {
    x: clamp((1 - width) / 2 + offset, 0, 1 - width),
    y: clamp((1 - height) * 0.42 + offset, 0, 1 - height),
    width,
    height,
  };
}

export function moveImageRect(origin: ImageRect, dxNorm: number, dyNorm: number): ImageRect {
  return {
    x: clamp(origin.x + dxNorm, 0, 1 - origin.width),
    y: clamp(origin.y + dyNorm, 0, 1 - origin.height),
    width: origin.width,
    height: origin.height,
  };
}

/**
 * Redimensiona desde una esquina. Por defecto mantiene la proporción visible;
 * con `freeAspect` (tecla Mayús) se estira libremente en ambos ejes.
 */
export function resizeImageRect(
  origin: ImageRect,
  handle: ImageHandle,
  dxNorm: number,
  dyNorm: number,
  pageWidthPt: number,
  pageHeightPt: number,
  freeAspect: boolean,
): ImageRect {
  const west = handle.includes('w');
  const north = handle.includes('n');
  const minW = Math.min(0.9, MIN_IMAGE_PT / pageWidthPt);
  const minH = Math.min(0.9, MIN_IMAGE_PT / pageHeightPt);
  const maxWidthNorm = west ? origin.x + origin.width : 1 - origin.x;
  const maxHeightNorm = north ? origin.y + origin.height : 1 - origin.y;

  if (freeAspect) {
    const width = clamp(origin.width + (west ? -dxNorm : dxNorm), minW, Math.max(minW, maxWidthNorm));
    const height = clamp(origin.height + (north ? -dyNorm : dyNorm), minH, Math.max(minH, maxHeightNorm));
    return {
      x: west ? origin.x + origin.width - width : origin.x,
      y: north ? origin.y + origin.height - height : origin.y,
      width,
      height,
    };
  }

  const aspect = (origin.width * pageWidthPt) / Math.max(0.0001, origin.height * pageHeightPt);
  const widthDeltaPt = (west ? -dxNorm : dxNorm) * pageWidthPt;
  const heightDeltaPt = (north ? -dyNorm : dyNorm) * pageHeightPt;
  const useWidth = Math.abs(widthDeltaPt) >= Math.abs(heightDeltaPt * aspect);
  let widthPt = useWidth
    ? origin.width * pageWidthPt + widthDeltaPt
    : (origin.height * pageHeightPt + heightDeltaPt) * aspect;
  const maxWidthPt = Math.max(minW * pageWidthPt, maxWidthNorm * pageWidthPt);
  const maxHeightPt = Math.max(minH * pageHeightPt, maxHeightNorm * pageHeightPt);
  widthPt = clamp(widthPt, MIN_IMAGE_PT, maxWidthPt);
  let heightPt = widthPt / aspect;
  if (heightPt > maxHeightPt) {
    heightPt = maxHeightPt;
    widthPt = heightPt * aspect;
  }
  if (heightPt < MIN_IMAGE_PT) {
    heightPt = Math.min(MIN_IMAGE_PT, maxHeightPt);
    widthPt = Math.min(heightPt * aspect, maxWidthPt);
  }
  const width = widthPt / pageWidthPt;
  const height = heightPt / pageHeightPt;
  return {
    x: west ? clamp(origin.x + origin.width - width, 0, 1 - width) : origin.x,
    y: north ? clamp(origin.y + origin.height - height, 0, 1 - height) : origin.y,
    width,
    height,
  };
}

/** Gira la imagen 90° en sentido horario (`delta` = 90) o antihorario (-90). */
export function rotateImageQuarter(
  image: InsertedImage,
  delta: number,
  pageWidthPt: number,
  pageHeightPt: number,
): { rect: ImageRect; rotation: ImageRotation } {
  const rotation = (((image.rotation + delta) % 360) + 360) % 360 as ImageRotation;
  const wasQuarter = image.rotation === 90 || image.rotation === 270;
  const isQuarter = rotation === 90 || rotation === 270;
  if (wasQuarter === isQuarter) {
    return { rect: { x: image.x, y: image.y, width: image.width, height: image.height }, rotation };
  }
  const centerX = image.x + image.width / 2;
  const centerY = image.y + image.height / 2;
  let width = (image.height * pageHeightPt) / pageWidthPt;
  let height = (image.width * pageWidthPt) / pageHeightPt;
  const fit = Math.min(1, 1 / Math.max(width, height, 0.0001));
  width *= fit;
  height *= fit;
  return {
    rotation,
    rect: {
      x: clamp(centerX - width / 2, 0, 1 - width),
      y: clamp(centerY - height / 2, 0, 1 - height),
      width,
      height,
    },
  };
}

function resizeKeepingCenter(image: InsertedImage, widthPt: number, heightPt: number, pageWidthPt: number, pageHeightPt: number): ImageRect {
  const aspect = imageAspect(image, pageWidthPt, pageHeightPt);
  let width = clamp(widthPt, MIN_IMAGE_PT, pageWidthPt);
  let height = width / aspect;
  if (height > pageHeightPt) {
    height = pageHeightPt;
    width = height * aspect;
  }
  if (height < MIN_IMAGE_PT) {
    height = Math.min(MIN_IMAGE_PT, pageHeightPt);
    width = Math.min(height * aspect, pageWidthPt);
  }
  const widthNorm = width / pageWidthPt;
  const heightNorm = height / pageHeightPt;
  const centerX = image.x + image.width / 2;
  const centerY = image.y + image.height / 2;
  return {
    x: clamp(centerX - widthNorm / 2, 0, 1 - widthNorm),
    y: clamp(centerY - heightNorm / 2, 0, 1 - heightNorm),
    width: widthNorm,
    height: heightNorm,
  };
}

/** Cambia el ancho en puntos manteniendo la proporción y el centro. */
export function resizeImageToWidth(
  image: InsertedImage,
  widthPt: number,
  pageWidthPt: number,
  pageHeightPt: number,
): ImageRect {
  const aspect = imageAspect(image, pageWidthPt, pageHeightPt);
  return resizeKeepingCenter(image, widthPt, widthPt / aspect, pageWidthPt, pageHeightPt);
}

/** Cambia el alto en puntos manteniendo la proporción y el centro. */
export function resizeImageToHeight(
  image: InsertedImage,
  heightPt: number,
  pageWidthPt: number,
  pageHeightPt: number,
): ImageRect {
  const aspect = imageAspect(image, pageWidthPt, pageHeightPt);
  return resizeKeepingCenter(image, heightPt * aspect, heightPt, pageWidthPt, pageHeightPt);
}

/** Copia desplazada unas décimas de página para que se vea junto al original. */
export function duplicateImageRect(origin: ImageRect): ImageRect {
  const step = 0.035;
  return {
    x: origin.x + step + origin.width <= 1 ? origin.x + step : Math.max(0, origin.x - step),
    y: origin.y + step + origin.height <= 1 ? origin.y + step : Math.max(0, origin.y - step),
    width: origin.width,
    height: origin.height,
  };
}

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer la imagen. Prueba con PNG o JPG.'));
    };
    image.src = url;
  });
}

async function decodeImage(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file);
  } catch {
    return loadImageElement(file);
  }
}

/**
 * Prepara una imagen para incrustarla: PNG y JPEG conservan sus bytes
 * originales; WebP, GIF, BMP y otros formatos se convierten a PNG en un canvas
 * (máximo 2400 px por lado).
 */
export async function prepareImageFile(file: File): Promise<PreparedImage> {
  if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)) {
    throw new Error('Selecciona una imagen PNG, JPG, WebP, GIF o BMP.');
  }
  if (file.size > MAX_IMAGE_BYTES) throw new Error('La imagen supera los 25 MB. Usa una versión más ligera.');

  let source: ImageBitmap | HTMLImageElement;
  try {
    source = await decodeImage(file);
  } catch {
    throw new Error('No se pudo leer la imagen. Prueba con PNG o JPG.');
  }
  const naturalWidth = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const naturalHeight = 'naturalHeight' in source ? source.naturalHeight : source.height;
  const release = () => {
    if ('close' in source && typeof source.close === 'function') source.close();
  };
  if (!naturalWidth || !naturalHeight) {
    release();
    throw new Error('La imagen no tiene dimensiones válidas.');
  }

  if (file.type === 'image/png' || file.type === 'image/jpeg') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime: 'image/png' | 'image/jpeg' = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    release();
    return {
      bytes,
      mime,
      naturalWidth,
      naturalHeight,
      url: URL.createObjectURL(new Blob([bytes], { type: mime })),
    };
  }

  const scale = Math.min(1, MAX_RASTER_SIDE / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    release();
    throw new Error('El navegador no pudo procesar la imagen.');
  }
  context.drawImage(source, 0, 0, width, height);
  release();
  const blob = await canvasToBlob(canvas, 'image/png');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    bytes,
    mime: 'image/png',
    naturalWidth: width,
    naturalHeight: height,
    url: URL.createObjectURL(blob),
  };
}
