import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { CurrentFile } from '../types';
import { inspectPdfBytes } from '../lib/pdf/engine';
import { MAX_FILE_MB, WARN_FILE_MB, formatBytes, isPdfFile, newId, openPdfFile } from '../lib/files';
import { useToast } from './ToastContext';

interface ReplaceFileInput {
  bytes: Uint8Array;
  name?: string;
  origin: 'tool' | 'editor';
  pageCount?: number;
}

interface DocumentContextValue {
  file: CurrentFile | null;
  busy: boolean;
  openFile: (file: File, options?: { silent?: boolean }) => Promise<CurrentFile | null>;
  openFirstPdf: (files: File[] | FileList) => Promise<CurrentFile | null>;
  replaceFile: (input: ReplaceFileInput) => Promise<CurrentFile>;
  clearFile: () => void;
}

const DocumentContext = createContext<DocumentContextValue | null>(null);

export function DocumentProvider({ children }: { children: ReactNode }) {
  const { notify } = useToast();
  const [file, setFile] = useState<CurrentFile | null>(null);
  const [busy, setBusy] = useState(false);
  const openToken = useRef(0);

  const openFile = useCallback(
    async (candidate: File, options?: { silent?: boolean }): Promise<CurrentFile | null> => {
      const token = ++openToken.current;
      setBusy(true);
      try {
        const opened = await openPdfFile(candidate);
        if (token !== openToken.current) return null;
        setFile(opened);
        if (!options?.silent) {
          if (opened.size > WARN_FILE_MB * 1024 * 1024) {
            notify({
              title: 'PDF cargado',
              description: `${formatBytes(opened.size)} es un archivo grande; algunas vistas previas pueden tardar más.`,
              variant: 'info',
            });
          } else {
            notify({
              title: 'PDF listo para editar',
              description: `${opened.name} · ${opened.pageCount} ${opened.pageCount === 1 ? 'página' : 'páginas'} · ${formatBytes(opened.size)}`,
              variant: 'success',
            });
          }
        }
        return opened;
      } catch (error) {
        if (token === openToken.current && !options?.silent) {
          notify({
            title: 'No se pudo abrir el archivo',
            description: error instanceof Error ? error.message : 'El archivo no es un PDF válido.',
            variant: 'error',
          });
        }
        return null;
      } finally {
        if (token === openToken.current) setBusy(false);
      }
    },
    [notify],
  );

  const openFirstPdf = useCallback(
    async (files: File[] | FileList): Promise<CurrentFile | null> => {
      const list = Array.from(files);
      if (list.length === 0) return null;
      const candidate = list.find(isPdfFile);
      if (!candidate) {
        const tooBig = list.find((item) => item.size > MAX_FILE_MB * 1024 * 1024);
        notify({
          title: 'Formato no compatible',
          description: tooBig
            ? `El archivo supera el límite de ${MAX_FILE_MB} MB.`
            : 'Selecciona un documento PDF (.pdf).',
          variant: 'error',
        });
        return null;
      }
      return openFile(candidate);
    },
    [notify, openFile],
  );

  const replaceFile = useCallback(
    async (input: ReplaceFileInput): Promise<CurrentFile> => {
      const token = ++openToken.current;
      let pageCount = input.pageCount;
      if (pageCount === undefined) {
        pageCount = (await inspectPdfBytes(input.bytes)).pageCount;
      }
      const next: CurrentFile = {
        id: newId('file'),
        name: input.name ?? file?.name ?? 'documento.pdf',
        bytes: input.bytes,
        pageCount,
        size: input.bytes.byteLength,
        origin: input.origin,
      };
      if (token === openToken.current) setFile(next);
      return next;
    },
    [file?.name],
  );

  const clearFile = useCallback(() => {
    openToken.current += 1;
    setFile(null);
    setBusy(false);
  }, []);

  const value = useMemo(
    () => ({ file, busy, openFile, openFirstPdf, replaceFile, clearFile }),
    [file, busy, openFile, openFirstPdf, replaceFile, clearFile],
  );

  return <DocumentContext.Provider value={value}>{children}</DocumentContext.Provider>;
}

export function useDocument(): DocumentContextValue {
  const context = useContext(DocumentContext);
  if (!context) throw new Error('useDocument debe usarse dentro de DocumentProvider.');
  return context;
}
