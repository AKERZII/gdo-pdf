import { useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { openPdfJs } from '../lib/pdf/render';

interface PdfJsState {
  doc: PDFDocumentProxy | null;
  loading: boolean;
  error: string | null;
  /** Identificador opcional del origen (p. ej. file.id) para saber a qué archivo pertenece el doc. */
  forKey: string | null;
}

/**
 * Abre una copia en PDF.js para previsualizar un PDF sin bloquear la interfaz.
 * Si se pasa `key`, el estado indica con `forKey` a qué origen pertenece el documento.
 */
export function usePdfJs(bytes: Uint8Array | null | undefined, key?: string): PdfJsState {
  const [state, setState] = useState<PdfJsState>({ doc: null, loading: Boolean(bytes), error: null, forKey: null });

  useEffect(() => {
    let cancelled = false;
    let handle: Awaited<ReturnType<typeof openPdfJs>> | null = null;
    if (!bytes) {
      setState({ doc: null, loading: false, error: null, forKey: null });
      return;
    }
    setState({ doc: null, loading: true, error: null, forKey: null });
    openPdfJs(bytes)
      .then((opened) => {
        if (cancelled) {
          void opened.destroy();
          return;
        }
        handle = opened;
        setState({ doc: opened.doc, loading: false, error: null, forKey: key ?? null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          doc: null,
          loading: false,
          error: error instanceof Error ? error.message : 'No se pudo preparar la vista previa.',
          forKey: key ?? null,
        });
      });
    return () => {
      cancelled = true;
      if (handle) void handle.destroy();
    };
  }, [bytes, key]);

  return state;
}
