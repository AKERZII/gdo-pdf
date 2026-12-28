import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  LoaderCircle,
  Printer,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CurrentFile, OutputFile } from '../types';
import { Button, ProgressBar } from '../components/Button';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { usePdfJs } from '../hooks/usePdfJs';
import { downloadBytes, formatBytes } from '../lib/files';
import { printOutputFiles } from '../lib/print';
import { zipOutputFiles } from '../lib/pdf/convert';

export interface ToolResult {
  title: string;
  description: string;
  files: OutputFile[];
  zipName: string;
  stats: { label: string; value: string }[];
  openInEditor: boolean;
  preview:
    | { kind: 'pdf'; bytes: Uint8Array; pageNumber?: number }
    | { kind: 'images'; files: OutputFile[] }
    | { kind: 'text'; text: string }
    | { kind: 'none' };
  note?: string;
}

export interface ProgressState {
  done: number;
  total: number;
}

export function useOperation() {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);

  const run = useCallback(
    async (task: (report: (done: number, total: number) => void) => Promise<ToolResult>): Promise<ToolResult | null> => {
      setBusy(true);
      setError(null);
      setProgress(null);
      try {
        const output = await task((done, total) => {
          if (total > 0) setProgress({ done, total });
        });
        setResult(output);
        return output;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'No se pudo completar la operación.');
        return null;
      } finally {
        setBusy(false);
        setProgress(null);
      }
    },
    [],
  );

  const reset = useCallback(() => {
    setResult(null);
    setError(null);
    setProgress(null);
  }, []);

  return { busy, progress, error, result, run, reset, setError };
}

export function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="alert alert-error" role="alert">
      <AlertTriangle size={18} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

export function RunProgress({ progress, busy, label }: { progress: ProgressState | null; busy: boolean; label?: string }) {
  if (!busy) return null;
  const percent = progress && progress.total > 0 ? (progress.done / progress.total) * 100 : 12;
  return (
    <div className="run-progress" role="status" aria-live="polite">
      <div className="run-progress-head">
        <LoaderCircle size={16} className="spin" aria-hidden="true" />
        <span>
          {label ?? 'Procesando'}
          {progress && progress.total > 0 ? ` · ${progress.done} de ${progress.total}` : '…'}
        </span>
      </div>
      <ProgressBar value={percent} label={label ?? 'Procesando documento'} />
    </div>
  );
}

export function FileContextCard({
  file,
  onReplace,
  replacing = false,
}: {
  file: CurrentFile;
  onReplace?: (file: File) => void;
  replacing?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="file-context">
      <span className="file-context-icon" aria-hidden="true">
        <FileText size={19} />
      </span>
      <div className="file-context-copy">
        <strong title={file.name}>{file.name}</strong>
        <span>
          {file.pageCount} {file.pageCount === 1 ? 'página' : 'páginas'} · {formatBytes(file.size)}
        </span>
      </div>
      {onReplace ? (
        <>
          <input
            ref={inputRef}
            type="file"
            accept=".pdf,application/pdf"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const selected = event.target.files?.[0];
              if (selected) onReplace(selected);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm file-context-change"
            onClick={() => inputRef.current?.click()}
            disabled={replacing}
          >
            {replacing ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <FolderOpen size={15} aria-hidden="true" />}
            <span>Cambiar</span>
          </button>
        </>
      ) : null}
    </div>
  );
}

function ResultPreview({ result }: { result: ToolResult }) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const preview = result.preview;

  useEffect(() => {
    if (preview.kind !== 'images' || preview.files.length === 0) {
      setImageUrl(null);
      return;
    }
    const first = preview.files[0]!;
    const blob = new Blob([first.bytes.slice()], { type: first.mime });
    const url = URL.createObjectURL(blob);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [preview]);

  const pdfBytes = preview.kind === 'pdf' ? preview.bytes : null;
  const pdfPage = preview.kind === 'pdf' ? (preview.pageNumber ?? 1) : 1;
  const pdfState = usePdfJs(pdfBytes);

  if (preview.kind === 'none') return null;

  return (
    <div className="result-preview">
      <div className="result-preview-head">
        <span className="eyebrow">Vista previa</span>
        <span className="result-preview-tag">Resultado</span>
      </div>
      <div className="result-preview-body">
        {preview.kind === 'pdf' ? (
          pdfState.error ? (
            <p className="muted">{pdfState.error}</p>
          ) : (
            <div className="result-pdf-sheet">
              <PdfPageCanvas doc={pdfState.doc} pageNumber={pdfPage} />
            </div>
          )
        ) : null}
        {preview.kind === 'images' && imageUrl ? (
          <div className="result-image-sheet">
            <img src={imageUrl} alt={`Primera imagen exportada: ${preview.files[0]?.name ?? ''}`} />
          </div>
        ) : null}
        {preview.kind === 'text' ? (
          <pre className="result-text">{preview.text.slice(0, 1400) || '(vacío)'}</pre>
        ) : null}
      </div>
    </div>
  );
}

