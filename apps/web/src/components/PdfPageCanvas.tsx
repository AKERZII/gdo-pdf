import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { renderPageToCanvas, type RenderPageResult } from '../lib/pdf/render';

interface PdfPageCanvasProps {
  doc: PDFDocumentProxy | null | undefined;
  pageNumber: number;
  extraRotation?: number;
  lazy?: boolean;
  /** Fondo transparente para poder colocar capas debajo del contenido de la página. */
  transparent?: boolean;
  className?: string;
  onRendered?: (info: RenderPageResult) => void;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Renderiza una página real del PDF con PDF.js dentro de un contenedor fluido.
 * Se usa en el editor, en las vistas previas de herramientas y en la portada.
 */
export function PdfPageCanvas({ doc, pageNumber, extraRotation = 0, lazy = false, transparent = false, className = '', onRendered }: PdfPageCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(!lazy);
  const [status, setStatus] = useState<Status>('idle');
  const [ratio, setRatio] = useState('210 / 297');
  const [error, setError] = useState<string | null>(null);

  // Mide el ancho real del contenedor (columnas fluidas, cambios de ventana, etc.).
  useEffect(() => {
    const node = wrapperRef.current;
    if (!node) return;
    const update = () => {
      const next = Math.round(node.clientWidth);
      setWidth((current) => (Math.abs(current - next) > 1 ? next : current));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!lazy) {
      setVisible(true);
      return;
    }
    const node = wrapperRef.current;
    if (!node || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '420px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [lazy, visible]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!doc || !canvas || width <= 0 || !visible) return;
    const controller = new AbortController();
    let active = true;
    setStatus('loading');
    setError(null);
    renderPageToCanvas(doc, {
      pageNumber,
      canvas,
      extraRotation,
      transparent,
      targetWidthCss: width,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      signal: controller.signal,
    })
      .then((info) => {
        if (!active) return;
        setRatio(`${info.cssWidth} / ${info.cssHeight}`);
        setStatus('ready');
        onRenderedRef.current?.(info);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        const name = reason instanceof Error ? reason.name : '';
        if (name === 'AbortError' || name === 'RenderingCancelledException') return;
        setError('No se pudo dibujar esta página.');
        setStatus('error');
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [doc, pageNumber, extraRotation, transparent, width, visible]);

  const showShimmer = Boolean(doc) && (status === 'idle' || status === 'loading') && !error;

  return (
    <div
      ref={wrapperRef}
      className={`pdf-canvas-wrap ${className}`}
      style={{ aspectRatio: ratio }}
      data-status={status}
    >
      <canvas ref={canvasRef} className="pdf-canvas" aria-label={`Vista previa de la página ${pageNumber}`} />
      {showShimmer ? <span className="pdf-canvas-shimmer" aria-hidden="true" /> : null}
      {!doc && !error ? <span className="pdf-canvas-shimmer" aria-hidden="true" /> : null}
      {error ? (
        <span className="pdf-canvas-error" role="img" aria-label={error}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
