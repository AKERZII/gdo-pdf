import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Combine,
  FileText,
  Info,
  Minimize2,
  Plus,
  RotateCw,
  Scissors,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { CurrentFile, OutputFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { useDocument } from '../context/DocumentContext';
import { useToast } from '../context/ToastContext';
import { useEditor } from '../context/EditorContext';
import {
  MAX_FILE_MB,
  buildOutputName,
  fileBaseName,
  formatBytes,
  isPdfFile,
  newId,
  readFileBytes,
} from '../lib/files';
import {
  deletePdfPages,
  extractPdfPages,
  inspectPdfBytes,
  mergePdfs,
  rotatePdfPages,
} from '../lib/pdf/engine';
import { compressPdf, zipOutputFiles, type CompressionMode } from '../lib/pdf/convert';
import { allPages, chunk, formatPageSelection, padNumber, parsePageRanges } from '../lib/pdf/ranges';
import {
  ErrorBanner,
  FileContextCard,
  ResultPanel,
  RunProgress,
  ToolHeader,
  useOperation,
  useToolFormKey,
} from './shared';

/* ------------------------------------------------------------------ */
/* Piezas compartidas                                                  */
/* ------------------------------------------------------------------ */

function EmptyFileState({ onFiles, busy }: { onFiles: (files: File[]) => void; busy: boolean }) {
  return (
    <div className="panel empty-file-panel">
      <FileDropzone onFiles={onFiles} disabled={busy} title="Empieza con un PDF" hint="Se abre en tu navegador y se queda ahí." />
    </div>
  );
}

const TOOL_META = {
  merge: { category: 'Organizar', title: 'Unir PDF', description: 'Combina varios documentos en un solo archivo, en el orden que tú elijas.', icon: <Combine size={26} />, tint: 'teal' },
  split: { category: 'Organizar', title: 'Dividir PDF', description: 'Extrae rangos concretos, separa cada página o corta en bloques de N hojas.', icon: <Scissors size={26} />, tint: 'gold' },
  compress: { category: 'Organizar', title: 'Comprimir PDF', description: 'Reduce el peso para correo o formularios, sin pérdida o rasterizando páginas.', icon: <Minimize2 size={26} />, tint: 'blue' },
  rotate: { category: 'Organizar', title: 'Rotar PDF', description: 'Gira todas las páginas o solo las que indiques, en saltos de 90 grados.', icon: <RotateCw size={26} />, tint: 'teal' },
  remove: { category: 'Organizar', title: 'Eliminar páginas', description: 'Borra las hojas que sobran escribiendo rangos como 2, 5-7.', icon: <Trash2 size={26} />, tint: 'orange' },
} as const;

/* ------------------------------------------------------------------ */
/* Unir PDF                                                            */
/* ------------------------------------------------------------------ */

interface MergeItem {
  id: string;
  name: string;
  bytes: Uint8Array;
  size: number;
  pages: number;
}

export function MergeTool() {
  const { file, replaceFile } = useDocument();
  const { notify } = useToast();
  const op = useOperation();
  const [items, setItems] = useState<MergeItem[]>(() =>
    file ? [{ id: newId('merge'), name: file.name, bytes: file.bytes, size: file.size, pages: file.pageCount }] : [],
  );
  const [loadingFiles, setLoadingFiles] = useState(false);
  const meta = TOOL_META.merge;

  const addFiles = async (selected: File[]) => {
    if (selected.length === 0) return;
    op.setError?.(null);
    setLoadingFiles(true);
    const problems: string[] = [];
    const added: MergeItem[] = [];
    let available = 24 - items.length;
    for (const candidate of selected) {
      if (available <= 0) {
        problems.push('Puedes unir hasta 24 archivos a la vez.');
        break;
      }
      if (!isPdfFile(candidate)) {
        problems.push(`"${candidate.name}" no es un PDF.`);
        continue;
      }
      if (candidate.size > MAX_FILE_MB * 1024 * 1024) {
        problems.push(`"${candidate.name}" supera los ${MAX_FILE_MB} MB.`);
        continue;
      }
      try {
        const bytes = await readFileBytes(candidate);
        const info = await inspectPdfBytes(bytes);
        added.push({ id: newId('merge'), name: candidate.name, bytes, size: bytes.byteLength, pages: info.pageCount });
        available -= 1;
      } catch (error) {
        problems.push(`"${candidate.name}": ${error instanceof Error ? error.message : 'no se pudo leer.'}`);
      }
    }
    setItems((current) => [...current, ...added]);
    setLoadingFiles(false);
    if (problems.length > 0) op.setError(problems.slice(0, 2).join(' '));
    if (added.length > 0) notify({ title: `${added.length} ${added.length === 1 ? 'PDF añadido' : 'PDF añadidos'}`, description: `${added.reduce((sum, item) => sum + item.pages, 0)} páginas en total.`, variant: 'success' });
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    setItems((current) => {
      const next = [...current];
      const [moved] = next.splice(index, 1);
      if (moved) next.splice(target, 0, moved);
      return next;
    });
  };

  const run = async () => {
    if (items.length < 2) {
      op.setError('Añade al menos dos PDF para poder unirlos.');
      return;
    }
    await op.run(async () => {
      const bytes = await mergePdfs(items.map((item) => ({ bytes: item.bytes })));
      const outputName = buildOutputName(items[0]!.name, 'unido', 'pdf');
      const totalPages = items.reduce((sum, item) => sum + item.pages, 0);
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: totalPages });
      return {
        title: 'PDF unido correctamente',
        description: `Hemos combinado ${items.length} documentos en un solo archivo, respetando el orden de la lista.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: buildOutputName(items[0]!.name, 'unido', 'zip'),
        stats: [
          { label: 'Documentos', value: String(items.length) },
          { label: 'Páginas', value: String(totalPages) },
          { label: 'Tamaño final', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: 'El resultado ya está cargado como documento activo para seguir trabajando.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...meta} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Ajustar y volver a unir" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...meta} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="panel-head">
            <div>
              <span className="eyebrow">Paso 1</span>
              <h2>Ordena los documentos</h2>
            </div>
            <span className="count-badge">{items.length} {items.length === 1 ? 'archivo' : 'archivos'}</span>
          </div>

          {items.length === 0 ? (
            <div className="empty-list">
              <FileDropzone
                onFiles={(files) => void addFiles(files)}
                multiple
                disabled={loadingFiles || op.busy}
                title="Arrastra aquí tus PDF"
                hint="Puedes seleccionar varios a la vez. Se añadirán en este orden."
                buttonLabel="Elegir PDF"
              />
            </div>
          ) : (
            <>
              <ol className="merge-list">
                {items.map((item, index) => (
                  <li key={item.id} className="merge-item">
                    <span className="merge-index">{index + 1}</span>
                    <span className="merge-icon" aria-hidden="true">
                      <FileText size={19} />
                    </span>
                    <span className="merge-copy">
                      <strong title={item.name}>{item.name}</strong>
                      <span>
                        {item.pages} {item.pages === 1 ? 'página' : 'páginas'} · {formatBytes(item.size)}
                      </span>
                    </span>
                    <span className="merge-actions">
                      <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Subir ${item.name}`}>
                        <ArrowUp size={16} />
                      </button>
                      <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(index, 1)} disabled={index === items.length - 1} aria-label={`Bajar ${item.name}`}>
                        <ArrowDown size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm icon-btn-danger"
                        onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))}
                        aria-label={`Quitar ${item.name}`}
                      >
                        <X size={16} />
                      </button>
                    </span>
                  </li>
                ))}
              </ol>

              <div className="add-more">
                <label className={`btn btn-secondary btn-sm ${loadingFiles || items.length >= 24 ? 'is-disabled' : ''}`}>
                  <Plus size={16} aria-hidden="true" />
                  <span>{loadingFiles ? 'Leyendo…' : 'Añadir más PDF'}</span>
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    multiple
                    className="sr-only"
                    disabled={loadingFiles || items.length >= 24}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      if (files.length > 0) void addFiles(files);
                      event.target.value = '';
                    }}
                  />
                </label>
                <span className="field-hint">El primero de la lista será la primera página del resultado.</span>
              </div>
            </>
          )}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Uniendo documentos" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} disabled={items.length < 2 || loadingFiles} icon={<Combine size={18} />} onClick={() => void run()}>
              Unir {items.length >= 2 ? `${items.length} PDF` : 'PDF'}
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <div className="panel tool-side-card">
            <span className="eyebrow">Cómo funciona</span>
            <h3>Un solo archivo, en tu orden</h3>
            <p>GDO PDF copia las páginas de cada documento y las pega en un PDF nuevo. La lista de la izquierda es literalmente el resultado final.</p>
            <ul className="check-list">
              <li><Check size={16} aria-hidden="true" /> Se conserva el tamaño y la orientación de cada página.</li>
              <li><Check size={16} aria-hidden="true" /> Los archivos originales no se modifican.</li>
              <li><Check size={16} aria-hidden="true" /> Todo ocurre en la memoria del navegador.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dividir PDF                                                         */
