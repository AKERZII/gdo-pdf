import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ClipboardType,
  ImagePlus,
  Images,
  Info,
  Plus,
  X,
} from 'lucide-react';
import type { CurrentFile, OutputFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { useDocument } from '../context/DocumentContext';
import { usePdfJs } from '../hooks/usePdfJs';
import {
  imagesToPdf,
  pdfToImages,
  pdfToText,
  zipOutputFiles,
  type ImageFormat,
  type ImagePdfOrientation,
  type ImagePdfPageSize,
  type InputImage,
} from '../lib/pdf/convert';
import { buildOutputName, fileBaseName, formatBytes, newId } from '../lib/files';
import { extractPdfPages } from '../lib/pdf/engine';
import { allPages, parsePageRanges } from '../lib/pdf/ranges';
import {
  ErrorBanner,
  FileContextCard,
  ResultPanel,
  RunProgress,
  ToolHeader,
  useOperation,
  useToolFormKey,
} from './shared';

const IMAGES_META = {
  category: 'Convertir',
  title: 'PDF a imágenes',
  description: 'Exporta cada página como PNG o JPG en la resolución que elijas.',
  icon: <Images size={26} />,
  tint: 'blue',
} as const;

const IMG2PDF_META = {
  category: 'Convertir',
  title: 'Imágenes a PDF',
  description: 'Monta un PDF con tus JPG, PNG o WebP en A4, Carta o tamaño original.',
  icon: <ImagePlus size={26} />,
  tint: 'teal',
} as const;

const TEXT_META = {
  category: 'Convertir',
  title: 'PDF a texto',
  description: 'Extrae el texto seleccionable a un archivo .txt limpio y ordenado.',
  icon: <ClipboardType size={26} />,
  tint: 'gold',
} as const;

/* ------------------------------------------------------------------ */
/* PDF → imágenes                                                      */
/* ------------------------------------------------------------------ */

const IMAGE_FORMATS: { id: ImageFormat; label: string; hint: string }[] = [
  { id: 'png', label: 'PNG', hint: 'Sin pérdida, ideal para texto y capturas.' },
  { id: 'jpeg', label: 'JPG', hint: 'Archivos más ligeros para fotos o páginas escaneadas.' },
];

const DPI_OPTIONS = [
  { value: 96, label: 'Pantalla · 96 ppp', hint: 'Rápido y ligero' },
  { value: 150, label: 'Impresión · 150 ppp', hint: 'Recomendado' },
  { value: 220, label: 'Alta · 220 ppp', hint: 'Buen detalle' },
  { value: 300, label: 'Máxima · 300 ppp', hint: 'Archivos grandes' },
];

function PdfToImagesForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const pdfState = usePdfJs(file.bytes);
  const [format, setFormat] = useState<ImageFormat>('png');
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(86);
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');
  const [pageWidthPt, setPageWidthPt] = useState(595.28);
  const [pageHeightPt, setPageHeightPt] = useState(841.89);

  const parsed = useMemo(() => {
    if (scope === 'all') return { indices: allPages(file.pageCount), error: null as string | null };
    try {
      return { indices: parsePageRanges(range, file.pageCount), error: null as string | null };
    } catch (error) {
      return { indices: null as number[] | null, error: error instanceof Error ? error.message : 'Rango no válido.' };
    }
  }, [file.pageCount, range, scope]);

  const estW = Math.round((pageWidthPt / 72) * dpi);
  const estH = Math.round((pageHeightPt / 72) * dpi);

  const run = async () => {
    if (!parsed.indices || parsed.error) {
      op.setError(parsed.error ?? 'Revisa el rango de páginas.');
      return;
    }
    await op.run(async (report) => {
      const rawFiles = await pdfToImages(file.bytes, { format, dpi, quality: quality / 100, pageIndices: parsed.indices! }, report);
      const ext = format === 'png' ? 'png' : 'jpg';
      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      const files: OutputFile[] = rawFiles.map((item, index) => ({
        name: rawFiles.length === 1 ? `${fileBaseName(file.name)}.${ext}` : rawFiles[index]!.name,
        bytes: item.bytes,
        mime,
      }));
      const totalBytes = files.reduce((sum, item) => sum + item.bytes.byteLength, 0);
      const zipBytes = files.length > 1 ? await zipOutputFiles(files) : null;
      return {
        title: files.length === 1 ? 'Imagen exportada' : `${files.length} imágenes listas`,
        description:
          files.length === 1
            ? `La página se ha exportado como ${format === 'png' ? 'PNG' : 'JPG'} a ${dpi} ppp.`
            : `Cada página seleccionada se ha exportado como ${format === 'png' ? 'PNG' : 'JPG'} a ${dpi} ppp. Se descargan juntas en un ZIP.`,
        files,
        zipName: `${fileBaseName(file.name)}-${format}-${dpi}ppp.zip`,
        stats: [
          { label: 'Imágenes', value: String(files.length) },
          { label: 'Formato', value: `${format === 'png' ? 'PNG' : 'JPG'} · ${dpi} ppp` },
          { label: 'Peso total', value: formatBytes(totalBytes) },
          ...(zipBytes ? [{ label: 'ZIP', value: formatBytes(zipBytes.byteLength) }] : []),
        ],
        openInEditor: false,
        preview: { kind: 'images', files },
        note: 'El PDF original sigue siendo el documento activo para que puedas converters otras páginas o herramientas.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...IMAGES_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Exportar otras páginas" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...IMAGES_META} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <span className="field-label">Formato de salida</span>
            <div className="choice-cards choice-cards-row" role="radiogroup" aria-label="Formato de imagen">
              {IMAGE_FORMATS.map((item) => (
                <label key={item.id} className={`choice-card ${format === item.id ? 'is-selected' : ''}`}>
                  <input type="radio" name="img-format" checked={format === item.id} onChange={() => setFormat(item.id)} />
                  <span className="choice-radio" aria-hidden="true" />
                  <span className="choice-copy">
                    <strong>{item.label}</strong>
                    <span>{item.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="img-dpi">Resolución</label>
              <select id="img-dpi" className="select" value={dpi} onChange={(event) => setDpi(Number(event.target.value))}>
                {DPI_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <p className="field-hint">A {dpi} ppp, una página como la de la vista previa mide aproximadamente {estW} × {estH} px.</p>
            </div>
            {format === 'jpeg' ? (
              <div className="field">
                <label className="field-label" htmlFor="img-quality">
                  Calidad JPG <span className="field-value">{quality} %</span>
                </label>
                <input id="img-quality" type="range" min={50} max={100} step={1} value={quality} onChange={(event) => setQuality(Number(event.target.value))} className="range" />
                <p className="field-hint">Más calidad, archivos más pesados.</p>
              </div>
            ) : null}
          </div>

          <div className="field">
            <span className="field-label">Páginas</span>
            <div className="segmented segmented-sm" role="radiogroup" aria-label="Páginas a exportar">
              <label className={`seg-btn ${scope === 'all' ? 'is-selected' : ''}`}>
                <input type="radio" name="img-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
                <span>Todas ({file.pageCount})</span>
              </label>
              <label className={`seg-btn ${scope === 'range' ? 'is-selected' : ''}`}>
                <input type="radio" name="img-scope" checked={scope === 'range'} onChange={() => setScope('range')} />
                <span>Elegir páginas</span>
              </label>
            </div>
            {scope === 'range' ? (
              <>
                <input
                  className={`input ${parsed.error ? 'has-error' : ''}`}
                  value={range}
                  onChange={(event) => setRange(event.target.value)}
                  placeholder="Ej.: 1-4, 8"
                  aria-label="Páginas a exportar"
                  autoComplete="off"
                />
                <p className={`field-hint ${parsed.error ? 'is-error' : ''}`}>{parsed.error ?? (parsed.indices ? `${parsed.indices.length} páginas seleccionadas.` : '')}</p>
              </>
            ) : null}
          </div>

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Exportando imágenes" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} icon={<Images size={18} />} onClick={() => void run()}>
              Exportar {scope === 'all' ? `${file.pageCount} ${file.pageCount === 1 ? 'página' : 'páginas'}` : `${parsed.indices?.length ?? 0} ${parsed.indices?.length === 1 ? 'página' : 'páginas'}`}
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel preview-card">
            <div className="preview-card-head">
              <span className="eyebrow">Página 1</span>
              <span className="preview-live"><i aria-hidden="true" /> {estW} × {estH} px</span>
            </div>
            <div className="preview-page-frame">
              <PdfPageCanvas
                doc={pdfState.doc}
                pageNumber={1}
                onRendered={(info) => {
                  setPageWidthPt(info.baseWidthPt);
                  setPageHeightPt(info.baseHeightPt);
                }}
              />
            </div>
            <p className="field-hint">Vista previa de la página 1 del documento a tamaño de pantalla.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function PdfToImagesTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <PdfToImagesForm key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...IMAGES_META} />
      <div className="panel empty-file-panel">
        <FileDropzone onFiles={(files) => void openFirstPdf(files)} disabled={busy} title="Empieza con un PDF" hint="Cada página se convertirá en una imagen PNG o JPG." />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Imágenes → PDF                                                      */
/* ------------------------------------------------------------------ */

interface ImageItem {
  id: string;
  name: string;
  bytes: Uint8Array;
  type: string;
  size: number;
  previewUrl: string;
}

const MAX_IMAGES = 40;
const MAX_IMAGE_MB = 40;

const PAGE_SIZES: { id: ImagePdfPageSize; label: string; hint: string }[] = [
  { id: 'fit', label: 'Tamaño original', hint: 'La página mide lo que la imagen.' },
  { id: 'a4', label: 'A4', hint: '210 × 297 mm' },
  { id: 'letter', label: 'Carta', hint: '8,5 × 11 pulgadas' },
];

const MARGIN_OPTIONS = [
  { value: 0, label: 'Sin márgenes' },
  { value: 18, label: 'Estrecho · 6 mm' },
  { value: 36, label: 'Normal · 13 mm' },
  { value: 54, label: 'Amplio · 19 mm' },
];

export function ImagesToPdfTool() {
  const { replaceFile } = useDocument();
  const op = useOperation();
  const [items, setItems] = useState<ImageItem[]>([]);
  const [pageSize, setPageSize] = useState<ImagePdfPageSize>('a4');
  const [orientation, setOrientation] = useState<ImagePdfOrientation>('auto');
  const [margin, setMargin] = useState(36);
  const urlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const urls = urlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const addFiles = async (selected: File[]) => {
    if (selected.length === 0) return;
    op.setError(null);
    const problems: string[] = [];
    const added: ImageItem[] = [];
    let available = MAX_IMAGES - items.length;
    for (const candidate of selected) {
      if (available <= 0) {
        problems.push(`Puedes incluir hasta ${MAX_IMAGES} imágenes.`);
        break;
      }
      if (!candidate.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(candidate.name)) {
        problems.push(`"${candidate.name}" no es una imagen compatible.`);
        continue;
      }
      if (candidate.size > MAX_IMAGE_MB * 1024 * 1024) {
        problems.push(`"${candidate.name}" supera los ${MAX_IMAGE_MB} MB.`);
        continue;
      }
      try {
        const bytes = new Uint8Array(await candidate.arrayBuffer());
        const previewUrl = URL.createObjectURL(new Blob([bytes.slice()], { type: candidate.type || 'application/octet-stream' }));
        urlsRef.current.add(previewUrl);
        added.push({ id: newId('img'), name: candidate.name, bytes, type: candidate.type, size: bytes.byteLength, previewUrl });
        available -= 1;
      } catch {
        problems.push(`No se pudo leer "${candidate.name}".`);
      }
    }
    setItems((current) => [...current, ...added]);
    if (problems.length > 0) op.setError(problems.slice(0, 2).join(' '));
  };

  const removeItem = (id: string) => {
    setItems((current) => {
      const target = current.find((item) => item.id === id);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
        urlsRef.current.delete(target.previewUrl);
      }
      return current.filter((item) => item.id !== id);
    });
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
    if (items.length === 0) {
      op.setError('Añade al menos una imagen para crear el PDF.');
      return;
    }
    await op.run(async (report) => {
      const input: InputImage[] = items.map((item) => ({ name: item.name, bytes: item.bytes, type: item.type }));
      const bytes = await imagesToPdf(input, { pageSize, orientation, margin }, report);
      const firstBase = fileBaseName(items[0]!.name);
      const outputName = `${firstBase}-${items.length > 1 ? 'album' : 'convertido'}.pdf`;
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: items.length });
      const sizeLabel = PAGE_SIZES.find((entry) => entry.id === pageSize)?.label ?? pageSize;
      return {
        title: 'PDF creado a partir de tus imágenes',
        description:
          items.length === 1
            ? 'La imagen ocupa una página, centrada y sin recortes.'
            : `${items.length} imágenes, una por página, en el mismo orden de la lista.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${firstBase}-pdf.zip`,
        stats: [
          { label: 'Imágenes', value: String(items.length) },
          { label: 'Páginas', value: String(items.length) },
          { label: 'Tamaño de página', value: sizeLabel },
          { label: 'Peso final', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: 'El PDF resultante ya es el documento activo. Las imágenes originales no se modifican.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...IMG2PDF_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Crear otro PDF con imágenes" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...IMG2PDF_META} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="panel-head">
            <div>
              <span className="eyebrow">Paso 1</span>
              <h2>Elige tus imágenes</h2>
            </div>
            <span className="count-badge">{items.length} / {MAX_IMAGES}</span>
          </div>

          {items.length === 0 ? (
            <FileDropzone
              onFiles={(files) => void addFiles(files)}
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
              multiple
              disabled={op.busy}
              title="Arrastra tus imágenes aquí"
              hint="JPG, PNG, WebP, GIF o AVIF. Se añaden en este orden; puedes reordenarlas después."
              buttonLabel="Elegir imágenes"
            />
          ) : (
            <>
              <ul className="image-grid">
                {items.map((item, index) => (
                  <li key={item.id} className="image-card">
                    <div className="image-card-thumb">
                      <img src={item.previewUrl} alt={`Vista previa de ${item.name}`} loading="lazy" />
                      <span className="image-card-index">{index + 1}</span>
                    </div>
                    <div className="image-card-copy">
                      <strong title={item.name}>{item.name}</strong>
                      <span>{formatBytes(item.size)}</span>
                    </div>
                    <div className="image-card-actions">
                      <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Mover ${item.name} antes`}>
                        <ArrowUp size={15} />
                      </button>
                      <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(index, 1)} disabled={index === items.length - 1} aria-label={`Mover ${item.name} después`}>
                        <ArrowDown size={15} />
                      </button>
                      <button type="button" className="icon-btn icon-btn-sm icon-btn-danger" onClick={() => removeItem(item.id)} aria-label={`Quitar ${item.name}`}>
                        <X size={15} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="add-more">
                <label className={`btn btn-secondary btn-sm ${items.length >= MAX_IMAGES ? 'is-disabled' : ''}`}>
                  <Plus size={16} aria-hidden="true" />
                  <span>Añadir más imágenes</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
                    multiple
                    className="sr-only"
                    disabled={items.length >= MAX_IMAGES}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      if (files.length > 0) void addFiles(files);
                      event.target.value = '';
                    }}
                  />
                </label>
                <span className="field-hint">La primera imagen será la página 1.</span>
              </div>
            </>
          )}

          <div className="divider" />

          <div className="field">
            <span className="field-label">Tamaño de página</span>
            <div className="segmented" role="radiogroup" aria-label="Tamaño de página del PDF">
              {PAGE_SIZES.map((size) => (
                <label key={size.id} className={`seg-btn ${pageSize === size.id ? 'is-selected' : ''}`} title={size.hint}>
                  <input type="radio" name="pdf-page-size" checked={pageSize === size.id} onChange={() => setPageSize(size.id)} />
                  <span>{size.label}</span>
                </label>
              ))}
            </div>
          </div>

          {pageSize !== 'fit' ? (
            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="img-orientation">Orientación</label>
                <select id="img-orientation" className="select" value={orientation} onChange={(event) => setOrientation(event.target.value as ImagePdfOrientation)}>
                  <option value="auto">Automática según la imagen</option>
                  <option value="portrait">Vertical</option>
                  <option value="landscape">Horizontal</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="img-margin">Márgenes</label>
                <select id="img-margin" className="select" value={margin} onChange={(event) => setMargin(Number(event.target.value))}>
                  {MARGIN_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
            </div>
          ) : null}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Creando el PDF" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} disabled={items.length === 0} icon={<ImagePlus size={18} />} onClick={() => void run()}>
              Crear PDF con {items.length || '…'} {items.length === 1 ? 'imagen' : 'imágenes'}
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <div className="panel tool-side-card">
            <span className="eyebrow">Qué hace</span>
            <h3>Una imagen por página</h3>
            <p>Cada imagen se coloca centrada y escalada para caber en la página elegida, sin recortar nada. En «Tamaño original» la página adopta las proporciones de cada imagen.</p>
            <ul className="check-list">
              <li><Check size={16} aria-hidden="true" /> Puedes mezclar PNG, JPG y WebP.</li>
              <li><Check size={16} aria-hidden="true" /> Las imágenes con fondo transparente se apoyan sobre blanco.</li>
              <li><Check size={16} aria-hidden="true" /> Reordena con las flechas antes de crear el PDF.</li>
            </ul>
          </div>
          <div className="panel tool-side-card">
            <span className="eyebrow">Privacidad</span>
            <h3>Nada sale de tu equipo</h3>
            <p>Las imágenes se leen y se montan en la memoria del navegador. No hay subida ni almacenamiento temporal.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* PDF → texto                                                         */
/* ------------------------------------------------------------------ */

function PdfToTextForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');

  const parsed = useMemo(() => {
    if (scope === 'all') return { indices: allPages(file.pageCount), error: null as string | null };
    try {
      return { indices: parsePageRanges(range, file.pageCount), error: null as string | null };
    } catch (error) {
      return { indices: null as number[] | null, error: error instanceof Error ? error.message : 'Rango no válido.' };
    }
  }, [file.pageCount, range, scope]);

  const run = async () => {
    if (!parsed.indices || parsed.error) {
      op.setError(parsed.error ?? 'Revisa el rango de páginas.');
      return;
    }
    await op.run(async (report) => {
      const selectedCount = scope === 'range' ? parsed.indices!.length : file.pageCount;
      // Si el usuario elige un rango, extraemos solo esas páginas antes de leerlas.
      let sourceBytes = file.bytes;
      if (scope === 'range' && selectedCount !== file.pageCount) {
        sourceBytes = await extractPdfPages(file.bytes, parsed.indices!);
      }
      const text = await pdfToText(sourceBytes, report);
      const outputName = `${fileBaseName(file.name)}.txt`;
      const bytes = new TextEncoder().encode(text);
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      return {
        title: 'Texto extraído',
        description: `${selectedCount} ${selectedCount === 1 ? 'página convertida' : 'páginas convertidas'} en un archivo de texto plano.`,
        files: [{ name: outputName, bytes, mime: 'text/plain;charset=utf-8' }],
        zipName: `${fileBaseName(file.name)}-texto.zip`,
        stats: [
          { label: 'Caracteres', value: text.length.toLocaleString('es-ES') },
          { label: 'Palabras', value: words.toLocaleString('es-ES') },
          { label: 'Peso', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: false,
        preview: { kind: 'text', text },
        note: 'El PDF original no cambia y sigue siendo el documento activo.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...TEXT_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Extraer otras páginas" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...TEXT_META} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <span className="field-label">Páginas que quieres leer</span>
            <div className="segmented segmented-sm" role="radiogroup" aria-label="Páginas a convertir en texto">
              <label className={`seg-btn ${scope === 'all' ? 'is-selected' : ''}`}>
                <input type="radio" name="txt-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
                <span>Todas ({file.pageCount})</span>
              </label>
              <label className={`seg-btn ${scope === 'range' ? 'is-selected' : ''}`}>
                <input type="radio" name="txt-scope" checked={scope === 'range'} onChange={() => setScope('range')} />
                <span>Elegir páginas</span>
              </label>
            </div>
            {scope === 'range' ? (
              <>
                <input
                  className={`input ${parsed.error ? 'has-error' : ''}`}
                  value={range}
                  onChange={(event) => setRange(event.target.value)}
                  placeholder="Ej.: 2-5"
                  aria-label="Páginas a convertir en texto"
                  autoComplete="off"
                />
                <p className={`field-hint ${parsed.error ? 'is-error' : ''}`}>{parsed.error ?? (parsed.indices ? `${parsed.indices.length} páginas seleccionadas.` : '')}</p>
              </>
            ) : null}
          </div>

          <div className="info-banner">
            <Info size={17} aria-hidden="true" />
            <span>Se extrae el texto seleccionable, respetando saltos de línea y párrafos. Las páginas sin texto (por ejemplo, escaneos) se marcan con un aviso en el .txt. Esta herramienta no hace OCR.</span>
          </div>

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Leyendo el texto del PDF" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} icon={<ClipboardType size={18} />} onClick={() => void run()}>
              Extraer texto
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel tool-side-card">
            <span className="eyebrow">Antes de empezar</span>
            <h3>¿El PDF tiene texto?</h3>
            <p>Si puedes seleccionar y copiar frases en tu lector PDF, esta herramienta funcionará. Si es la foto de un documento escaneado, el resultado solo avisará de que no hay texto seleccionable.</p>
            <ul className="check-list">
              <li><Check size={16} aria-hidden="true" /> Salida en UTF-8, compatible con cualquier editor.</li>
              <li><Check size={16} aria-hidden="true" /> Sin límites de copia ni de portapapeles.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function PdfToTextTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <PdfToTextForm key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...TEXT_META} />
      <div className="panel empty-file-panel">
        <FileDropzone onFiles={(files) => void openFirstPdf(files)} disabled={busy} title="Empieza con un PDF" hint="Extraeremos su texto seleccionable a un archivo .txt." />
      </div>
    </div>
  );
}
