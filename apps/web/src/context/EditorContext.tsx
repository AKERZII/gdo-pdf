import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EditablePage, EditorSource } from '../lib/pdf/engine';
import { exportEditedPdf, loadPdfDocument } from '../lib/pdf/engine';
import { clearPdfJsSources, getPdfJsSource } from '../lib/pdf/sourceCache';
import { buildOutputName, downloadBytes, formatBytes, newId } from '../lib/files';
import { useDocument } from './DocumentContext';
import { useToast } from './ToastContext';

export interface EditorPageItem extends EditablePage {
  id: string;
}

interface EditorContextValue {
  ready: boolean;
  initError: string | null;
  pages: EditorPageItem[];
  selectedIds: Set<string>;
  isDirty: boolean;
  isApplying: boolean;
  canUndo: boolean;
  canRedo: boolean;
  jsDocs: Record<string, PDFDocumentProxy>;
  toggleSelect: (id: string) => void;
  selectAll: () => void;
  clearSelection: () => void;
  rotatePages: (ids: string[], delta: number) => void;
  duplicatePages: (ids: string[]) => void;
  removePages: (ids: string[]) => boolean;
  movePage: (activeId: string, overId: string) => void;
  addBlankPage: () => void;
  addPdf: (bytes: Uint8Array, name: string) => Promise<number>;
  undo: () => void;
  redo: () => void;
  applyChanges: (options?: { download?: boolean; silent?: boolean }) => Promise<Uint8Array | null>;
  flushIfDirty: () => Promise<boolean>;
}

const EditorContext = createContext<EditorContextValue | null>(null);