export function ResultPanel({
  result,
  onReset,
  resetLabel = 'Probar otra vez',
}: {
  result: ToolResult;
  onReset: () => void;
  resetLabel?: string;
}) {
  const navigate = useNavigate();
  const [zipBusy, setZipBusy] = useState(false);
  const [printBusy, setPrintBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const single = result.files.length === 1 ? result.files[0]! : null;

  const download = async () => {
    setActionError(null);
    if (single) {
      downloadBytes(single.bytes, single.name, single.mime);
      return;
    }
    setZipBusy(true);
    try {
      const zipped = await zipOutputFiles(result.files);
      downloadBytes(zipped, result.zipName, 'application/zip');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudo crear el ZIP.');
    } finally {
      setZipBusy(false);
    }
  };

  const print = async () => {
    setActionError(null);
    setPrintBusy(true);
    try {
      await printOutputFiles(result.files);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudo preparar la impresión.');
    } finally {
      setPrintBusy(false);
    }
  };

  const downloadOne = (file: OutputFile) => {
    downloadBytes(file.bytes, file.name, file.mime);
  };

  return (
    <div className="result-layout">
      <section className="panel result-card" aria-live="polite">
        <div className="result-badge" aria-hidden="true">
          <CheckCircle2 size={26} />
        </div>
        <span className="eyebrow">Listo</span>
        <h2 className="result-title">{result.title}</h2>
        <p className="result-description">{result.description}</p>

        {result.stats.length > 0 ? (
          <dl className="result-stats">
            {result.stats.map((stat) => (
              <div key={stat.label}>
                <dt>{stat.label}</dt>
                <dd>{stat.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {result.note ? (
          <p className="result-note">
            <Check size={15} aria-hidden="true" />
            <span>{result.note}</span>
          </p>
        ) : null}

        {actionError ? <ErrorBanner message={actionError} /> : null}

        <div className="result-actions">
          <Button
            variant="primary"
            size="lg"
            loading={zipBusy}
            icon={single ? <Download size={18} /> : <Download size={18} />}
            onClick={() => void download()}
          >
            {single ? `Descargar ${single.name}` : `Descargar todo (${result.files.length} archivos · ZIP)`}
          </Button>
          <Button variant="secondary" size="lg" loading={printBusy} icon={<Printer size={18} />} onClick={() => void print()}>
            Imprimir
          </Button>
          {result.openInEditor ? (
            <Button variant="dark" size="lg" icon={<ArrowRight size={18} />} iconAfter={null} onClick={() => navigate('/editor')}>
              Abrir en el editor
            </Button>
          ) : null}
          <Button variant="ghost" size="lg" icon={<RotateCcw size={17} />} onClick={onReset}>
            {resetLabel}
          </Button>
        </div>

        <p className="result-privacy">
          <Check size={14} aria-hidden="true" /> El archivo se generó en tu equipo. Nada se envió ni se guardó en un servidor.
        </p>

        {result.files.length > 1 && result.files.length <= 8 ? (
          <ul className="result-file-list">
            {result.files.map((file) => (
              <li key={file.name}>
                <span>{file.name}</span>
                <span className="muted">{formatBytes(file.bytes.byteLength)}</span>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => downloadOne(file)} aria-label={`Descargar ${file.name}`}>
                  <Download size={15} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <aside className="result-aside">
        <ResultPreview result={result} />
      </aside>
    </div>
  );
}

/**
 * Clave estable para los formularios de herramientas: solo cambia cuando el usuario
 * abre otro archivo (origin "upload"). Los resultados que la propia herramienta
 * coloca como documento activo (origin "tool") no deben desmontar el formulario ni
 * perder el panel de resultado.
 */
export function useToolFormKey(file: CurrentFile | null): number {
  const lastId = useRef<string | null>(null);
  const key = useRef(0);
  if (file && file.id !== lastId.current) {
    if (lastId.current !== null && file.origin === 'upload') key.current += 1;
    lastId.current = file.id;
  }
  return key.current;
}

export function ToolHeader({
  category,
  title,
  description,
  icon,
  tint,
}: {
  category: string;
  title: string;
  description: string;
  icon: ReactNode;
  tint: string;
}) {
  return (
    <header className="tool-header">
      <span className={`tool-icon tool-icon-lg tint-${tint}`}>{icon}</span>
      <div className="tool-header-copy">
        <span className="eyebrow">{category}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </header>
  );
}

export function OptionHint({ children }: { children: ReactNode }) {
  return <p className="field-hint">{children}</p>;
}

export function ToolSideCard({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div className="panel tool-side-card">
      {title ? <h3>{title}</h3> : null}
      {children}
    </div>
  );
}

export function useObjectUrl(bytes: Uint8Array | null, mime: string): string | null {
  const url = useMemo(() => {
    if (!bytes) return null;
    return URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, mime]);

  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [url]);

  return url;
}

export function DismissButton({ onClick, label = 'Descartar' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" className="icon-btn" onClick={onClick} aria-label={label}>
      <X size={18} />
    </button>
  );
}
