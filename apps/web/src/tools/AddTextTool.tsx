import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, GripVertical, Plus, Trash2, Type } from 'lucide-react';
import type { CurrentFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { useDocument } from '../context/DocumentContext';
import { usePdfJs } from '../hooks/usePdfJs';
import { addTextOverlays, type FontFamily, type TextOverlayItem } from '../lib/pdf/engine';
import { buildOutputName, fileBaseName, formatBytes, newId } from '../lib/files';
import {
  ErrorBanner,
  FileContextCard,
  ResultPanel,
  RunProgress,
  ToolHeader,
  useOperation,
  useToolFormKey,
} from './shared';

const ADD_TEXT_META = {
  category: 'Editar',
  title: 'Añadir texto',
  description: 'Coloca textos encima de cualquier página y muévelos arrastrando hasta su sitio.',
  icon: <Type size={26} />,
  tint: 'blue',
} as const;

type FontOption = 'sans' | 'serif' | 'mono';

const FONT_OPTIONS: { value: FontOption; label: string; css: string }[] = [
  { value: 'sans', label: 'Sans (Helvetica)', css: "'Manrope Variable', sans-serif" },
  { value: 'serif', label: 'Serif (Times)', css: "'Newsreader Variable', serif" },
  { value: 'mono', label: 'Mono (Courier)', css: "'JetBrains Mono Variable', monospace" },
];

const TEXT_COLORS = ['#18191B', '#EE1C3C', '#0063B3', '#6B7280', '#FFFFFF'];

interface TextBox {
  id: string;
  pageIndex: number;
  x: number;
  y: number;
  text: string;
  fontSize: number;
  color: string;
  family: FontOption;
}

function AddTextWorkspace({ file }: { file: CurrentFile }) {
  const { replaceFile } = useDocument();
  const op = useOperation();
  const pdfState = usePdfJs(file.bytes);
  const [boxes, setBoxes] = useState<TextBox[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [stageWidth, setStageWidth] = useState(0);
  const [baseWidthPt, setBaseWidthPt] = useState(595.28);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; originX: number; originY: number } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const update = () => setStageWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const pageBoxes = useMemo(() => boxes.filter((box) => box.pageIndex === pageIndex), [boxes, pageIndex]);
  const selected = boxes.find((box) => box.id === selectedId) ?? null;
  const scale = stageWidth > 0 ? stageWidth / Math.max(1, baseWidthPt) : 0;

  const patchBox = useCallback((id: string, patch: Partial<TextBox>) => {
    setBoxes((current) => current.map((box) => (box.id === id ? { ...box, ...patch } : box)));
  }, []);

  const addBox = () => {
    const countOnPage = pageBoxes.length;
    const box: TextBox = {
      id: newId('text'),
      pageIndex,
      x: Math.min(0.62, 0.1 + countOnPage * 0.045),
      y: Math.min(0.84, 0.18 + countOnPage * 0.075),
      text: 'Escribe aquí',
      fontSize: 18,
      color: '#18191B',
      family: 'sans',
    };
    setBoxes((current) => [...current, box]);
    setSelectedId(box.id);
    op.setError(null);
  };

  const removeBox = (id: string) => {
    setBoxes((current) => current.filter((box) => box.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const goToPage = (next: number) => {
    const clamped = Math.max(0, Math.min(file.pageCount - 1, next));
    setPageIndex(clamped);
    const firstOnPage = boxes.find((box) => box.pageIndex === clamped);
    setSelectedId(firstOnPage?.id ?? null);
  };

  const onBoxPointerDown = (event: ReactPointerEvent<HTMLDivElement>, box: TextBox) => {
    event.stopPropagation();
    event.preventDefault();
    setSelectedId(box.id);
    dragRef.current = {
      id: box.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: box.x,
      originY: box.y,
    };
    setDraggingId(box.id);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Algunos navegadores antiguos no admiten captura; el arrastre sigue funcionando.
    }
  };

  const onBoxPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const dx = (event.clientX - drag.startX) / Math.max(1, rect.width);
    const dy = (event.clientY - drag.startY) / Math.max(1, rect.height);
    patchBox(drag.id, {
      x: Math.max(0, Math.min(0.94, drag.originX + dx)),
      y: Math.max(0, Math.min(0.95, drag.originY + dy)),
    });
  };

  const onBoxPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Sin captura activa.
      }
    }
    dragRef.current = null;
    setDraggingId(null);
  };

  const run = async () => {
    if (boxes.length === 0) {
      op.setError('Añade al menos un texto antes de aplicar.');
      return;
    }
    const usable = boxes.filter((box) => box.text.trim().length > 0);
    if (usable.length === 0) {
      op.setError('Escribe el contenido de al menos un texto.');
      return;
    }
    await op.run(async (report) => {
      const items: TextOverlayItem[] = usable.map((box) => ({
        pageIndex: box.pageIndex,
        x: box.x,
        y: box.y,
        text: box.text,
        fontSize: box.fontSize,
        color: box.color,
        family: box.family as FontFamily,
      }));
      const bytes = await addTextOverlays(file.bytes, items);
      const outputName = buildOutputName(file.name, 'con-texto', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      report(1, 1);
      const pagesWithText = new Set(usable.map((box) => box.pageIndex + 1));
      return {
        title: 'Textos añadidos al PDF',
        description: `Se han colocado ${usable.length} ${usable.length === 1 ? 'texto' : 'textos'} en ${pagesWithText.size} ${pagesWithText.size === 1 ? 'página' : 'páginas'}.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Textos', value: String(usable.length) },
          { label: 'Páginas', value: [...pagesWithText].map((n) => n).sort((a, b) => a - b).join(', ') },
          { label: 'Tamaño', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes, pageNumber: usable[0]!.pageIndex + 1 },
        note: 'El texto se dibuja encima del contenido; el resto de la página no se aplana ni se modifica.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...ADD_TEXT_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Añadir más textos" />
      </div>
    );
  }

  return (
    <div className="tool-page">
      <ToolHeader {...ADD_TEXT_META} />

      <div className="text-editor-layout">
        <section className="panel text-stage-panel">
          <div className="text-stage-toolbar">
            <div className="page-nav" aria-label="Navegación entre páginas">
              <button type="button" className="icon-btn" onClick={() => goToPage(pageIndex - 1)} disabled={pageIndex === 0} aria-label="Página anterior">
                <ChevronLeft size={18} />
              </button>
              <span className="page-nav-label">
                Página <strong>{pageIndex + 1}</strong> de {file.pageCount}
              </span>
              <button type="button" className="icon-btn" onClick={() => goToPage(pageIndex + 1)} disabled={pageIndex >= file.pageCount - 1} aria-label="Página siguiente">
                <ChevronRight size={18} />
              </button>
            </div>
            <Button variant="primary" size="sm" icon={<Plus size={16} />} onClick={addBox}>
              Añadir texto
            </Button>
          </div>

          <div className="text-stage-scroll">
            <div
              ref={stageRef}
              className="overlay-stage"
              onClick={() => setSelectedId(null)}
              aria-label={`Página ${pageIndex + 1} del documento`}
            >
              <PdfPageCanvas doc={pdfState.doc} pageNumber={pageIndex + 1} onRendered={(info) => setBaseWidthPt(info.baseWidthPt)} />
              <div className="text-box-layer">
                {pageBoxes.map((box) => (
                  <div
                    key={box.id}
                    className={`text-box ${selectedId === box.id ? 'is-selected' : ''} ${draggingId === box.id ? 'is-dragging' : ''}`}
                    style={{
                      left: `${box.x * 100}%`,
                      top: `${box.y * 100}%`,
                      color: box.color,
                      fontFamily: FONT_OPTIONS.find((option) => option.value === box.family)?.css,
                      fontSize: scale > 0 ? `${box.fontSize * scale}px` : '18px',
                    }}
                    onPointerDown={(event) => onBoxPointerDown(event, box)}
                    onPointerMove={onBoxPointerMove}
                    onPointerUp={onBoxPointerUp}
                    onPointerCancel={onBoxPointerUp}
                    onClick={(event) => event.stopPropagation()}
                    role="button"
                    tabIndex={0}
                    aria-label={`Texto "${box.text}". Arrastra para moverlo.`}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedId(box.id);
                      }
                      if (event.key === 'Delete' || event.key === 'Backspace') {
                        event.preventDefault();
                        removeBox(box.id);
                      }
                    }}
                  >
                    <span className="text-box-grip" aria-hidden="true">
                      <GripVertical size={13} />
                    </span>
                    <span className="text-box-content">{box.text || ' '}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {boxes.length === 0 ? (
            <p className="stage-empty-hint">
              Pulsa <strong>Añadir texto</strong> y arrastra el texto sobre la página. Puedes cambiar el contenido, el tamaño y el color en el panel derecho.
            </p>
          ) : null}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Dibujando textos en el PDF" />

          <div className="form-actions form-actions-between">
            <Button variant="primary" size="lg" loading={op.busy} disabled={boxes.length === 0} icon={<Type size={18} />} onClick={() => void run()}>
              Aplicar textos al PDF
            </Button>
            <span className="form-actions-note">
              {boxes.length} {boxes.length === 1 ? 'texto' : 'textos'} en {new Set(boxes.map((box) => box.pageIndex)).size || 0} {new Set(boxes.map((box) => box.pageIndex)).size === 1 ? 'página' : 'páginas'}
            </span>
          </div>
        </section>

        <aside className="tool-side">
          <FileContextCard file={file} />

          {selected ? (
            <div className="panel tool-side-card inspector-card">
              <div className="inspector-head">
                <div>
                  <span className="eyebrow">Texto seleccionado</span>
                  <h3>Editar contenido</h3>
                </div>
                <button type="button" className="icon-btn icon-btn-danger" onClick={() => removeBox(selected.id)} aria-label="Eliminar texto seleccionado">
                  <Trash2 size={17} />
                </button>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="box-text">Contenido</label>
                <input
                  id="box-text"
                  className="input"
                  value={selected.text}
                  onChange={(event) => patchBox(selected.id, { text: event.target.value })}
                  placeholder="Escribe tu texto"
                  maxLength={240}
                  autoComplete="off"
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="box-family">Tipografía</label>
                <select
                  id="box-family"
                  className="select"
                  value={selected.family}
                  onChange={(event) => patchBox(selected.id, { family: event.target.value as FontOption })}
                >
                  {FONT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="box-size">
                  Tamaño <span className="field-value">{selected.fontSize} pt</span>
                </label>
                <input
                  id="box-size"
                  type="range"
                  min={8}
                  max={96}
                  step={1}
                  className="range"
                  value={selected.fontSize}
                  onChange={(event) => patchBox(selected.id, { fontSize: Number(event.target.value) })}
                />
              </div>
              <div className="field">
                <span className="field-label">Color</span>
                <div className="swatches" role="group" aria-label="Color del texto">
                  {TEXT_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className={`swatch ${selected.color.toLowerCase() === hex.toLowerCase() ? 'is-selected' : ''} ${hex === '#FFFFFF' ? 'swatch-light' : ''}`}
                      style={{ backgroundColor: hex }}
                      onClick={() => patchBox(selected.id, { color: hex })}
                      aria-label={hex === '#FFFFFF' ? 'Blanco' : `Color ${hex}`}
                      aria-pressed={selected.color.toLowerCase() === hex.toLowerCase()}
                    />
                  ))}
                  <input
                    type="color"
                    className="swatch-color"
                    value={selected.color}
                    onChange={(event) => patchBox(selected.id, { color: event.target.value })}
                    aria-label="Color personalizado"
                  />
                </div>
              </div>
              <p className="field-hint">Arrastra el texto sobre la página para colocarlo. Pulsa Supr para eliminarlo.</p>
            </div>
          ) : (
            <div className="panel tool-side-card">
              <span className="eyebrow">Cómo se usa</span>
              <h3>Coloca y arrastra</h3>
              <ol className="step-list">
                <li><span>1</span> Pulsa <strong>Añadir texto</strong> para crear un cuadro en la página actual.</li>
                <li><span>2</span> Arrástralo a su sitio y edítalo en este panel.</li>
                <li><span>3</span> Cambia de página con las flechas para añadir más.</li>
                <li><span>4</span> Aplica los cambios para descargar el PDF.</li>
              </ol>
            </div>
          )}

          {boxes.length > 0 ? (
            <div className="panel tool-side-card">
              <span className="eyebrow">En este documento</span>
              <h3>{boxes.length} {boxes.length === 1 ? 'cuadro de texto' : 'cuadros de texto'}</h3>
              <ul className="box-list">
                {boxes.map((box) => (
                  <li key={box.id}>
                    <button
                      type="button"
                      className={`box-list-item ${selectedId === box.id ? 'is-selected' : ''}`}
                      onClick={() => {
                        setPageIndex(box.pageIndex);
                        setSelectedId(box.id);
                      }}
                    >
                      <span className="box-list-page">Pág. {box.pageIndex + 1}</span>
                      <span className="box-list-text">{box.text || '(vacío)'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

export function AddTextTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <AddTextWorkspace key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...ADD_TEXT_META} />
      <div className="panel empty-file-panel">
        <FileDropzone
          onFiles={(files) => void openFirstPdf(files)}
          disabled={busy}
          title="Empieza con un PDF"
          hint="Podrás colocar textos encima de cualquier página y moverlos con el ratón."
        />
      </div>
    </div>
  );
}