function normalizeAngle(angle: number): number {
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

export function EditorProvider({ children }: { children: ReactNode }) {
  const { file, replaceFile } = useDocument();
  const { notify } = useToast();

  const [sources, setSources] = useState<Map<string, EditorSource>>(new Map());
  const [pages, setPages] = useState<EditorPageItem[]>([]);
  const [past, setPast] = useState<EditorPageItem[][]>([]);
  const [future, setFuture] = useState<EditorPageItem[][]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [jsDocs, setJsDocs] = useState<Record<string, PDFDocumentProxy>>({});
  const [appliedSignature, setAppliedSignature] = useState('[]');
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const initToken = useRef(0);

  // Inicializa el editor cuando llega un archivo nuevo (subido o generado por una herramienta).
  // Los archivos con origin "editor" son el resultado de aplicar nuestros propios cambios:
  // no deben reiniciar el estado ni el historial.
  useEffect(() => {
    const token = ++initToken.current;

    if (!file) {
      setSources(new Map());
      setPages([]);
      setPast([]);
      setFuture([]);
      setSelectedIds(new Set());
      setJsDocs({});
      setAppliedSignature('[]');
      setReady(false);
      setInitError(null);
      void clearPdfJsSources();
      return;
    }

    if (file.origin === 'editor') return;

    let cancelled = false;
    setReady(false);
    setInitError(null);

    (async () => {
      try {
        await clearPdfJsSources();
        const pdf = await loadPdfDocument(file.bytes);
        if (cancelled || token !== initToken.current) return;
        const sourceId = newId('src');
        const initialPages: EditorPageItem[] = pdf.getPageIndices().map((sourceIndex) => ({
          id: newId('page'),
          sourceId,
          sourceIndex,
          extraRotation: 0,
        }));
        const nextSources = new Map<string, EditorSource>();
        nextSources.set(sourceId, { id: sourceId, name: file.name, bytes: file.bytes, pdf });
        const nextDocs: Record<string, PDFDocumentProxy> = {};
        try {
          const handle = await getPdfJsSource(sourceId, file.bytes);
          nextDocs[sourceId] = handle.doc;
        } catch {
          // La vista previa puede fallar sin impedir exportar; las tarjetas mostrarán el aviso.
        }
        if (cancelled || token !== initToken.current) return;
        setSources(nextSources);
        setJsDocs(nextDocs);
        setPages(initialPages);
        setPast([]);
        setFuture([]);
        setSelectedIds(new Set());
        setAppliedSignature(JSON.stringify(initialPages));
        setReady(true);
      } catch (error) {
        if (cancelled || token !== initToken.current) return;
        setInitError(error instanceof Error ? error.message : 'No se pudo preparar el editor.');
        setReady(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(() => {
    return () => {
      void clearPdfJsSources();
    };
  }, []);

  const isDirty = ready && pages.length > 0 && JSON.stringify(pages) !== appliedSignature;

  const commit = useCallback(
    (nextPages: EditorPageItem[]) => {
      setPast((current) => [...current.slice(-49), pages]);
      setFuture([]);
      setPages(nextPages);
    },
    [pages],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(pages.map((page) => page.id)));
  }, [pages]);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const rotatePages = useCallback(
    (ids: string[], delta: number) => {
      if (ids.length === 0) return;
      const target = new Set(ids);
      commit(
        pages.map((page) =>
          target.has(page.id) ? { ...page, extraRotation: normalizeAngle(page.extraRotation + delta) } : page,
        ),
      );
    },
    [commit, pages],
  );

  const duplicatePages = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const target = new Set(ids);
      const next: EditorPageItem[] = [];
      for (const page of pages) {
        next.push(page);
        if (target.has(page.id)) next.push({ ...page, id: newId('page') });
      }
      commit(next);
    },
    [commit, pages],
  );

  const removePages = useCallback(
    (ids: string[]): boolean => {
      if (ids.length === 0) return false;
      const target = new Set(ids);
      const next = pages.filter((page) => !target.has(page.id));
      if (next.length === 0) {
        notify({
          title: 'El documento necesita al menos una página',
          description: 'Añade una página en blanco antes de eliminar las últimas.',
          variant: 'info',
        });
        return false;
      }
      commit(next);
      setSelectedIds((current) => {
        const updated = new Set(current);
        for (const id of ids) updated.delete(id);
        return updated;
      });
      return true;
    },
    [commit, notify, pages],
  );

  const movePage = useCallback(
    (activeId: string, overId: string) => {
      if (activeId === overId) return;
      const from = pages.findIndex((page) => page.id === activeId);
      const to = pages.findIndex((page) => page.id === overId);
      if (from < 0 || to < 0) return;
      const next = [...pages];
      const [moved] = next.splice(from, 1);
      if (!moved) return;
      next.splice(to, 0, moved);
      commit(next);
    },
    [commit, pages],
  );

  const addBlankPage = useCallback(() => {
    const blank: EditorPageItem = { id: newId('page'), sourceId: null, sourceIndex: -1, extraRotation: 0 };
    commit([...pages, blank]);
  }, [commit, pages]);

  const addPdf = useCallback(
    async (bytes: Uint8Array, name: string): Promise<number> => {
      const pdf = await loadPdfDocument(bytes);
      const pageCount = pdf.getPageCount();
      if (pageCount === 0) throw new Error('El PDF no contiene páginas.');
      const sourceId = newId('src');
      let jsDoc: PDFDocumentProxy | null = null;
      try {
        const handle = await getPdfJsSource(sourceId, bytes);
        jsDoc = handle.doc;
      } catch {
        jsDoc = null;
      }
      setSources((current) => {
        const next = new Map(current);
        next.set(sourceId, { id: sourceId, name, bytes, pdf });
        return next;
      });
      if (jsDoc) setJsDocs((current) => ({ ...current, [sourceId]: jsDoc }));
      const added: EditorPageItem[] = pdf.getPageIndices().map((sourceIndex) => ({
        id: newId('page'),
        sourceId,
        sourceIndex,
        extraRotation: 0,
      }));
      commit([...pages, ...added]);
      return pageCount;
    },
    [commit, pages],
  );

  const undo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1]!;
    setPast((current) => current.slice(0, -1));
    setFuture((current) => [pages, ...current.slice(0, 49)]);
    setPages(previous);
    setSelectedIds((current) => new Set([...current].filter((id) => previous.some((page) => page.id === id))));
  }, [pages, past]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0]!;
    setFuture((current) => current.slice(1));
    setPast((current) => [...current.slice(-49), pages]);
    setPages(next);
    setSelectedIds((current) => new Set([...current].filter((id) => next.some((page) => page.id === id))));
  }, [future, pages]);

  const applyChanges = useCallback(
    async (options?: { download?: boolean; silent?: boolean }): Promise<Uint8Array | null> => {
      if (!file || pages.length === 0) return null;
      setIsApplying(true);
      try {
        const pdfSources = new Map<string, { pdf: EditorSource['pdf'] }>();
        for (const [id, source] of sources) pdfSources.set(id, { pdf: source.pdf });
        const bytes = await exportEditedPdf(pdfSources, pages);
        await replaceFile({ bytes, name: file.name, origin: 'editor', pageCount: pages.length });
        setAppliedSignature(JSON.stringify(pages));
        if (options?.download) {
          downloadBytes(bytes, buildOutputName(file.name, 'editado', 'pdf'), 'application/pdf');
        }
        if (!options?.silent) {
          notify({
            title: options?.download ? 'PDF descargado' : 'Cambios aplicados',
            description: `${pages.length} ${pages.length === 1 ? 'página' : 'páginas'} · ${formatBytes(bytes.byteLength)}`,
            variant: 'success',
          });
        }
        return bytes;
      } catch (error) {
        notify({
          title: 'No se pudieron aplicar los cambios',
          description: error instanceof Error ? error.message : 'Inténtalo de nuevo.',
          variant: 'error',
        });
        return null;
      } finally {
        setIsApplying(false);
      }
    },
    [file, notify, pages, replaceFile, sources],
  );

  const flushIfDirty = useCallback(async (): Promise<boolean> => {
    if (!isDirty) return true;
    const result = await applyChanges({ silent: true });
    return result !== null;
  }, [applyChanges, isDirty]);

  const value = useMemo<EditorContextValue>(
    () => ({
      ready,
      initError,
      pages,
      selectedIds,
      isDirty,
      isApplying,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      jsDocs,
      toggleSelect,
      selectAll,
      clearSelection,
      rotatePages,
      duplicatePages,
      removePages,
      movePage,
      addBlankPage,
      addPdf,
      undo,
      redo,
      applyChanges,
      flushIfDirty,
    }),
    [
      ready,
      initError,
      pages,
      selectedIds,
      isDirty,
      isApplying,
      past.length,
      future.length,
      jsDocs,
      toggleSelect,
      selectAll,
      clearSelection,
      rotatePages,
      duplicatePages,
      removePages,
      movePage,
      addBlankPage,
      addPdf,
      undo,
      redo,
      applyChanges,
      flushIfDirty,
    ],
  );

  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>;
}

export function useEditor(): EditorContextValue {
  const context = useContext(EditorContext);
  if (!context) throw new Error('useEditor debe usarse dentro de EditorProvider.');
  return context;
}
