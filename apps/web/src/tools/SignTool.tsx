import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  ImageUp,
  Move,
  PenLine,
  PenTool,
  Type as TypeIcon,
  Upload,
} from 'lucide-react';
import type { CurrentFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { useDocument } from '../context/DocumentContext';
import { usePdfJs } from '../hooks/usePdfJs';
import { canvasToBlob } from '../lib/pdf/render';
import { signPdfWithImage } from '../lib/pdf/engine';
import { buildOutputName, fileBaseName, formatBytes } from '../lib/files';
import {
  ErrorBanner,
  FileContextCard,
  ResultPanel,
  RunProgress,
  ToolHeader,
  useOperation,
  useToolFormKey,
} from './shared';

const SIGN_META = {
  category: 'Firmar',
  title: 'Firmar PDF',
  description: 'Dibuja, escribe o sube tu firma y colócala donde corresponda. Se incrusta como imagen nítida.',
  icon: <PenTool size={26} />,
  tint: 'orange',
} as const;

type SignMode = 'draw' | 'type' | 'upload';

interface SignatureData {
  pngBytes: Uint8Array;
  width: number;
  height: number;
  url: string;
  sourceLabel: string;
}

interface Placement {
  x: number;
  y: number;
  width: number;
}

const DRAW_COLORS = [
  { hex: '#18191B', name: 'Tinta' },
  { hex: '#0063B3', name: 'Azul' },
  { hex: '#EE1C3C', name: 'Rojo' },
];

async function trimCanvasToSignature(canvas: HTMLCanvasElement, sourceLabel: string): Promise<SignatureData | null> {
  const context = canvas.getContext('2d');
  if (!context) return null;
  const { width, height } = canvas;
  const data = context.getImageData(0, 0, width, height).data;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3]! > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  const pad = 12;
  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const out = document.createElement('canvas');
  out.width = cropW + pad * 2;
  out.height = cropH + pad * 2;
  const outCtx = out.getContext('2d');
  if (!outCtx) return null;
  outCtx.drawImage(canvas, minX, minY, cropW, cropH, pad, pad, cropW, cropH);
  const blob = await canvasToBlob(out, 'image/png');
  return {
    pngBytes: new Uint8Array(await blob.arrayBuffer()),
    width: out.width,
    height: out.height,
    url: URL.createObjectURL(blob),
    sourceLabel,
  };
}

async function typedNameToSignature(name: string, color: string): Promise<SignatureData | null> {
  const text = name.trim();
  if (!text) return null;
  try {
    await document.fonts.load('600 140px Caveat');
  } catch {
    // Si la fuente no está lista, se usa la cursiva del sistema.
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;
  const font = '600 140px Caveat, "Segoe Script", cursive';
  context.font = font;
  const metrics = context.measureText(text);
  const width = Math.ceil(metrics.width + 160);
  const height = 330;
  canvas.width = width;
  canvas.height = height;
  const draw = canvas.getContext('2d');
  if (!draw) return null;
  draw.font = font;
  draw.fillStyle = color;
  draw.textBaseline = 'alphabetic';
  draw.fillText(text, 80, 235);
  return trimCanvasToSignature(canvas, 'Firma escrita');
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
      reject(new Error('No se pudo leer la imagen.'));
    };
    image.src = url;
  });
}

