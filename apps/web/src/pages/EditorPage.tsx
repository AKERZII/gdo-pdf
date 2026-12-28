import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Check,
  CheckCheck,
  Copy,
  Download,
  FilePlus2,
  GripVertical,
  LayoutGrid,
  LoaderCircle,
  Plus,
  Printer,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { GdoLogo } from '../components/Brand';
import { useDocument } from '../context/DocumentContext';
import { useEditor, type EditorPageItem } from '../context/EditorContext';
import { useToast } from '../context/ToastContext';
import { formatBytes, isPdfFile, readFileBytes } from '../lib/files';
import { printOutputFiles } from '../lib/print';

function BlankThumb({ rotation }: { rotation: number }) {
  const landscape = rotation % 180 !== 0;
  return (
    <div className="blank-thumb" style={{ aspectRatio: landscape ? '297 / 210' : '210 / 297' }}>
      <GdoLogo height={18} />
      <span>Página en blanco</span>
    </div>
  );
}

interface PageCardProps {
  page: EditorPageItem;
  index: number;
  selected: boolean;
  jsDoc: ReturnType<typeof useEditor>['jsDocs'][string] | undefined;
  onToggle: (id: string) => void;
  onRotate: (id: string, delta: number) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}

function SortablePageCard({ page, index, selected, jsDoc, onToggle, onRotate, onDuplicate, onRemove }: PageCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 5 : undefined,
  };
  const pageNumber = index + 1;

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={`page-card ${selected ? 'is-selected' : ''} ${isDragging ? 'is-dragging' : ''}`}
      data-page-id={page.id}
    >
      <div className="page-card-top">
        <button
          type="button"
          className="page-check"
          onClick={() => onToggle(page.id)}
          aria-pressed={selected}
          aria-label={selected ? `Deseleccionar página ${pageNumber}` : `Seleccionar página ${pageNumber}`}
        >
          {selected ? <Check size={13} strokeWidth={3} aria-hidden="true" /> : null}
        </button>
        <span className="page-card-label">
          Página <strong>{pageNumber}</strong>
        </span>
        <button
          type="button"
          className="page-drag"
          {...attributes}
          {...listeners}
          aria-label={`Mover página ${pageNumber}. Arrastra o usa las flechas del teclado.`}
          title="Arrastra para reordenar"
        >
          <GripVertical size={17} aria-hidden="true" />
        </button>
      </div>

      <button
        type="button"
        className="page-thumb"
        onClick={() => onToggle(page.id)}
        aria-label={`${selected ? 'Deseleccionar' : 'Seleccionar'} página ${pageNumber}`}
        aria-pressed={selected}
      >
        {page.sourceId === null ? (
          <BlankThumb rotation={page.extraRotation} />
        ) : jsDoc ? (
          <PdfPageCanvas doc={jsDoc} pageNumber={page.sourceIndex + 1} extraRotation={page.extraRotation} lazy />
        ) : (
          <span className="thumb-missing">
            <LayoutGrid size={24} aria-hidden="true" />
            Sin vista previa
          </span>
        )}
      </button>

      {page.extraRotation !== 0 ? (
        <span className="page-rotation-tag" title={`Giro aplicado: ${page.extraRotation}°`}>
          <RotateCw size={11} aria-hidden="true" /> {page.extraRotation}°
        </span>
      ) : null}

      <div className="page-card-actions" role="group" aria-label={`Acciones de la página ${pageNumber}`}>
        <button type="button" className="page-action" onClick={() => onRotate(page.id, -90)} aria-label={`Girar página ${pageNumber} a la izquierda`} title="Girar a la izquierda">
          <RotateCcw size={15} aria-hidden="true" />
        </button>
        <button type="button" className="page-action" onClick={() => onRotate(page.id, 90)} aria-label={`Girar página ${pageNumber} a la derecha`} title="Girar a la derecha">
          <RotateCw size={15} aria-hidden="true" />
        </button>
        <button type="button" className="page-action" onClick={() => onDuplicate(page.id)} aria-label={`Duplicar página ${pageNumber}`} title="Duplicar">
          <Copy size={15} aria-hidden="true" />
        </button>
        <button type="button" className="page-action page-action-danger" onClick={() => onRemove(page.id)} aria-label={`Eliminar página ${pageNumber}`} title="Eliminar">
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}

