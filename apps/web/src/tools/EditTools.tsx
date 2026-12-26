import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  FileText,
  Info,
  ListOrdered,
  Palette,
  Save,
  Stamp,
} from 'lucide-react';
import type { CurrentFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { useDocument } from '../context/DocumentContext';
import { usePdfJs } from '../hooks/usePdfJs';
import {
  addPageNumbers,
  addWatermark,
  getPdfMetadata,
  updatePdfMetadata,
  type PageNumberPosition,
  type PageNumberTemplate,
  type PdfMetadata,
  type WatermarkLayout,
} from '../lib/pdf/engine';
import { buildOutputName, fileBaseName, formatBytes } from '../lib/files';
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

const WATERMARK_META = {
  category: 'Editar',
  title: 'Marca de agua',
  description: 'Estampa un texto con opacidad, ángulo, color y mosaico repetido.',
  icon: <Stamp size={26} />,
  tint: 'orange',
} as const;

const NUMBERS_META = {
  category: 'Editar',
  title: 'Numerar páginas',
  description: 'Añade folios con el formato, la posición y el tamaño que necesites.',
  icon: <ListOrdered size={26} />,
  tint: 'gold',
} as const;

const METADATA_META = {
  category: 'Editar',
  title: 'Metadatos',
  description: 'Corrige título, autor, asunto, palabras clave y programa creador.',
  icon: <FileText size={26} />,
  tint: 'teal',
} as const;

type FontFamilyOption = 'sans' | 'serif' | 'mono';

const FONT_OPTIONS: { value: FontFamilyOption; label: string; preview: string }[] = [
  { value: 'sans', label: 'Sans (Helvetica)', preview: "'Manrope Variable', sans-serif" },
  { value: 'serif', label: 'Serif (Times)', preview: "'Newsreader Variable', serif" },
  { value: 'mono', label: 'Mono (Courier)', preview: "'JetBrains Mono Variable', monospace" },
];

const COLOR_SWATCHES = [
  { hex: '#18191B', name: 'Tinta' },
  { hex: '#EE1C3C', name: 'Rojo' },
  { hex: '#0063B3', name: 'Azul' },
  { hex: '#6B7280', name: 'Gris' },
];

function cssFontFor(family: FontFamilyOption): string {
  return FONT_OPTIONS.find((option) => option.value === family)?.preview ?? FONT_OPTIONS[0]!.preview;
}

function ColorField({ value, onChange, id }: { value: string; onChange: (value: string) => void; id: string }) {
  return (
    <div className="color-field">
      <div className="swatches" role="group" aria-label="Colores rápidos">
        {COLOR_SWATCHES.map((swatch) => (
          <button
            key={swatch.hex}
            type="button"
            className={`swatch ${value.toLowerCase() === swatch.hex.toLowerCase() ? 'is-selected' : ''}`}
            style={{ backgroundColor: swatch.hex }}
            onClick={() => onChange(swatch.hex)}
            aria-label={`Color ${swatch.name}`}
            aria-pressed={value.toLowerCase() === swatch.hex.toLowerCase()}
            title={swatch.name}
          >
            {value.toLowerCase() === swatch.hex.toLowerCase() ? <Check size={14} aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
      <label className="color-custom" htmlFor={id}>
        <Palette size={15} aria-hidden="true" />
        <span>Otro</span>
        <input id={id} type="color" value={value} onChange={(event) => onChange(event.target.value)} aria-label="Color personalizado" />
        <code>{value.toUpperCase()}</code>
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Marca de agua                                                       */
/* ------------------------------------------------------------------ */

function WatermarkStage({
  file,
  text,
  layout,
  family,
  fontSize,
  color,
  opacity,
}: {
  file: CurrentFile;
  text: string;
  layout: WatermarkLayout;
  family: FontFamilyOption;
  fontSize: number;
  color: string;
  opacity: number;
}) {
  const state = usePdfJs(file.bytes);
  const [baseWidth, setBaseWidth] = useState(595.28);
  const label = text.trim() || 'CONFIDENCIAL';
  const sizeCqw = (fontSize / Math.max(1, baseWidth)) * 100;
  const fontFamily = cssFontFor(family);

  return (
    <div className="live-stage" aria-label="Vista previa aproximada de la marca de agua" role="img">
      <PdfPageCanvas doc={state.doc} pageNumber={1} onRendered={(info) => setBaseWidth(info.baseWidthPt)} />
      <div className="live-overlay" aria-hidden="true">
        {layout === 'center' ? (
          <span
            className="wm-center"
            style={{ fontSize: `${sizeCqw}cqw`, color, opacity, fontFamily, fontWeight: 800, letterSpacing: '-0.02em' }}
          >
            {label}
          </span>
        ) : null}
        {layout === 'diagonal' ? (
          <div className="wm-diagonal-wrap">
            <span
              style={{
                fontSize: `${sizeCqw}cqw`,
                color,
                opacity,
                fontFamily,
                fontWeight: 800,
                transform: 'rotate(-35deg)',
                whiteSpace: 'nowrap',
              }}
            >
              {label}
            </span>
          </div>
        ) : null}
        {layout === 'tile' ? (
          <div className="wm-tile-wrap">
            <div
              className="wm-tile"
              style={{
                color,
                opacity,
                fontFamily,
                fontWeight: 800,
                fontSize: `${sizeCqw * 0.52}cqw`,
              }}
            >
              {Array.from({ length: 36 }).map((_, index) => (
                <span key={index}>{label}</span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function WatermarkForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [text, setText] = useState('');
  const [layout, setLayout] = useState<WatermarkLayout>('diagonal');
  const [family, setFamily] = useState<FontFamilyOption>('sans');
  const [fontSize, setFontSize] = useState(64);
  const [color, setColor] = useState('#EE1C3C');
  const [opacity, setOpacity] = useState(18);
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
    if (!text.trim()) {
      op.setError('Escribe el texto de la marca de agua o elige una sugerencia.');
      return;
    }
    if (!parsed.indices || parsed.error) {
      op.setError(parsed.error ?? 'Revisa las páginas seleccionadas.');
      return;
    }
    await op.run(async (report) => {
      const bytes = await addWatermark(
        file.bytes,
        {
          text,
          pageIndices: parsed.indices!,
          layout,
          family,
          fontSize,
          color,
          opacity: opacity / 100,
        },
        report,
      );
      const outputName = buildOutputName(file.name, 'marca-de-agua', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      const layoutLabel = layout === 'center' ? 'Centrada' : layout === 'diagonal' ? 'Diagonal' : 'Mosaico';
      return {
        title: 'Marca de agua añadida',
        description: `El texto «${text.trim().slice(0, 48)}${text.trim().length > 48 ? '…' : ''}» aparece en ${parsed.indices!.length} ${parsed.indices!.length === 1 ? 'página' : 'páginas'} con una opacidad del ${opacity} %.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Páginas', value: String(parsed.indices!.length) },
          { label: 'Disposición', value: layoutLabel },
          { label: 'Opacidad', value: `${opacity} %` },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: 'La marca se dibuja encima del contenido; el texto original del PDF sigue debajo, intacto.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...WATERMARK_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Cambiar la marca de agua" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...WATERMARK_META} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <label className="field-label" htmlFor="wm-text">Texto de la marca</label>
            <input
              id="wm-text"
              className="input"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="CONFIDENCIAL"
              maxLength={80}
              autoComplete="off"
            />
            <div className="suggestions" aria-label="Sugerencias de texto">
              {['CONFIDENCIAL', 'BORRADOR', 'COPIA'].map((suggestion) => (
                <button key={suggestion} type="button" className="chip-btn" onClick={() => setText(suggestion)}>
                  {suggestion}
                </button>
              ))}
            </div>
            <p className="field-hint">Las fuentes estándar PDF no admiten emojis; si escribes alguno se sustituirá por «?».</p>
          </div>

          <div className="field">
            <span className="field-label">Disposición</span>
            <div className="segmented" role="radiogroup" aria-label="Disposición de la marca de agua">
              {(
                [
                  { id: 'center', label: 'Centrada' },
                  { id: 'diagonal', label: 'Diagonal' },
                  { id: 'tile', label: 'Mosaico' },
                ] as { id: WatermarkLayout; label: string }[]
              ).map((option) => (
                <label key={option.id} className={`seg-btn ${layout === option.id ? 'is-selected' : ''}`}>
                  <input type="radio" name="wm-layout" checked={layout === option.id} onChange={() => setLayout(option.id)} />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="wm-family">Tipografía</label>
              <select id="wm-family" className="select" value={family} onChange={(event) => setFamily(event.target.value as FontFamilyOption)}>
                {FONT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wm-size">
                Tamaño <span className="field-value">{fontSize} pt</span>
              </label>
              <input id="wm-size" type="range" min={16} max={140} step={2} value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} className="range" />
              <p className="field-hint">Se reduce solo si no cabe en la página.</p>
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="wm-opacity">
              Opacidad <span className="field-value">{opacity} %</span>
            </label>
            <input id="wm-opacity" type="range" min={5} max={70} step={1} value={opacity} onChange={(event) => setOpacity(Number(event.target.value))} className="range" />
          </div>

          <div className="field">
            <span className="field-label">Color</span>
            <ColorField id="wm-color" value={color} onChange={setColor} />
          </div>

          <div className="field">
            <span className="field-label">Páginas</span>
            <div className="segmented segmented-sm" role="radiogroup" aria-label="Páginas donde aplicar">
              <label className={`seg-btn ${scope === 'all' ? 'is-selected' : ''}`}>
                <input type="radio" name="wm-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
                <span>Todas ({file.pageCount})</span>
              </label>
              <label className={`seg-btn ${scope === 'range' ? 'is-selected' : ''}`}>
                <input type="radio" name="wm-scope" checked={scope === 'range'} onChange={() => setScope('range')} />
                <span>Elegir páginas</span>
              </label>
            </div>
            {scope === 'range' ? (
              <>
                <input
                  className={`input ${parsed.error ? 'has-error' : ''}`}
                  value={range}
                  onChange={(event) => setRange(event.target.value)}
                  placeholder="Ej.: 1-3, 5"
                  aria-label="Páginas donde aplicar la marca de agua"
                  autoComplete="off"
                />
                <p className={`field-hint ${parsed.error ? 'is-error' : ''}`}>
                  {parsed.error ?? (parsed.indices ? `${parsed.indices.length} ${parsed.indices.length === 1 ? 'página seleccionada' : 'páginas seleccionadas'}.` : '')}
                </p>
              </>
            ) : null}
          </div>

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Estampando la marca de agua" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} icon={<Stamp size={18} />} onClick={() => void run()}>
              Añadir marca de agua
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel preview-card">
            <div className="preview-card-head">
              <span className="eyebrow">Vista aproximada</span>
              <span className="preview-live"><i aria-hidden="true" /> Página 1</span>
            </div>
            <WatermarkStage file={file} text={text} layout={layout} family={family} fontSize={fontSize} color={color} opacity={opacity / 100} />
            <p className="field-hint">La vista previa es orientativa. Al aplicar se dibuja sobre el PDF real.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function WatermarkTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <WatermarkForm key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...WATERMARK_META} />
      <div className="panel empty-file-panel">
        <FileDropzone
          onFiles={(files) => void openFirstPdf(files)}
          disabled={busy}
          title="Empieza con un PDF"
          hint="Después podrás diseñar la marca de agua con vista previa."
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Numerar páginas                                                     */
/* ------------------------------------------------------------------ */

const POSITION_LABELS: Record<PageNumberPosition, string> = {
  'top-left': 'Arriba a la izquierda',
  'top-center': 'Arriba en el centro',
  'top-right': 'Arriba a la derecha',
  'bottom-left': 'Abajo a la izquierda',
  'bottom-center': 'Abajo en el centro',
  'bottom-right': 'Abajo a la derecha',
};

const POSITIONS: PageNumberPosition[] = [
  'top-left',
  'top-center',
  'top-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

function buildPageLabel(template: PageNumberTemplate, custom: string, n: number, total: number): string {
  let pattern = '{n}';
  if (template === 'n-de-total') pattern = '{n} de {total}';
  else if (template === 'pagina-n-de-total') pattern = 'Página {n} de {total}';
  else if (template === 'custom') pattern = custom.trim() || '{n}';
  return pattern.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total));
}

function NumbersPreview({
  file,
  label,
  position,
  fontSize,
  family,
  color,
}: {
  file: CurrentFile;
  label: string;
  position: PageNumberPosition;
  fontSize: number;
  family: FontFamilyOption;
  color: string;
}) {
  const state = usePdfJs(file.bytes);
  const [baseWidth, setBaseWidth] = useState(595.28);
  const sizeCqw = Math.max(2.2, (fontSize / Math.max(1, baseWidth)) * 100);
  return (
    <div className="live-stage" role="img" aria-label={`Vista aproximada: ${label} en ${POSITION_LABELS[position].toLowerCase()}`}>
      <PdfPageCanvas doc={state.doc} pageNumber={1} onRendered={(info) => setBaseWidth(info.baseWidthPt)} />
      <div className="live-overlay" aria-hidden="true">
        <span
          className={`num-preview pos-${position}`}
          style={{ fontSize: `${sizeCqw}cqw`, color, fontFamily: cssFontFor(family), fontWeight: family === 'sans' ? 600 : 500 }}
        >
          {label}
        </span>
      </div>
    </div>
  );
}

function PageNumbersForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [template, setTemplate] = useState<PageNumberTemplate>('pagina-n-de-total');
  const [custom, setCustom] = useState('Folio {n} / {total}');
  const [position, setPosition] = useState<PageNumberPosition>('bottom-center');
  const [startNumber, setStartNumber] = useState('1');
  const [fontSize, setFontSize] = useState(10);
  const [margin, setMargin] = useState(28);
  const [color, setColor] = useState('#18191B');
  const [family, setFamily] = useState<FontFamilyOption>('sans');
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

  const start = Math.max(0, Math.floor(Number(startNumber) || 0));
  const targetCount = parsed.indices?.length ?? 0;
  const total = start + Math.max(1, targetCount) - 1;
  const previewLabel = buildPageLabel(template, custom, start, total);

  const run = async () => {
    if (!parsed.indices || parsed.error) {
      op.setError(parsed.error ?? 'Revisa las páginas seleccionadas.');
      return;
    }
    if (start < 1) {
      op.setError('El primer número debe ser 1 o mayor.');
      return;
    }
    if (template === 'custom' && !custom.includes('{n}')) {
      op.setError('La plantilla personalizada debe incluir {n}. También puedes usar {total}.');
      return;
    }
    await op.run(async (report) => {
      const bytes = await addPageNumbers(
        file.bytes,
        {
          pageIndices: parsed.indices!,
          template,
          customTemplate: custom,
          position,
          startNumber: start,
          fontSize,
          margin,
          color,
          family,
        },
        report,
      );
      const outputName = buildOutputName(file.name, 'numerado', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      return {
        title: 'Páginas numeradas',
        description: `Se han añadido folios a ${parsed.indices!.length} ${parsed.indices!.length === 1 ? 'página' : 'páginas'}, empezando por el ${start}.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Páginas numeradas', value: String(parsed.indices!.length) },
          { label: 'Desde', value: String(start) },
          { label: 'Posición', value: POSITION_LABELS[position] },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: 'Los números se dibujan como texto vectorial nítido, con la fuente estándar PDF elegida.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...NUMBERS_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Cambiar numeración" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...NUMBERS_META} />
      <div className="tool-grid">
        <section className="panel tool-form">
          <div className="field">
            <label className="field-label" htmlFor="num-template">Formato</label>
            <select id="num-template" className="select" value={template} onChange={(event) => setTemplate(event.target.value as PageNumberTemplate)}>
              <option value="n">Solo el número (1)</option>
              <option value="n-de-total">Número y total (1 de 8)</option>
              <option value="pagina-n-de-total">Página X de Y (Página 1 de 8)</option>
              <option value="custom">Plantilla personalizada…</option>
            </select>
            {template === 'custom' ? (
              <>
                <input
                  className="input"
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                  placeholder="Folio {n} / {total}"
                  aria-label="Plantilla personalizada"
                  autoComplete="off"
                />
                <p className="field-hint">
                  Usa <code>{'{n}'}</code> para el número actual y <code>{'{total}'}</code> para el último. Ejemplo: <code>Folio {start} de {total}</code>.
                </p>
              </>
            ) : null}
          </div>

          <div className="field">
            <span className="field-label">Posición en la página</span>
            <div className="position-grid" role="radiogroup" aria-label="Posición del número">
              {POSITIONS.map((value) => (
                <label key={value} className={`position-btn pos-${value} ${position === value ? 'is-selected' : ''}`} title={POSITION_LABELS[value]}>
                  <input type="radio" name="num-position" checked={position === value} onChange={() => setPosition(value)} />
                  <span className="sr-only">{POSITION_LABELS[value]}</span>
                  <i aria-hidden="true" />
                </label>
              ))}
            </div>
            <p className="field-hint">{POSITION_LABELS[position]}.</p>
          </div>

          <div className="field-row field-row-3">
            <div className="field">
              <label className="field-label" htmlFor="num-start">Empieza en</label>
              <input id="num-start" type="number" min={1} max={9999} className="input" value={startNumber} onChange={(event) => setStartNumber(event.target.value)} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="num-size">Tamaño (pt)</label>
              <input id="num-size" type="number" min={6} max={48} className="input" value={fontSize} onChange={(event) => setFontSize(Math.max(6, Math.min(48, Number(event.target.value) || 10)))} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="num-margin">Margen (pt)</label>
              <input id="num-margin" type="number" min={8} max={120} className="input" value={margin} onChange={(event) => setMargin(Math.max(8, Math.min(120, Number(event.target.value) || 28)))} />
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="num-family">Tipografía</label>
              <select id="num-family" className="select" value={family} onChange={(event) => setFamily(event.target.value as FontFamilyOption)}>
                {FONT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <span className="field-label">Color</span>
              <ColorField id="num-color" value={color} onChange={setColor} />
            </div>
          </div>

          <div className="field">
            <span className="field-label">Páginas</span>
            <div className="segmented segmented-sm" role="radiogroup" aria-label="Páginas que se numeran">
              <label className={`seg-btn ${scope === 'all' ? 'is-selected' : ''}`}>
                <input type="radio" name="num-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
                <span>Todas ({file.pageCount})</span>
              </label>
              <label className={`seg-btn ${scope === 'range' ? 'is-selected' : ''}`}>
                <input type="radio" name="num-scope" checked={scope === 'range'} onChange={() => setScope('range')} />
                <span>Elegir páginas</span>
              </label>
            </div>
            {scope === 'range' ? (
              <>
                <input
                  className={`input ${parsed.error ? 'has-error' : ''}`}
                  value={range}
                  onChange={(event) => setRange(event.target.value)}
                  placeholder="Ej.: 2-10"
                  aria-label="Páginas que se numeran"
                  autoComplete="off"
                />
                <p className={`field-hint ${parsed.error ? 'is-error' : ''}`}>{parsed.error ?? (parsed.indices ? `${parsed.indices.length} páginas seleccionadas.` : '')}</p>
              </>
            ) : null}
          </div>

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Numerando páginas" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} icon={<ListOrdered size={18} />} onClick={() => void run()}>
              Añadir numeración
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel preview-card">
            <div className="preview-card-head">
              <span className="eyebrow">Vista aproximada</span>
              <span className="preview-live"><i aria-hidden="true" /> Página 1</span>
            </div>
            <NumbersPreview file={file} label={previewLabel} position={position} fontSize={fontSize} family={family} color={color} />
            <p className="field-hint">El margen real se aplica en puntos PDF (1 pt ≈ 0,35 mm).</p>
          </div>
          <div className="panel tool-side-card">
            <span className="eyebrow">Ejemplo</span>
            <h3>Qué se dibujará</h3>
            <p className="code-sample">{previewLabel}</p>
            {scope === 'range' ? <p>El contador empieza en {start} para la primera página del rango elegido.</p> : null}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function PageNumbersTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <PageNumbersForm key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...NUMBERS_META} />
      <div className="panel empty-file-panel">
        <FileDropzone onFiles={(files) => void openFirstPdf(files)} disabled={busy} title="Empieza con un PDF" hint="Podrás elegir formato, posición y tipografía." />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Metadatos                                                           */
/* ------------------------------------------------------------------ */

const EMPTY_METADATA: PdfMetadata = { title: '', author: '', subject: '', keywords: '', creator: '', producer: '' };

function MetadataForm({ file }: { file: CurrentFile }) {
  const { replaceFile, openFile } = useDocument();
  const op = useOperation();
  const [metadata, setMetadata] = useState<PdfMetadata>(EMPTY_METADATA);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getPdfMetadata(file.bytes)
      .then((current) => {
        if (active) {
          setMetadata(current);
          setLoadError(null);
        }
      })
      .catch(() => {
        if (active) setLoadError('No se pudieron leer los metadatos actuales. Puedes rellenarlos igualmente.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [file.bytes]);

  const update = (field: keyof PdfMetadata, value: string) => setMetadata((current) => ({ ...current, [field]: value }));

  const run = async () => {
    if (!metadata.title.trim() && !metadata.author.trim() && !metadata.subject.trim() && !metadata.keywords.trim()) {
      op.setError('Rellena al menos un campo (título, autor, asunto o palabras clave).');
      return;
    }
    await op.run(async (report) => {
      const bytes = await updatePdfMetadata(file.bytes, metadata);
      const outputName = buildOutputName(file.name, 'metadatos', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      report(1, 1);
      return {
        title: 'Metadatos actualizados',
        description: 'Los datos del documento ya están escritos en el PDF. Los lectores compatibles los mostrarán en sus propiedades.',
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Título', value: metadata.title.trim() || '—' },
          { label: 'Autor', value: metadata.author.trim() || '—' },
          { label: 'Palabras clave', value: metadata.keywords.trim() || '—' },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes },
        note: 'El contenido y las páginas no se han modificado.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...METADATA_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Editar otros metadatos" />
      </div>
    );
  }

  const fields: { key: keyof PdfMetadata; label: string; placeholder: string; hint?: string; full?: boolean }[] = [
    { key: 'title', label: 'Título', placeholder: 'Informe trimestral 2026', full: true },
    { key: 'author', label: 'Autor o empresa', placeholder: 'Nombre y apellidos', full: true },
    { key: 'subject', label: 'Asunto', placeholder: 'Resumen del contenido', full: true },
    { key: 'keywords', label: 'Palabras clave', placeholder: 'informe, finanzas, 2026', hint: 'Sepáralas con comas.', full: true },
    { key: 'creator', label: 'Programa creador', placeholder: 'GDO PDF' },
    { key: 'producer', label: 'Productor', placeholder: 'GDO PDF 1.0.0' },
  ];

  return (
    <div className="tool-page">
      <ToolHeader {...METADATA_META} />
      <div className="tool-grid">
        <section className="panel tool-form">
          {loading ? (
            <div className="form-skeleton" aria-hidden="true">
              <span /><span /><span /><span />
            </div>
          ) : (
            <div className="field-grid">
              {fields.map((field) => (
                <div key={field.key} className={`field ${field.full ? 'field-full' : ''}`}>
                  <label className="field-label" htmlFor={`meta-${field.key}`}>{field.label}</label>
                  <input
                    id={`meta-${field.key}`}
                    className="input"
                    value={metadata[field.key]}
                    onChange={(event) => update(field.key, event.target.value)}
                    placeholder={field.placeholder}
                    autoComplete="off"
                    maxLength={field.key === 'keywords' ? 400 : 240}
                  />
                  {field.hint ? <p className="field-hint">{field.hint}</p> : null}
                </div>
              ))}
            </div>
          )}
          {loadError ? <div className="info-banner"><Info size={17} aria-hidden="true" /><span>{loadError}</span></div> : null}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Guardando metadatos" />

          <div className="form-actions">
            <Button variant="primary" size="lg" loading={op.busy} disabled={loading} icon={<Save size={18} />} onClick={() => void run()}>
              Guardar metadatos
            </Button>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} onReplace={(next) => void openFile(next, { silent: true })} />
          <div className="panel tool-side-card">
            <span className="eyebrow">Dónde se ven</span>
            <h3>Propiedades del documento</h3>
            <p>Los metadatos son invisibles en la página, pero aparecen en «Propiedades» o «Información del documento» de la mayoría de lectores PDF, y algunos buscadores los usan para indexar.</p>
            <ul className="check-list">
              <li><Check size={16} aria-hidden="true" /> Se escriben en el diccionario Info del PDF.</li>
              <li><Check size={16} aria-hidden="true" /> Admiten acentos y caracteres internacionales.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function MetadataTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <MetadataForm key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...METADATA_META} />
      <div className="panel empty-file-panel">
        <FileDropzone onFiles={(files) => void openFirstPdf(files)} disabled={busy} title="Empieza con un PDF" hint="Leeremos sus metadatos actuales para que solo tengas que corregirlos." />
      </div>
    </div>
  );
}