async function uploadedImageToSignature(file: File, removeBackground: boolean): Promise<SignatureData> {
  if (!file.type.startsWith('image/')) throw new Error('Selecciona una imagen PNG, JPG o WebP.');
  if (file.size > 12 * 1024 * 1024) throw new Error('La imagen de la firma supera los 12 MB.');
  let source: ImageBitmap | HTMLImageElement;
  try {
    source = await createImageBitmap(file);
  } catch {
    try {
      source = await loadImageElement(file);
    } catch {
      throw new Error('No se pudo leer la imagen. Prueba con PNG o JPG.');
    }
  }
  const naturalW = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const naturalH = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  if (!naturalW || !naturalH) throw new Error('La imagen no tiene dimensiones válidas.');
  const maxSide = 1800;
  const scale = Math.min(1, maxSide / Math.max(naturalW, naturalH));
  const width = Math.max(1, Math.round(naturalW * scale));
  const height = Math.max(1, Math.round(naturalH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('El navegador no pudo procesar la imagen.');
  context.drawImage(source, 0, 0, width, height);
  if ('close' in source && typeof source.close === 'function') source.close();

  if (removeBackground) {
    const imageData = context.getImageData(0, 0, width, height);
    const pixels = imageData.data;
    for (let index = 0; index < pixels.length; index += 4) {
      const r = pixels[index]!;
      const g = pixels[index + 1]!;
      const b = pixels[index + 2]!;
      const alpha = pixels[index + 3]!;
      const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luminance > 222) {
        const factor = Math.max(0, Math.min(1, (250 - luminance) / 28));
        pixels[index + 3] = Math.round(alpha * factor);
      } else if (luminance > 190) {
        const factor = 0.45 + ((222 - luminance) / 32) * 0.55;
        pixels[index + 3] = Math.round(alpha * factor);
      }
    }
    context.putImageData(imageData, 0, 0);
  }

  const processed = await trimCanvasToSignature(canvas, 'Firma subida');
  if (!processed) throw new Error('La imagen parece estar en blanco. Usa una firma con trazo visible.');
  return processed;
}

function SignWorkspace({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const pdfState = usePdfJs(file.bytes);

  const [mode, setMode] = useState<SignMode>('draw');
  const [drawColor, setDrawColor] = useState(DRAW_COLORS[0]!.hex);
  const [typedName, setTypedName] = useState('');
  const [typedColor, setTypedColor] = useState(DRAW_COLORS[0]!.hex);
  const [removeBg, setRemoveBg] = useState(true);
  const [uploadName, setUploadName] = useState('');
  const [signature, setSignature] = useState<SignatureData | null>(null);
  const [padHasInk, setPadHasInk] = useState(false);
  const [creatingType, setCreatingType] = useState(false);

  const [pageIndex, setPageIndex] = useState(0);
  const [placement, setPlacement] = useState<Placement>({ x: 0.56, y: 0.7, width: 0.3 });
  const [stageWidth, setStageWidth] = useState(0);
  const [baseWidthPt, setBaseWidthPt] = useState(595.28);
  const [baseHeightPt, setBaseHeightPt] = useState(841.89);
  const stageRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const dragRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originWidth: number;
  } | null>(null);
  const [dragging, setDragging] = useState<'move' | 'resize' | null>(null);
  const signatureRef = useRef<SignatureData | null>(null);
  signatureRef.current = signature;

  const setNewSignature = useCallback((next: SignatureData | null) => {
    setSignature((previous) => {
      if (previous && previous.url !== next?.url) URL.revokeObjectURL(previous.url);
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (signatureRef.current) URL.revokeObjectURL(signatureRef.current.url);
    };
  }, []);

  // Medir el escenario para convertir puntos PDF a píxeles CSS.
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const update = () => setStageWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Al cambiar de página, la firma se coloca en la nueva página (misma posición relativa).
  const changeMode = (next: SignMode) => {
    if (next === mode) return;
    setMode(next);
    setNewSignature(null);
    setPadHasInk(false);
    clearPad();
    setUploadName('');
    op.setError(null);
  };

  /* --------------------------- Firma dibujada --------------------------- */

  function clearPad() {
    const canvas = padRef.current;
    const context = canvas?.getContext('2d');
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
  }

  const canvasPoint = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = padRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const onPadDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = padRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    event.preventDefault();
    const point = canvasPoint(event);
    drawingRef.current = { x: point.x, y: point.y, pointerId: event.pointerId };
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = 7;
    context.strokeStyle = drawColor;
    context.beginPath();
    context.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
    context.fillStyle = drawColor;
    context.fill();
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Sin captura.
    }
    setPadHasInk(true);
  };

  const onPadMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = padRef.current;
    const context = canvas?.getContext('2d');
    const last = drawingRef.current;
    if (!canvas || !context || !last) return;
    event.preventDefault();
    const point = canvasPoint(event);
    context.strokeStyle = drawColor;
    context.lineWidth = 7;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(last.x, last.y);
    context.lineTo(point.x, point.y);
    context.stroke();
    drawingRef.current = { ...last, x: point.x, y: point.y };
  };

  const onPadUp = async (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = padRef.current;
    if (!canvas || !drawingRef.current) return;
    try {
      canvas.releasePointerCapture(event.pointerId);
    } catch {
      // Sin captura.
    }
    drawingRef.current = null;
    const data = await trimCanvasToSignature(canvas, 'Firma dibujada');
    if (data) setNewSignature(data);
  };

  const clearDrawing = () => {
    clearPad();
    setPadHasInk(false);
    setNewSignature(null);
  };

  /* --------------------------- Firma escrita --------------------------- */

  useEffect(() => {
    if (mode !== 'type') return;
    let cancelled = false;
    const handle = window.setTimeout(() => {
      setCreatingType(true);
      typedNameToSignature(typedName, typedColor)
        .then((data) => {
          if (cancelled) {
            if (data) URL.revokeObjectURL(data.url);
            return;
          }
          setNewSignature(data);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setCreatingType(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [mode, typedName, typedColor, setNewSignature]);

  /* --------------------------- Firma subida --------------------------- */

  const onUpload = async (selected: File | null | undefined) => {
    if (!selected) return;
    op.setError(null);
    setUploadName(selected.name);
    try {
      const data = await uploadedImageToSignature(selected, removeBg);
      setNewSignature(data);
    } catch (error) {
      setNewSignature(null);
      op.setError(error instanceof Error ? error.message : 'No se pudo procesar la imagen.');
    }
  };

  /* --------------------------- Colocación --------------------------- */

  const aspect = signature ? signature.width / signature.height : 4;
  const heightNorm = useMemo(() => {
    if (!signature) return 0.08;
    return placement.width * (baseWidthPt / Math.max(1, baseHeightPt)) / aspect;
  }, [aspect, baseHeightPt, baseWidthPt, placement.width, signature]);

  const clampPlacement = useCallback(
    (next: Placement): Placement => {
      const hNorm = next.width * (baseWidthPt / Math.max(1, baseHeightPt)) / aspect;
      return {
        width: Math.max(0.08, Math.min(0.85, next.width)),
        x: Math.max(0, Math.min(1 - Math.min(0.85, next.width), next.x)),
        y: Math.max(0, Math.min(1 - hNorm, next.y)),
      };
    },
    [aspect, baseHeightPt, baseWidthPt],
  );

  // Si la firma cambia de forma o de página, mantenemos el recuadro dentro de los límites.
  useEffect(() => {
    if (!signature) return;
    setPlacement((current) => {
      const next = clampPlacement(current);
      return next.x === current.x && next.y === current.y && next.width === current.width ? current : next;
    });
  }, [signature, clampPlacement]);

  const onBoxPointerDown = (event: ReactPointerEvent<HTMLElement>, dragMode: 'move' | 'resize') => {
    event.stopPropagation();
    event.preventDefault();
    dragRef.current = {
      mode: dragMode,
      startX: event.clientX,
      startY: event.clientY,
      originX: placement.x,
      originY: placement.y,
      originWidth: placement.width,
    };
    setDragging(dragMode);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Sin captura.
    }
  };

  const onBoxPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const dx = (event.clientX - drag.startX) / Math.max(1, rect.width);
    const dy = (event.clientY - drag.startY) / Math.max(1, rect.height);
    if (drag.mode === 'move') {
      setPlacement(clampPlacement({ x: drag.originX + dx, y: drag.originY + dy, width: drag.originWidth }));
    } else {
      const nextWidth = Math.max(0.08, Math.min(0.85, drag.originWidth + dx));
      setPlacement((current) => clampPlacement({ ...current, width: nextWidth }));
    }
  };

  const onBoxPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Sin captura.
    }
    dragRef.current = null;
    setDragging(null);
  };

  /* --------------------------- Aplicar firma --------------------------- */

  const run = async () => {
    if (!signature) {
      op.setError('Primero crea tu firma: dibújala, escríbela o sube una imagen.');
      return;
    }
    if (baseWidthPt <= 0 || baseHeightPt <= 0) {
      op.setError('La vista previa de la página aún se está preparando. Espera un segundo.');
      return;
    }
    const finalRect = clampPlacement(placement);
    const rect = { x: finalRect.x, y: finalRect.y, width: finalRect.width, height: heightNorm };
    await op.run(async (report) => {
      const bytes = await signPdfWithImage(file.bytes, {
        pageIndex,
        pngBytes: signature.pngBytes,
        rect,
      });
      const outputName = buildOutputName(file.name, 'firmado', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      report(1, 1);
      return {
        title: 'PDF firmado',
        description: `La firma se ha incrustado en la página ${pageIndex + 1}, en la posición que elegiste. Ocupa un ${Math.round(rect.width * 100)} % del ancho de la página.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Página firmada', value: `${pageIndex + 1} de ${file.pageCount}` },
          { label: 'Origen', value: signature.sourceLabel },
          { label: 'Tamaño', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes, pageNumber: pageIndex + 1 },
        note: 'La firma es una imagen PNG incrustada; no tapa ni aplana el resto de la página.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...SIGN_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Firmar en otra posición" />
      </div>
    );
  }

  const boxHeightCss = signature && stageWidth > 0 ? `${heightNorm * 100}%` : '0%';

  return (
    <div className="tool-page">
      <ToolHeader {...SIGN_META} />

      <div className="sign-layout">
        <section className="panel text-stage-panel">
          <div className="text-stage-toolbar">
            <div className="page-nav" aria-label="Navegación entre páginas">
              <button type="button" className="icon-btn" onClick={() => setPageIndex((current) => Math.max(0, current - 1))} disabled={pageIndex === 0} aria-label="Página anterior">
                <ChevronLeft size={18} />
              </button>
              <span className="page-nav-label">
                Página <strong>{pageIndex + 1}</strong> de {file.pageCount}
              </span>
              <button type="button" className="icon-btn" onClick={() => setPageIndex((current) => Math.min(file.pageCount - 1, current + 1))} disabled={pageIndex >= file.pageCount - 1} aria-label="Página siguiente">
                <ChevronRight size={18} />
              </button>
            </div>
            <span className="stage-mode-hint">
              <Move size={14} aria-hidden="true" /> Arrastra la firma · usa la esquina para redimensionar
            </span>
          </div>

          <div className="text-stage-scroll">
            <div ref={stageRef} className="overlay-stage sign-stage" aria-label={`Página ${pageIndex + 1} del documento`}>
              <PdfPageCanvas
                doc={pdfState.doc}
                pageNumber={pageIndex + 1}
                onRendered={(info) => {
                  setBaseWidthPt(info.baseWidthPt);
                  setBaseHeightPt(info.baseHeightPt);
                }}
              />
              {signature ? (
                <div
                  className={`sign-box ${dragging === 'move' ? 'is-dragging' : ''}`}
                  style={{ left: `${placement.x * 100}%`, top: `${placement.y * 100}%`, width: `${placement.width * 100}%`, height: boxHeightCss }}
                  onPointerDown={(event) => onBoxPointerDown(event, 'move')}
                  onPointerMove={onBoxPointerMove}
                  onPointerUp={onBoxPointerUp}
                  onPointerCancel={onBoxPointerUp}
                  role="button"
                  tabIndex={0}
                  aria-label="Firma colocada. Arrastra para moverla o usa el tirador inferior derecho para cambiar su tamaño."
                  onKeyDown={(event) => {
                    const step = event.shiftKey ? 0.05 : 0.01;
                    if (event.key === 'ArrowLeft') {
                      event.preventDefault();
                      setPlacement((current) => clampPlacement({ ...current, x: current.x - step }));
                    } else if (event.key === 'ArrowRight') {
                      event.preventDefault();
                      setPlacement((current) => clampPlacement({ ...current, x: current.x + step }));
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      setPlacement((current) => clampPlacement({ ...current, y: current.y - step }));
                    } else if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      setPlacement((current) => clampPlacement({ ...current, y: current.y + step }));
                    } else if (event.key === '+' || event.key === '=') {
                      event.preventDefault();
                      setPlacement((current) => clampPlacement({ ...current, width: current.width + 0.02 }));
                    } else if (event.key === '-') {
                      event.preventDefault();
                      setPlacement((current) => clampPlacement({ ...current, width: current.width - 0.02 }));
                    }
                  }}
                >
                  <img src={signature.url} alt="Firma" draggable={false} />
                  <span
                    className={`sign-resize ${dragging === 'resize' ? 'is-dragging' : ''}`}
                    onPointerDown={(event) => onBoxPointerDown(event, 'resize')}
                    onPointerMove={onBoxPointerMove}
                    onPointerUp={onBoxPointerUp}
                    onPointerCancel={onBoxPointerUp}
                    role="button"
                    tabIndex={-1}
                    aria-label="Redimensionar firma"
                  >
                    <span aria-hidden="true" />
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          {!signature ? (
            <p className="stage-empty-hint">
              Crea tu firma en el panel derecho. En cuanto la tengas, aparecerá aquí para que la coloques en la página {pageIndex + 1}.
            </p>
          ) : (
            <p className="stage-empty-hint">
              La firma se aplicará en la <strong>página {pageIndex + 1}</strong>. Si quieres otra hoja, cámbiala con las flechas antes de aplicar.
            </p>
          )}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Incrustando la firma" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} disabled={!signature} icon={<PenTool size={18} />} onClick={() => void run()}>
              Firmar página {pageIndex + 1}
            </Button>
          </div>
        </section>

        <aside className="tool-side sign-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />

          <div className="panel tool-side-card">
            <div className="tabs" role="tablist" aria-label="Método para crear la firma">
              {(
                [
                  { id: 'draw', label: 'Dibujar', icon: <PenLine size={15} /> },
                  { id: 'type', label: 'Escribir', icon: <TypeIcon size={15} /> },
                  { id: 'upload', label: 'Subir', icon: <ImageUp size={15} /> },
                ] as { id: SignMode; label: string; icon: ReactNode }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab.id}
                  className={`tab ${mode === tab.id ? 'is-active' : ''}`}
                  onClick={() => changeMode(tab.id)}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            {mode === 'draw' ? (
              <>
                <div className="pad-toolbar">
                  <div className="swatches" role="group" aria-label="Color de la firma">
                    {DRAW_COLORS.map((color) => (
                      <button
                        key={color.hex}
                        type="button"
                        className={`swatch ${drawColor === color.hex ? 'is-selected' : ''}`}
                        style={{ backgroundColor: color.hex }}
                        onClick={() => setDrawColor(color.hex)}
                        aria-label={`Color ${color.name}`}
                        aria-pressed={drawColor === color.hex}
                        title={color.name}
                      >
                        {drawColor === color.hex ? <Check size={13} aria-hidden="true" /> : null}
                      </button>
                    ))}
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={clearDrawing} disabled={!padHasInk}>
                    <Eraser size={15} aria-hidden="true" />
                    <span>Borrar</span>
                  </button>
                </div>
                <div className="sign-pad-wrap">
                  <canvas
                    ref={padRef}
                    width={1000}
                    height={320}
                    className="sign-pad"
                    aria-label="Zona para dibujar la firma con el ratón o el dedo"
                    onPointerDown={onPadDown}
                    onPointerMove={onPadMove}
                    onPointerUp={(event) => void onPadUp(event)}
                    onPointerCancel={(event) => void onPadUp(event)}
                  />
                  <span className="sign-pad-baseline" aria-hidden="true" />
                  {!padHasInk ? <span className="sign-pad-placeholder">Firma aquí con el ratón o el dedo</span> : null}
                </div>
              </>
            ) : null}

            {mode === 'type' ? (
              <>
                <div className="field">
                  <label className="field-label" htmlFor="sign-name">Escribe tu nombre</label>
                  <input
                    id="sign-name"
                    className="input sign-name-input"
                    value={typedName}
                    onChange={(event) => setTypedName(event.target.value)}
                    placeholder="María García"
                    maxLength={60}
                    autoComplete="name"
                  />
                </div>
                <div className="pad-toolbar">
                  <div className="swatches" role="group" aria-label="Color de la firma escrita">
                    {DRAW_COLORS.map((color) => (
                      <button
                        key={color.hex}
                        type="button"
                        className={`swatch ${typedColor === color.hex ? 'is-selected' : ''}`}
                        style={{ backgroundColor: color.hex }}
                        onClick={() => setTypedColor(color.hex)}
                        aria-label={`Color ${color.name}`}
                        aria-pressed={typedColor === color.hex}
                      >
                        {typedColor === color.hex ? <Check size={13} aria-hidden="true" /> : null}
                      </button>
                    ))}
                  </div>
                  {creatingType ? <span className="field-hint">Generando…</span> : null}
                </div>
                <div className="typed-preview">
                  {typedName.trim() ? <span style={{ color: typedColor }}>{typedName}</span> : <em>Tu nombre aparecerá así</em>}
                </div>
              </>
            ) : null}

            {mode === 'upload' ? (
              <>
                <label className={`upload-box ${op.busy ? 'is-disabled' : ''}`}>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    onChange={(event) => {
                      const selected = event.target.files?.[0];
                      void onUpload(selected);
                      event.target.value = '';
                    }}
                  />
                  <span className="upload-box-icon" aria-hidden="true">
                    <Upload size={20} />
                  </span>
                  <span className="upload-box-copy">
                    <strong>{uploadName || 'Elegir imagen de la firma'}</strong>
                    <span>PNG, JPG o WebP · máximo 12 MB</span>
                  </span>
                </label>
                <label className="check-field">
                  <input type="checkbox" checked={removeBg} onChange={(event) => setRemoveBg(event.target.checked)} />
                  <span>
                    <strong>Quitar fondo blanco</strong>
                    <em>Convierte el papel claro en transparente para que la firma se integre en la página.</em>
                  </span>
                </label>
                {uploadName && !removeBg ? (
                  <p className="field-hint">Si la imagen tiene fondo blanco opaco, tapará una parte de la página. Activa «Quitar fondo blanco» si quieres evitarlo.</p>
                ) : null}
              </>
            ) : null}

            {signature ? (
              <div className="sign-ready">
                <span className="sign-ready-check" aria-hidden="true">
                  <Check size={14} />
                </span>
                <div>
                  <strong>Firma lista</strong>
                  <span>{signature.sourceLabel} · {signature.width} × {signature.height} px</span>
                </div>
              </div>
            ) : null}
          </div>

          <div className="panel tool-side-card">
            <span className="eyebrow">Consejo</span>
            <h3>Colócala con precisión</h3>
            <ul className="check-list">
              <li><Check size={16} aria-hidden="true" /> Arrastra la firma dentro de la página para moverla.</li>
              <li><Check size={16} aria-hidden="true" /> Usa el tirador de la esquina inferior derecha para cambiar el tamaño.</li>
              <li>
                <Check size={16} aria-hidden="true" />
                <span>
                  Con la firma seleccionada, las flechas del teclado la mueven y <code>+</code> / <code>−</code> la escalan.
                </span>
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function SignTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <SignWorkspace key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...SIGN_META} />
      <div className="panel empty-file-panel">
        <FileDropzone
          onFiles={(files) => void openFirstPdf(files)}
          disabled={busy}
          title="Empieza con un PDF"
          hint="Después podrás dibujar, escribir o subir tu firma y colocarla sobre la página."
        />
      </div>
    </div>
  );
}