function EditorWorkspace() {
  const { file, openFirstPdf, replaceFile } = useDocument();
  const {
    pages,
    selectedIds,
    isDirty,
    isApplying,
    canUndo,
    canRedo,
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
  } = useEditor();
  const { notify } = useToast();
  const navigate = useNavigate();
  const addInputRef = useRef<HTMLInputElement>(null);
  const [addingPdf, setAddingPdf] = useState(false);
  const [printing, setPrinting] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const selected = pages.filter((page) => selectedIds.has(page.id));
  const selectedCount = selected.length;
  const allSelected = pages.length > 0 && selectedCount === pages.length;
  const targetIds = selected.map((page) => page.id);
  const hasSelection = selectedCount > 0;
  const blankCount = pages.filter((page) => page.sourceId === null).length;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [redo, undo]);

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) movePage(String(active.id), String(over.id));
  };

  const handleAddPdf = async (selectedFiles: File[]) => {
    const candidate = selectedFiles.find(isPdfFile);
    if (!candidate) {
      notify({ title: 'Formato no compatible', description: 'Elige un archivo PDF para añadirlo al documento.', variant: 'error' });
      return;
    }
    setAddingPdf(true);
    try {
      const bytes = await readFileBytes(candidate);
      const added = await addPdf(bytes, candidate.name);
      notify({
        title: `${added} ${added === 1 ? 'página añadida' : 'páginas añadidas'}`,
        description: `«${candidate.name}» se ha incorporado al final del documento.`,
        variant: 'success',
      });
    } catch (error) {
      notify({
        title: 'No se pudo añadir el PDF',
        description: error instanceof Error ? error.message : 'El archivo no es un PDF válido.',
        variant: 'error',
      });
    } finally {
      setAddingPdf(false);
    }
  };

  const handleDownload = async () => {
    await applyChanges({ download: true });
  };

  const handlePrint = async () => {
    if (!file) return;
    setPrinting(true);
    try {
      const bytes = await applyChanges({ silent: true });
      if (!bytes) return;
      await printOutputFiles([{ name: file.name, bytes, mime: 'application/pdf' }]);
    } catch (error) {
      notify({
        title: 'No se pudo imprimir',
        description: error instanceof Error ? error.message : 'Inténtalo de nuevo.',
        variant: 'error',
      });
    } finally {
      setPrinting(false);
    }
  };

  if (!file) return null;

  return (
    <div className="editor-page">
      <header className="editor-head">
        <div className="editor-head-copy">
          <span className="eyebrow">Editor de páginas</span>
          <h1>Organiza tu documento</h1>
          <p>
            <strong>{file.name}</strong> · {pages.length} {pages.length === 1 ? 'página' : 'páginas'}. Arrastra desde el asa para cambiar el orden; selecciona varias tarjetas para actuar en bloque.
          </p>
        </div>
        <div className="editor-head-actions">
          <div className="editor-apply-state">
            {isDirty ? (
              <span className="dirty-pill">
                <i aria-hidden="true" /> Cambios sin aplicar
              </span>
            ) : (
              <span className="clean-pill">
                <Check size={14} aria-hidden="true" /> Todo aplicado
              </span>
            )}
          </div>
          <Button
            variant="secondary"
            size="md"
            loading={isApplying}
            disabled={!isDirty}
            icon={<Save size={17} />}
            onClick={() => void applyChanges()}
          >
            Aplicar cambios
          </Button>
          <Button variant="secondary" size="md" loading={printing} icon={<Printer size={17} />} onClick={() => void handlePrint()}>
            Imprimir
          </Button>
          <Button variant="primary" size="md" loading={isApplying} icon={<Download size={17} />} onClick={() => void handleDownload()}>
            Descargar PDF
          </Button>
        </div>
      </header>

      <div className="editor-layout">
        <section className="editor-board" aria-label="Páginas del documento">
          <div className="panel editor-toolbar">
            <div className="editor-toolbar-group">
              <button
                type="button"
                className={`select-all ${allSelected ? 'is-active' : ''}`}
                onClick={() => (allSelected ? clearSelection() : selectAll())}
                aria-pressed={allSelected}
              >
                <span className="select-all-box" aria-hidden="true">
                  {allSelected ? <Check size={12} strokeWidth={3} /> : selectedCount > 0 ? <span className="dash" /> : null}
                </span>
                <span>{allSelected ? 'Quitar selección' : 'Seleccionar todo'}</span>
              </button>
              {hasSelection ? <span className="count-badge count-badge-accent">{selectedCount} {selectedCount === 1 ? 'seleccionada' : 'seleccionadas'}</span> : null}
            </div>

            <div className="editor-toolbar-group">
              <button type="button" className="icon-btn" onClick={undo} disabled={!canUndo || isApplying} aria-label="Deshacer" title="Deshacer (Ctrl+Z)">
                <Undo2 size={18} />
              </button>
              <button type="button" className="icon-btn" onClick={redo} disabled={!canRedo || isApplying} aria-label="Rehacer" title="Rehacer (Ctrl+Y)">
                <Redo2 size={18} />
              </button>
              <span className="toolbar-divider" aria-hidden="true" />
              <input
                ref={addInputRef}
                type="file"
                accept=".pdf,application/pdf"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  if (files.length > 0) void handleAddPdf(files);
                  event.target.value = '';
                }}
              />
              <Button variant="ghost" size="sm" loading={addingPdf} icon={<FilePlus2 size={16} />} onClick={() => addInputRef.current?.click()}>
                Añadir PDF
              </Button>
              <Button variant="secondary" size="sm" icon={<Plus size={16} />} onClick={addBlankPage} disabled={isApplying}>
                Página en blanco
              </Button>
            </div>
          </div>

          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={pages.map((page) => page.id)} strategy={rectSortingStrategy}>
              <div className="pages-grid">
                {pages.map((page, index) => (
                  <SortablePageCard
                    key={page.id}
                    page={page}
                    index={index}
                    selected={selectedIds.has(page.id)}
                    jsDoc={page.sourceId ? jsDocs[page.sourceId] : undefined}
                    onToggle={toggleSelect}
                    onRotate={(id, delta) => rotatePages([id], delta)}
                    onDuplicate={(id) => duplicatePages([id])}
                    onRemove={(id) => removePages([id])}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </section>

        <aside className="editor-inspector" aria-label="Resumen y acciones del editor">
          <div className="panel inspector-panel">
            <span className="eyebrow">Resumen</span>
            <h2>Tu documento</h2>
            <dl className="editor-stats">
              <div>
                <dt>Páginas</dt>
                <dd>{pages.length}</dd>
              </div>
              <div>
                <dt>Seleccionadas</dt>
                <dd>{selectedCount}</dd>
              </div>
              <div>
                <dt>En blanco</dt>
                <dd>{blankCount}</dd>
              </div>
            </dl>
            <p className="field-hint">Última versión aplicada: {formatBytes(file.size)}.</p>
          </div>

          <div className="panel inspector-panel">
            <span className="eyebrow">Acciones</span>
            <h2>{hasSelection ? `Sobre ${selectedCount} ${selectedCount === 1 ? 'página' : 'páginas'}` : 'Selecciona páginas'}</h2>
            {hasSelection ? (
              <>
                <div className="inspector-btn-row">
                  <Button variant="secondary" size="sm" icon={<RotateCcw size={15} />} onClick={() => rotatePages(targetIds, -90)} disabled={isApplying}>
                    Izquierda
                  </Button>
                  <Button variant="secondary" size="sm" icon={<RotateCw size={15} />} onClick={() => rotatePages(targetIds, 90)} disabled={isApplying}>
                    Derecha
                  </Button>
                </div>
                <Button variant="secondary" size="sm" full icon={<Copy size={15} />} onClick={() => duplicatePages(targetIds)} disabled={isApplying}>
                  Duplicar {selectedCount === 1 ? 'página' : 'seleccionadas'}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  full
                  icon={<Trash2 size={15} />}
                  onClick={() => removePages(targetIds)}
                  disabled={isApplying || selectedCount === pages.length}
                  title={selectedCount === pages.length ? 'El documento necesita al menos una página' : undefined}
                >
                  Eliminar {selectedCount === 1 ? 'página' : 'seleccionadas'}
                </Button>
                <Button variant="ghost" size="sm" full icon={<X size={15} />} onClick={clearSelection}>
                  Quitar selección
                </Button>
              </>
            ) : (
              <>
                <p className="field-hint">Marca las casillas de las tarjetas o pulsa «Seleccionar todo» para rotar, duplicar o eliminar en bloque.</p>
                <Button variant="secondary" size="sm" full icon={<CheckCheck size={15} />} onClick={selectAll}>
                  Seleccionar todas
                </Button>
              </>
            )}
          </div>

          <div className="panel inspector-panel inspector-tips">
            <span className="eyebrow">Cómo funciona</span>
            <ul className="check-list">
              <li>
                <Check size={15} aria-hidden="true" />
                <span>
                  Arrastra una tarjeta desde el asa <GripVertical size={13} aria-hidden="true" /> para reordenarla.
                </span>
              </li>
              <li>
                <Check size={15} aria-hidden="true" />
                <span>Los cambios se quedan en memoria hasta que pulsas «Aplicar cambios» o «Descargar PDF».</span>
              </li>
              <li>
                <Check size={15} aria-hidden="true" />
                <span>
                  Puedes deshacer y rehacer con <kbd>Ctrl</kbd> + <kbd>Z</kbd> / <kbd>Ctrl</kbd> + <kbd>Y</kbd>.
                </span>
              </li>
              <li>
                <Check size={15} aria-hidden="true" />
                <span>Añadir otro PDF o una página en blanco también se puede deshacer.</span>
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function EditorPage() {
  const { file, openFirstPdf, busy, clearFile } = useDocument();
  const { ready, initError } = useEditor();
  const navigate = useNavigate();

  if (!file) {
    return (
      <div className="editor-page editor-empty">
        <header className="tool-header">
          <span className="tool-icon tool-icon-lg tint-orange">
            <LayoutGrid size={26} />
          </span>
          <div className="tool-header-copy">
            <span className="eyebrow">Organizar</span>
            <h1>Editor de páginas</h1>
            <p>Sube un PDF para reordenar, rotar, duplicar o eliminar sus páginas con vista previa real.</p>
          </div>
        </header>
        <div className="panel empty-file-panel">
          <FileDropzone
            onFiles={(files) => void openFirstPdf(files)}
            disabled={busy}
            title="Sube un PDF para empezar a organizarlo"
            hint="Verás una miniatura de cada página. Nada sale de tu equipo."
            showDemo
          />
        </div>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="editor-page editor-empty">
        <div className="panel state-panel">
          <span className="state-icon state-icon-error" aria-hidden="true">
            <X size={24} />
          </span>
          <h1>No se pudo abrir el editor</h1>
          <p>{initError}</p>
          <div className="state-actions">
            <Button
              variant="primary"
              onClick={() => {
                clearFile();
                navigate('/');
              }}
            >
              Volver al inicio
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="editor-page">
        <div className="editor-loading" role="status" aria-live="polite">
          <span className="editor-loading-icon">
            <LoaderCircle size={26} className="spin" aria-hidden="true" />
          </span>
          <div>
            <strong>Preparando las páginas de {file.name}…</strong>
            <span>Leyendo el PDF y generando las miniaturas. En documentos grandes puede tardar unos segundos.</span>
          </div>
        </div>
        <div className="pages-grid" aria-hidden="true">
          {Array.from({ length: Math.min(6, file.pageCount) }).map((_, index) => (
            <div key={index} className="page-card page-card-skeleton">
              <span className="skeleton skeleton-line" />
              <span className="skeleton skeleton-paper" />
              <span className="skeleton skeleton-actions" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return <EditorWorkspace />;
}