/* ------------------------------------------------------------------ */

type SplitMode = 'extract' | 'each' | 'every';

function SplitForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [mode, setMode] = useState<SplitMode>('extract');
  const [range, setRange] = useState(`1-${Math.min(file.pageCount, 3)}`);
  const [blockSize, setBlockSize] = useState(String(Math.min(5, Math.max(1, file.pageCount))));
  const meta = TOOL_META.split;

  const parsed = useMemo(() => {
    if (mode !== 'extract') return { indices: null as number[] | null, error: null as string | null };
    try {
      return { indices: parsePageRanges(range, file.pageCount), error: null };
    } catch (error) {
      return { indices: null, error: error instanceof Error ? error.message : 'Rango no válido.' };
    }
  }, [file.pageCount, mode, range]);

  const blockNumber = Number.parseInt(blockSize, 10);
  const blockValid = Number.isFinite(blockNumber) && blockNumber >= 1 && blockNumber <= file.pageCount;

  const run = async () => {
    if (mode === 'extract' && (!parsed.indices || parsed.error)) {
      op.setError(parsed.error ?? 'Revisa el rango de páginas.');
      return;
    }
    if (mode === 'every' && !blockValid) {
      op.setError(`Indica un tamaño de bloque entre 1 y ${file.pageCount}.`);
      return;
    }
    await op.run(async (report) => {
      const base = fileBaseName(file.name);
      if (mode === 'extract') {
        const indices = parsed.indices!;
        const bytes = await extractPdfPages(file.bytes, indices);
        const outputName = `${base}-paginas-${formatPageSelection(indices).replace(/,\s*/g, '_').replace(/-/g, 'a')}.pdf`;
        await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: indices.length });
        report(1, 1);
        return {
          title: 'Páginas extraídas',
          description: `Se han extraído ${indices.length} ${indices.length === 1 ? 'página' : 'páginas'} en un PDF independiente.`,
          files: [{ name: outputName, bytes, mime: 'application/pdf' }],
          zipName: `${base}-extraido.zip`,
          stats: [
            { label: 'Páginas extraídas', value: String(indices.length) },
            { label: 'Tamaño', value: formatBytes(bytes.byteLength) },
          ],
          openInEditor: true,
          preview: { kind: 'pdf', bytes },
          note: 'El PDF extraído ya es el documento activo.',
        };
      }

      let groups: number[][];
      let names: string[];
      if (mode === 'each') {
        groups = allPages(file.pageCount).map((index) => [index]);
        names = groups.map((group) => `${base}-pagina-${padNumber(group[0]! + 1, file.pageCount >= 100 ? 3 : 2)}.pdf`);
      } else {
        groups = chunk(allPages(file.pageCount), blockNumber);
        names = groups.map((_, index) => `${base}-parte-${padNumber(index + 1)}.pdf`);
      }

      const files: OutputFile[] = [];
      for (let index = 0; index < groups.length; index += 1) {
        const bytes = await extractPdfPages(file.bytes, groups[index]!);
        files.push({ name: names[index]!, bytes, mime: 'application/pdf' });
        report(index + 1, groups.length);
      }

      if (files.length === 1) {
        const only = files[0]!;
        await replaceFile({ bytes: only.bytes, name: only.name, origin: 'tool', pageCount: groups[0]!.length });
        return {
          title: 'PDF dividido en un archivo',
          description: 'El documento es pequeño, así que el resultado cabe en un único PDF.',
          files,
          zipName: `${base}-dividido.zip`,
          stats: [
            { label: 'Páginas', value: String(groups[0]!.length) },
            { label: 'Tamaño', value: formatBytes(only.bytes.byteLength) },
          ],
          openInEditor: true,
          preview: { kind: 'pdf', bytes: only.bytes },
        };
      }

      const zipBytes = await zipOutputFiles(files);
      const zipName = `${base}-${mode === 'each' ? 'dividido-por-paginas' : `dividido-cada-${blockNumber}-paginas`}.zip`;
      return {
        title: `PDF dividido en ${files.length} archivos`,
        description:
          mode === 'each'
            ? 'Cada página está en su propio PDF. Se descargan juntos en un único ZIP.'
            : `Se han creado ${files.length} PDF de ${blockNumber} páginas (el último puede tener menos). Se descargan juntos en un ZIP.`,
        files,
        zipName,
        stats: [
          { label: 'Archivos PDF', value: String(files.length) },
          { label: 'Páginas totales', value: String(file.pageCount) },
          { label: 'ZIP', value: formatBytes(zipBytes.byteLength) },
        ],
        openInEditor: false,
        preview: { kind: 'pdf', bytes: files[0]!.bytes },
        note: 'También puedes descargar cada PDF por separado desde la lista.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...meta} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Dividir de otra forma" />
      </div>
    );
  }

  const extractCount = parsed.indices?.length ?? 0;
  const resultCount = mode === 'each' ? file.pageCount : mode === 'every' && blockValid ? Math.ceil(file.pageCount / blockNumber) : 1;

  return (
    <div className="tool-page">
      <ToolHeader {...meta} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <span className="field-label">¿Cómo quieres dividirlo?</span>
            <div className="choice-cards" role="radiogroup" aria-label="Modo de división">
              {(
                [
                  { id: 'extract', title: 'Extraer páginas', text: 'Un PDF nuevo con las páginas que indiques.' },
                  { id: 'each', title: 'Un PDF por página', text: 'Separa todas las hojas en archivos individuales.' },
                  { id: 'every', title: 'Bloques de N páginas', text: 'Corta el documento en partes del mismo tamaño.' },
                ] as { id: SplitMode; title: string; text: string }[]
              ).map((choice) => (
                <label key={choice.id} className={`choice-card ${mode === choice.id ? 'is-selected' : ''}`}>
                  <input type="radio" name="split-mode" value={choice.id} checked={mode === choice.id} onChange={() => setMode(choice.id)} />
                  <span className="choice-radio" aria-hidden="true" />
                  <span className="choice-copy">
                    <strong>{choice.title}</strong>
                    <span>{choice.text}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {mode === 'extract' ? (
            <div className="field">
              <label className="field-label" htmlFor="split-range">Páginas que quieres extraer</label>
              <input
                id="split-range"
                className={`input ${parsed.error ? 'has-error' : ''}`}
                value={range}
                onChange={(event) => setRange(event.target.value)}
                placeholder="Ej.: 1-3, 5, 8-10"
                inputMode="numeric"
                autoComplete="off"
                aria-describedby="split-range-hint"
              />
              <p id="split-range-hint" className={`field-hint ${parsed.error ? 'is-error' : ''}`}>
                {parsed.error ?? `Documento de ${file.pageCount} páginas. ${extractCount > 0 ? `Se extraerán ${extractCount} ${extractCount === 1 ? 'página' : 'páginas'}, en el orden escrito.` : 'Usa comas para separar páginas y guiones para rangos.'}`}
              </p>
            </div>
          ) : null}

          {mode === 'every' ? (
            <div className="field">
              <label className="field-label" htmlFor="split-block">Páginas por archivo</label>
              <input
                id="split-block"
                type="number"
                min={1}
                max={file.pageCount}
                className={`input input-short ${!blockValid ? 'has-error' : ''}`}
                value={blockSize}
                onChange={(event) => setBlockSize(event.target.value)}
              />
              <p className={`field-hint ${!blockValid ? 'is-error' : ''}`}>
                {blockValid ? `Se crearán ${resultCount} archivos de hasta ${blockNumber} páginas.` : `Escribe un número entre 1 y ${file.pageCount}.`}
              </p>
            </div>
          ) : null}

          {mode !== 'extract' ? (
            <div className="info-banner">
              <Info size={17} aria-hidden="true" />
              <span>
                {mode === 'each'
                  ? `Se generarán ${file.pageCount} PDF individuales. Si hay más de uno, se descargan en un ZIP.`
                  : `Se generarán ${blockValid ? resultCount : '—'} archivos. Si hay más de uno, se descargan en un ZIP.`}
              </span>
            </div>
          ) : null}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Dividiendo el PDF" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} disabled={mode === 'extract' && Boolean(parsed.error)} icon={<Scissors size={18} />} onClick={() => void run()}>
              {mode === 'extract' ? 'Extraer y descargar' : `Dividir en ${resultCount} ${resultCount === 1 ? 'archivo' : 'archivos'}`}
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel tool-side-card">
            <span className="eyebrow">Atajos de rango</span>
            <h3>Cómo escribir páginas</h3>
            <ul className="plain-list">
              <li><code>4</code><span>Solo la página 4.</span></li>
              <li><code>2-6</code><span>De la 2 a la 6, ambas incluidas.</span></li>
              <li><code>1, 3-5</code><span>La 1 y el bloque 3-5.</span></li>
              <li><code>9, 2</code><span>La 9 primero y luego la 2.</span></li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function SplitTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  return file ? <SplitForm key={formKey} file={file} /> : <EmptyTool onFiles={(files) => void openFirstPdf(files)} busy={busy} meta={TOOL_META.split} />;
}

/* ------------------------------------------------------------------ */
/* Comprimir PDF                                                       */
/* ------------------------------------------------------------------ */

function CompressForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [mode, setMode] = useState<CompressionMode>('recommended');
  const meta = TOOL_META.compress;

  const run = async () => {
    await op.run(async (report) => {
      const bytes = await compressPdf(file.bytes, { mode }, report);
      const outputName = buildOutputName(file.name, 'comprimido', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      const before = file.bytes.byteLength;
      const after = bytes.byteLength;
      const saved = Math.max(0, before - after);
      const percent = before > 0 ? Math.round((saved / before) * 100) : 0;
      return {
        title: saved > 0 ? 'PDF comprimido' : 'El PDF ya estaba optimizado',
        description:
          saved > 0
            ? `El archivo pesa ahora ${formatBytes(after)}, un ${percent} % menos que antes (${formatBytes(before)}).`
            : 'No hemos podido reducir más su tamaño sin empeorar la calidad, así que se conserva intacto.',
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Antes', value: formatBytes(before) },
          { label: 'Después', value: formatBytes(after) },
          { label: 'Ahorro', value: saved > 0 ? `${percent} %` : '0 %' },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note:
          mode === 'lossless'
            ? 'Compresión sin pérdida: el texto y los vectores siguen intactos.'
            : saved > 0
              ? 'Las páginas se han convertido en imagen JPEG; el texto ya no es seleccionable.'
              : 'No se modificó el archivo: la versión rasterizada pesaba más que el original.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...meta} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Probar otro nivel" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...meta} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <span className="field-label">Nivel de compresión</span>
            <div className="choice-cards" role="radiogroup" aria-label="Nivel de compresión">
              {(
                [
                  { id: 'lossless', title: 'Sin pérdida', text: 'Reescribe el PDF con flujos comprimidos. Mantiene el texto y la calidad original.', tag: 'Más seguro' },
                  { id: 'recommended', title: 'Equilibrada', text: 'Convierte cada página en imagen JPEG a 120 ppp. Buen equilibrio para correo.', tag: 'Recomendada' },
                  { id: 'strong', title: 'Máxima', text: 'Imagen JPEG a 96 ppp y 55 % de calidad. El archivo más ligero, ideal para escaneos.', tag: 'Menor peso' },
                ] as { id: CompressionMode; title: string; text: string; tag: string }[]
              ).map((choice) => (
                <label key={choice.id} className={`choice-card ${mode === choice.id ? 'is-selected' : ''}`}>
                  <input type="radio" name="compress-mode" value={choice.id} checked={mode === choice.id} onChange={() => setMode(choice.id)} />
                  <span className="choice-radio" aria-hidden="true" />
                  <span className="choice-copy">
                    <strong>
                      {choice.title}
                      <em className="choice-tag">{choice.tag}</em>
                    </strong>
                    <span>{choice.text}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {mode !== 'lossless' ? (
            <div className="alert alert-warning">
              <ShieldAlert size={18} aria-hidden="true" />
              <span>Con pérdida, cada página se convierte en una imagen: el texto deja de ser seleccionable y la calidad baja un poco. Úsalo en escaneos o para enviar por correo.</span>
            </div>
          ) : (
            <div className="info-banner">
              <Info size={17} aria-hidden="true" />
              <span>La compresión sin pérdida solo gana unos pocos kilobytes. Si necesitas reducirlo mucho, elige Equilibrada o Máxima.</span>
            </div>
          )}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Comprimiendo páginas" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} icon={<ShieldAlert size={18} />} onClick={() => void run()}>
              Comprimir PDF
            </Button>
            <span className="form-actions-note">Tamaño actual: {formatBytes(file.size)} · {file.pageCount} páginas</span>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel tool-side-card">
            <span className="eyebrow">Consejo</span>
            <h3>¿Cuándo usar cada nivel?</h3>
            <ul className="check-list">
              <li><Check size={16} aria-hidden="true" /> <span><strong>Sin pérdida</strong> si el PDF debe seguir siendo texto editable.</span></li>
              <li><Check size={16} aria-hidden="true" /> <strong>Equilibrada</strong> para contratos, informes o adjuntos de correo.</li>
              <li><Check size={16} aria-hidden="true" /> <strong>Máxima</strong> para documentos escaneados que solo se van a leer o imprimir.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function CompressTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  return file ? <CompressForm key={formKey} file={file} /> : <EmptyTool onFiles={(files) => void openFirstPdf(files)} busy={busy} meta={TOOL_META.compress} />;
}

/* ------------------------------------------------------------------ */
/* Rotar PDF                                                           */
/* ------------------------------------------------------------------ */

function RotateForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');
  const [angle, setAngle] = useState(90);
  const meta = TOOL_META.rotate;

  const parsed = useMemo(() => {
    if (scope === 'all') return { indices: allPages(file.pageCount), error: null as string | null };
    try {
      return { indices: parsePageRanges(range, file.pageCount), error: null as string | null };
    } catch (error) {
      return { indices: null as number[] | null, error: error instanceof Error ? error.message : 'Rango no válido.' };
    }
  }, [file.pageCount, range, scope]);

  const run = async () => {
    const indices = parsed.indices;
    if (!indices || parsed.error) {
      op.setError(scope === 'all' ? 'El documento no tiene páginas.' : (parsed.error ?? 'Revisa el rango de páginas.'));
      return;
    }
    await op.run(async (report) => {
      const bytes = await rotatePdfPages(file.bytes, indices, angle);
      const outputName = buildOutputName(file.name, 'rotado', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      report(1, 1);
      return {
        title: 'Páginas rotadas',
        description: `${indices.length} ${indices.length === 1 ? 'página girada' : 'páginas giradas'} ${angle}° en sentido horario.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Páginas rotadas', value: String(indices.length) },
          { label: 'Giro', value: `${angle}°` },
          { label: 'Tamaño', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: 'Puedes afinarlo página a página desde el editor.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...meta} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Rotar de otra forma" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...meta} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <span className="field-label">Giro</span>
            <div className="segmented" role="radiogroup" aria-label="Ángulo de giro">
              {[90, 180, 270].map((value) => (
                <label key={value} className={`seg-btn ${angle === value ? 'is-selected' : ''}`}>
                  <input type="radio" name="rotate-angle" value={value} checked={angle === value} onChange={() => setAngle(value)} />
                  <RotateCw size={16} aria-hidden="true" style={{ transform: `rotate(${value === 270 ? -90 : 0}deg)` }} />
                  <span>{value}° {value === 90 ? 'horario' : ''}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="field">
            <span className="field-label">¿Qué páginas?</span>
            <div className="segmented segmented-sm" role="radiogroup" aria-label="Páginas a rotar">
              <label className={`seg-btn ${scope === 'all' ? 'is-selected' : ''}`}>
                <input type="radio" name="rotate-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
                <span>Todas ({file.pageCount})</span>
              </label>
              <label className={`seg-btn ${scope === 'range' ? 'is-selected' : ''}`}>
                <input type="radio" name="rotate-scope" checked={scope === 'range'} onChange={() => setScope('range')} />
                <span>Elegir páginas</span>
              </label>
            </div>
          </div>

          {scope === 'range' ? (
            <div className="field">
              <label className="field-label" htmlFor="rotate-range">Páginas</label>
              <input
                id="rotate-range"
                className={`input ${parsed.error ? 'has-error' : ''}`}
                value={range}
                onChange={(event) => setRange(event.target.value)}
                placeholder="Ej.: 1, 3-5"
                autoComplete="off"
                aria-describedby="rotate-range-hint"
              />
              <p id="rotate-range-hint" className={`field-hint ${parsed.error ? 'is-error' : ''}`}>
                {parsed.error ?? (parsed.indices ? `${parsed.indices.length} ${parsed.indices.length === 1 ? 'página seleccionada' : 'páginas seleccionadas'}.` : '')}
              </p>
            </div>
          ) : null}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Rotando páginas" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} icon={<RotateCw size={18} />} onClick={() => void run()}>
              Rotar PDF
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel tool-side-card">
            <span className="eyebrow">Sin sorpresas</span>
            <h3>El giro se guarda en cada página</h3>
            <p>No se vuelve a dibujar el contenido: solo cambia la orientación de la página. Por eso el texto y las imágenes mantienen toda su calidad.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function RotateTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  return file ? <RotateForm key={formKey} file={file} /> : <EmptyTool onFiles={(files) => void openFirstPdf(files)} busy={busy} meta={TOOL_META.rotate} />;
}

/* ------------------------------------------------------------------ */
/* Eliminar páginas                                                    */
/* ------------------------------------------------------------------ */

function RemovePagesForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const navigate = useNavigate();
  const op = useOperation();
  const [range, setRange] = useState('');
  const meta = TOOL_META.remove;

  const parsed = useMemo(() => {
    if (!range.trim()) return { indices: null as number[] | null, error: null as string | null };
    try {
      return { indices: parsePageRanges(range, file.pageCount), error: null as string | null };
    } catch (error) {
      return { indices: null as number[] | null, error: error instanceof Error ? error.message : 'Rango no válido.' };
    }
  }, [file.pageCount, range]);

  const remaining = parsed.indices ? file.pageCount - parsed.indices.length : file.pageCount;
  const canApply = Boolean(parsed.indices && parsed.indices.length > 0 && remaining > 0 && !parsed.error);

  const run = async () => {
    if (!parsed.indices || parsed.indices.length === 0) {
      op.setError('Escribe las páginas que quieres eliminar, por ejemplo: 2, 5-7.');
      return;
    }
    await op.run(async (report) => {
      const bytes = await deletePdfPages(file.bytes, parsed.indices!);
      const outputName = buildOutputName(file.name, 'sin-paginas', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: remaining });
      report(1, 1);
      return {
        title: `${parsed.indices!.length} ${parsed.indices!.length === 1 ? 'página eliminada' : 'páginas eliminadas'}`,
        description: `El PDF conserva ${remaining} ${remaining === 1 ? 'página' : 'páginas'} y mantiene el orden original del resto.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Eliminadas', value: formatPageSelection(parsed.indices!) },
          { label: 'Quedan', value: `${remaining} ${remaining === 1 ? 'página' : 'páginas'}` },
          { label: 'Tamaño', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: '¿Te has equivocado? Vuelve a empezar y usa el rango correcto; el archivo original no se ha tocado.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...meta} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Eliminar otras páginas" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...meta} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <label className="field-label" htmlFor="remove-range">Páginas que quieres eliminar</label>
            <input
              id="remove-range"
              className={`input ${parsed.error || (parsed.indices && remaining === 0) ? 'has-error' : ''}`}
              value={range}
              onChange={(event) => setRange(event.target.value)}
              placeholder="Ej.: 2, 5-7"
              autoComplete="off"
              aria-describedby="remove-range-hint"
            />
            <p id="remove-range-hint" className={`field-hint ${parsed.error ? 'is-error' : ''}`}>
              {parsed.error ??
                (parsed.indices
                  ? remaining === 0
                    ? 'No puedes eliminar todas las páginas del documento.'
                    : `Se eliminarán ${parsed.indices.length} ${parsed.indices.length === 1 ? 'página' : 'páginas'} (${formatPageSelection(parsed.indices)}). Quedarán ${remaining}.`
                  : `El documento tiene ${file.pageCount} páginas. Usa comas y guiones: 2, 5-7.`)}
            </p>
          </div>

          <div className="info-banner">
            <Info size={17} aria-hidden="true" />
            <span>Las páginas que no menciones se mantienen tal cual, en su orden original.</span>
          </div>

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Eliminando páginas" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} disabled={!canApply} icon={<Trash2 size={18} />} onClick={() => void run()}>
              Eliminar y descargar
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel tool-side-card">
            <span className="eyebrow">Alternativa visual</span>
            <h3>Marca las hojas en el editor</h3>
            <p>Si prefieres ver las páginas antes de borrarlas, abre el editor: selecciona varias tarjetas y pulsa la papelera. Además puedes deshacer.</p>
            <Button variant="secondary" size="sm" icon={<Trash2 size={15} />} onClick={() => navigate('/editor')}>
              Ir al editor de páginas
            </Button>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function RemovePagesTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  return file ? <RemovePagesForm key={formKey} file={file} /> : <EmptyTool onFiles={(files) => void openFirstPdf(files)} busy={busy} meta={TOOL_META.remove} />;
}

/* ------------------------------------------------------------------ */
/* Estado vacío genérico                                               */
/* ------------------------------------------------------------------ */

function EmptyTool({
  onFiles,
  busy,
  meta,
}: {
  onFiles: (files: File[]) => void;
  busy: boolean;
  meta: { category: string; title: string; description: string; icon: ReactNode; tint: string };
}) {
  return (
    <div className="tool-page">
      <ToolHeader {...meta} />
      <EmptyFileState onFiles={onFiles} busy={busy} />
    </div>
  );
}
