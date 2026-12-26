import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  ChevronLeft,
  ChevronRight,
  FilePenLine,
  Italic,
  LoaderCircle,
  Minus,
  MousePointerClick,
  PaintBucket,
  Plus,
  Redo2,
  RotateCcw,
  Strikethrough,
  Trash2,
  Underline,
  Undo2,
} from 'lucide-react';
import type { CurrentFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { useDocument } from '../context/DocumentContext';
import { usePdfJs } from '../hooks/usePdfJs';
import { applyTextEdits, type FontFamily, type TextEditPayload } from '../lib/pdf/engine';
import { extractPageTextBlocks, type ExtractedTextBlock } from '../lib/pdf/textExtract';
import { CSS_FONT_METRICS, cssFontFamily, type TextAlign } from '../lib/pdf/textLayout';
import {
  cssFontStackForFamily,
  cssFontStackForSource,
  fontBucketForFamilyName,
  sourceFontCssMetrics,
} from '../lib/pdf/textFonts';
import { listWordFonts, type WordFontFamily } from '../lib/pdf/systemFonts';
import { FontPicker } from './FontPicker';
import { buildOutputName, fileBaseName, formatBytes } from '../lib/files';
import {
  ErrorBanner,
  FileContextCard,
  ResultPanel,
  RunProgress,
  ToolHeader,
  useOperation,
  useToolFormKey,
} from './shared';

const EDIT_META = {
  category: 'Editar',
  title: 'Editar texto',
  description: 'Haz clic sobre cualquier texto del PDF para reescribirlo y darle formato, como en un procesador de textos.',
  icon: <FilePenLine size={26} />,
  tint: 'blue',
} as const;

interface EditState {
  text: string;
  fontSize: number;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  align: TextAlign;
  lineHeightFactor: number;
  color: string;
  coverColor: string;
  deleted: boolean;
  /** Conservar la tipografía original del PDF (por defecto). */
  keepOriginalFont: boolean;
  /** Fuente elegida de la lista de Word/Windows (null si se usa la original o una estándar PDF). */
  systemFamily: string | null;
}

type EditMap = Record<string, EditState>;
type PageBlocks = Record<number, ExtractedTextBlock[]>;

const LINE_SPACING_MIN = 0.8;
const LINE_SPACING_MAX = 3;
const LINE_SPACING_STEP = 0.05;
const DEFAULT_FONT_SIZE = 12;
const DEFAULT_LINE_SPACING = 1.2;

const TEXT_SWATCHES = [
  { hex: '#18191B', name: 'Tinta' },
  { hex: '#EE1C3C', name: 'Rojo' },
  { hex: '#0063B3', name: 'Azul' },
  { hex: '#6B7280', name: 'Gris' },
  { hex: '#FFFFFF', name: 'Blanco' },
];

const COVER_SWATCHES = [
  { hex: '#FFFFFF', name: 'Blanco' },
  { hex: '#F3F4F6', name: 'Gris claro' },
  { hex: '#18191B', name: 'Tinta' },
];

function makeEdit(block: ExtractedTextBlock): EditState {
  return {
    text: block.text,
    fontSize: block.fontSize,
    family: block.family,
    bold: block.bold,
    italic: block.italic,
    underline: false,
    strikethrough: false,
    align: block.align,
    lineHeightFactor: block.lineHeightFactor,
    color: block.color.toUpperCase(),
    coverColor: block.coverColor.toUpperCase(),
    deleted: false,
    keepOriginalFont: true,
    systemFamily: null,
  };
}

/** Decoración CSS equivalente a subrayado y tachado para la vista previa. */
function textDecorationFor(edit: EditState): string {
  const decorations: string[] = [];
  if (edit.underline) decorations.push('underline');
  if (edit.strikethrough) decorations.push('line-through');
  return decorations.length > 0 ? decorations.join(' ') : 'none';
}

function cloneEdits(source: EditMap): EditMap {
  const copy: EditMap = {};
  for (const [id, edit] of Object.entries(source)) copy[id] = { ...edit };
  return copy;
}

function sameEdit(a: EditState, b: EditState): boolean {
  return (
    a.text === b.text &&
    a.fontSize === b.fontSize &&
    a.family === b.family &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strikethrough === b.strikethrough &&
    a.align === b.align &&
    Math.abs(a.lineHeightFactor - b.lineHeightFactor) < 0.0005 &&
    a.color.toUpperCase() === b.color.toUpperCase() &&
    a.coverColor.toUpperCase() === b.coverColor.toUpperCase() &&
    a.deleted === b.deleted &&
    a.keepOriginalFont === b.keepOriginalFont &&
    a.systemFamily === b.systemFamily
  );
}

function editsEqual(a: EditMap, b: EditMap): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => {
    const other = b[key];
    return Boolean(other) && sameEdit(a[key]!, other!);
  });
}

function isModified(block: ExtractedTextBlock, edit: EditState | undefined): boolean {
  if (!edit) return false;
  if (edit.deleted) return true;
  // Si el bloque tiene fuente original detectada, solo se considera cambio de
  // tipografía cuando el usuario elige explícitamente una fuente estándar.
  const fontChanged = edit.keepOriginalFont
    ? false
    : block.sourceFont
      ? true
      : edit.systemFamily !== null || edit.family !== block.family;
  return (
    edit.text !== block.text ||
    edit.fontSize !== block.fontSize ||
    fontChanged ||
    edit.bold !== block.bold ||
    edit.italic !== block.italic ||
    edit.underline ||
    edit.strikethrough ||
    edit.align !== block.align ||
    Math.abs(edit.lineHeightFactor - block.lineHeightFactor) > 0.005 ||
    edit.color.toUpperCase() !== block.color.toUpperCase()
  );
}

/** Caja alineada con la línea base original y cubre el rectángulo del bloque. */
function sourceAlignedBox(
  block: ExtractedTextBlock,
  edit: EditState,
  scale: number,
): { top: number; paddingTop: number; minHeight: number } {
  const baseMin = Math.max(8, block.height * scale);
  // La primera línea base se mantiene en su sitio aunque cambien el tamaño o el
  // interlineado: se usan las métricas de la fuente original o, si no, las de la
  // familia estándar (las mismas que emplea el extractor para situar el bloque).
  const metrics =
    edit.keepOriginalFont && block.sourceFont
      ? sourceFontCssMetrics(block.sourceFont)
      : CSS_FONT_METRICS[edit.family];
  const ratio = (edit.lineHeightFactor - metrics.contentHeight) / 2 + metrics.ascent;
  const contentTop = block.firstBaselineY - ratio * edit.fontSize;
  const top = Math.min(block.y, contentTop);
  return {
    top,
    paddingTop: Math.max(0, (contentTop - top) * scale),
    minHeight: Math.max(baseMin, (block.y + block.height - top) * scale),
  };
}

function snippet(text: string, max = 44): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/* ------------------------------------------------------------------ */
/* Textarea superpuesta sobre el texto original                        */
/* ------------------------------------------------------------------ */

interface BlockTextareaProps {
  block: ExtractedTextBlock;
  edit: EditState;
  scale: number;
  assignRef: (element: HTMLTextAreaElement | null) => void;
  onTextChange: (id: string, text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onEscape: () => void;
}

function BlockTextarea({ block, edit, scale, assignRef, onTextChange, onFocus, onBlur, onEscape }: BlockTextareaProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const { top, paddingTop, minHeight } = sourceAlignedBox(block, edit, scale);
  const useSourceFont = edit.keepOriginalFont && Boolean(block.sourceFont);

  const resize = useCallback(() => {
    const element = localRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.max(minHeight, element.scrollHeight)}px`;
  }, [minHeight]);

  useLayoutEffect(() => {
    resize();
  }, [
    resize,
    edit.text,
    edit.fontSize,
    edit.family,
    edit.systemFamily,
    edit.bold,
    edit.italic,
    edit.align,
    edit.underline,
    edit.strikethrough,
    edit.lineHeightFactor,
    scale,
    edit.coverColor,
    edit.keepOriginalFont,
  ]);

  const style: CSSProperties = {
    left: `${block.x * scale}px`,
    top: `${top * scale}px`,
    paddingTop: `${paddingTop}px`,
    width: `${Math.max(12, block.width * scale + 2)}px`,
    minHeight: `${minHeight}px`,
    fontSize: `${edit.fontSize * scale}px`,
    lineHeight: edit.lineHeightFactor,
    fontFamily: useSourceFont
      ? cssFontStackForSource(block.sourceFont, edit.family)
      : edit.systemFamily
        ? cssFontStackForFamily(edit.systemFamily, edit.family)
        : cssFontFamily(edit.family),
    fontWeight: edit.bold ? 700 : 400,
    fontStyle: edit.italic ? 'italic' : 'normal',
    textDecoration: textDecorationFor(edit),
    textAlign: edit.align,
    color: edit.color,
    backgroundColor: edit.coverColor,
    caretColor: 'var(--blue)',
  };

  return (
    <textarea
      ref={(element) => {
        localRef.current = element;
        assignRef(element);
      }}
      id={`text-edit-${block.id}`}
      className="text-block-editor"
      style={style}
      defaultValue={edit.text}
      wrap="soft"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      aria-label={`Editar texto: ${snippet(block.text)}`}
      onInput={(event) => {
        onTextChange(block.id, event.currentTarget.value);
        resize();
      }}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.currentTarget.blur();
          onEscape();
        }
      }}
    />
  );
}

function FontSizeInput({
  value,
  onCommit,
  disabled = false,
}: {
  value: number;
  onCommit: (value: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  return (
    <input
      id="text-font-size"
      type="number"
      min={4}
      max={200}
      step={0.5}
      inputMode="decimal"
      className="input"
      value={draft}
      disabled={disabled}
      aria-label="Tamaño de fuente en puntos"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const parsed = Number(draft.replace(',', '.'));
        if (draft.trim() !== '' && Number.isFinite(parsed)) {
          const clamped = Math.max(4, Math.min(200, Math.round(parsed * 2) / 2));
          onCommit(clamped);
          setDraft(String(clamped));
        } else {
          setDraft(String(value));
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Lienzo de edición                                                   */
/* ------------------------------------------------------------------ */

function EditTextWorkspace({ file }: { file: CurrentFile }) {
  const { replaceFile } = useDocument();
  const op = useOperation();
  const pdfState = usePdfJs(file.bytes, file.id);
  const stageRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attemptedPages = useRef<Set<number>>(new Set());

  const [pageIndex, setPageIndex] = useState(0);
  const [blocksByPage, setBlocksByPage] = useState<PageBlocks>({});
  const [loadingPage, setLoadingPage] = useState(true);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [edits, setEdits] = useState<EditMap>({});
  const [past, setPast] = useState<EditMap[]>([]);
  const [future, setFuture] = useState<EditMap[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState(0);
  const [stageWidth, setStageWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [wordFonts, setWordFonts] = useState<WordFontFamily[]>([]);
  const [loadingFonts, setLoadingFonts] = useState(true);

  const editsRef = useRef<EditMap>({});
  const activeSnapshotRef = useRef<EditMap>({});
  const pastRef = useRef<EditMap[]>([]);
  const futureRef = useRef<EditMap[]>([]);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const updateHistory = useCallback((nextPast: EditMap[], nextFuture: EditMap[]) => {
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    setPast(nextPast);
    setFuture(nextFuture);
  }, []);

  // Cargar una vez la lista de tipografías instaladas en Windows (las de Word).
  useEffect(() => {
    let cancelled = false;
    void listWordFonts()
      .then((fonts) => {
        if (!cancelled) setWordFonts(fonts);
      })
      .finally(() => {
        if (!cancelled) setLoadingFonts(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Reinicio al cambiar de archivo (incluido el resultado de aplicar la propia herramienta).
  useEffect(() => {
    attemptedPages.current = new Set();
    editsRef.current = {};
    activeSnapshotRef.current = {};
    pastRef.current = [];
    futureRef.current = [];
    setBlocksByPage({});
    setEdits({});
    setPast([]);
    setFuture([]);
    setSelectedId(null);
    setResetToken((value) => value + 1);
    setPageIndex(0);
    setExtractError(null);
    setLoadingPage(true);
  }, [file.id]);

  // Extraer bloques de la página actual (una vez por página y archivo).
  useEffect(() => {
    const doc = pdfState.doc;
    if (!doc || pdfState.forKey !== file.id) return;
    if (attemptedPages.current.has(pageIndex)) return;
    attemptedPages.current.add(pageIndex);
    let cancelled = false;
    setLoadingPage(true);
    setExtractError(null);
    extractPageTextBlocks(doc, pageIndex + 1, pageIndex, file.bytes)
      .then((blocks) => {
        if (cancelled) return;
        setBlocksByPage((current) => ({ ...current, [pageIndex]: blocks }));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setExtractError(error instanceof Error ? error.message : 'No se pudo analizar el texto de esta página.');
      })
      .finally(() => {
        if (!cancelled) setLoadingPage(false);
      });
    return () => {
      cancelled = true;
    };
  }, [file.id, pageIndex, pdfState.doc, pdfState.forKey, refreshNonce]);

  // Medir el escenario para convertir puntos PDF a píxeles CSS.
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const update = () => setStageWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [pageIndex, zoom]);

  const currentBlocks = blocksByPage[pageIndex] ?? [];
  const blockById = useMemo(() => {
    const lookup: Record<string, ExtractedTextBlock> = {};
    for (const blocks of Object.values(blocksByPage)) {
      for (const block of blocks) lookup[block.id] = block;
    }
    return lookup;
  }, [blocksByPage]);
  const blockByIdRef = useRef(blockById);
  blockByIdRef.current = blockById;

  const selectedBlock = selectedId ? (blockById[selectedId] ?? null) : null;
  const selectedEdit = selectedBlock ? (edits[selectedId!] ?? makeEdit(selectedBlock)) : null;

  const modifiedList = useMemo(
    () =>
      Object.entries(edits)
        .map(([id, edit]) => ({ id, edit, block: blockById[id] }))
        .filter((entry): entry is { id: string; edit: EditState; block: ExtractedTextBlock } => Boolean(entry.block) && isModified(entry.block!, entry.edit)),
    [blockById, edits],
  );
  const modifiedCount = modifiedList.length;
  const pageScale = currentBlocks.length > 0 ? stageWidth / currentBlocks[0]!.pageWidth : 0;

  const commitPendingText = useCallback(() => {
    let working = editsRef.current;
    let removedUntouched = false;
    const cleaned: EditMap = {};
    for (const [id, edit] of Object.entries(working)) {
      const block = blockByIdRef.current[id];
      if (block && !isModified(block, edit)) {
        removedUntouched = true;
      } else {
        cleaned[id] = edit;
      }
    }
    if (removedUntouched) {
      working = cleaned;
      editsRef.current = working;
      setEdits(working);
    }
    if (!editsEqual(working, activeSnapshotRef.current)) {
      const snapshot = cloneEdits(activeSnapshotRef.current);
      updateHistory([...pastRef.current.slice(-29), snapshot], []);
      activeSnapshotRef.current = cloneEdits(working);
    }
  }, [updateHistory]);

  const handleBlur = useCallback(() => {
    commitPendingText();
  }, [commitPendingText]);

  const handleFocus = useCallback(() => {
    activeSnapshotRef.current = cloneEdits(editsRef.current);
  }, []);

  const handleTextChange = useCallback(
    (id: string, text: string) => {
      const block = blockByIdRef.current[id];
      if (!block) return;
      const current = editsRef.current;
      const base = current[id] ?? makeEdit(block);
      const next: EditMap = { ...current, [id]: { ...base, text, deleted: false } };
      editsRef.current = next;
      setEdits(next);
    },
    [],
  );

  const selectBlock = useCallback(
    (id: string) => {
      if (selectedIdRef.current === id) {
        const element = textareaRef.current;
        element?.focus({ preventScroll: true });
        return;
      }
      // Si había otro bloque seleccionado, perder el foco confirma su edición.
      if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
      activeSnapshotRef.current = cloneEdits(editsRef.current);
      setSelectedId(id);
      window.setTimeout(() => {
        document.getElementById(`text-edit-${id}`)?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }, 30);
    },
    [],
  );

  const clearSelection = useCallback(() => {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    setSelectedId(null);
  }, []);

  // Enfocar el textarea al seleccionar un bloque o al deshacer/rehacer.
  useEffect(() => {
    if (!selectedId) return;
    const element = textareaRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const length = element.value.length;
    try {
      element.setSelectionRange(length, length);
    } catch {
      // Algunos navegadores no permiten seleccionar mientras el elemento se acaba de montar.
    }
  }, [selectedId, resetToken]);

  const pushHistory = useCallback(
    (snapshot: EditMap) => {
      updateHistory([...pastRef.current.slice(-29), cloneEdits(snapshot)], []);
    },
    [updateHistory],
  );

  const applyEdit = useCallback(
    (updater: (edit: EditState) => EditState) => {
      const id = selectedIdRef.current;
      if (!id) return;
      const block = blockByIdRef.current[id];
      if (!block) return;
      const current = editsRef.current;
      const base = current[id] ?? makeEdit(block);
      const updated = updater({ ...base });
      pushHistory(activeSnapshotRef.current);
      const next: EditMap = { ...current, [id]: updated };
      editsRef.current = next;
      setEdits(next);
      activeSnapshotRef.current = cloneEdits(next);
      op.setError(null);
    },
    [op, pushHistory],
  );

  const undo = useCallback(() => {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const currentPast = pastRef.current;
    if (currentPast.length === 0) return;
    const previous = cloneEdits(currentPast[currentPast.length - 1]!);
    updateHistory(currentPast.slice(0, -1), [cloneEdits(editsRef.current), ...futureRef.current.slice(0, 29)]);
    editsRef.current = previous;
    setEdits(previous);
    activeSnapshotRef.current = cloneEdits(previous);
    setResetToken((value) => value + 1);
  }, [updateHistory]);

  const redo = useCallback(() => {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const currentFuture = futureRef.current;
    if (currentFuture.length === 0) return;
    const nextState = cloneEdits(currentFuture[0]!);
    updateHistory([...pastRef.current.slice(-29), cloneEdits(editsRef.current)], currentFuture.slice(1));
    editsRef.current = nextState;
    setEdits(nextState);
    activeSnapshotRef.current = cloneEdits(nextState);
    setResetToken((value) => value + 1);
  }, [updateHistory]);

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

  const goToPage = (next: number) => {
    const clamped = Math.max(0, Math.min(file.pageCount - 1, next));
    if (clamped === pageIndex) return;
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    setSelectedId(null);
    op.setError(null);
    setPageIndex(clamped);
  };

  const resetBlock = () => {
    const id = selectedIdRef.current;
    if (!id) return;
    const current = editsRef.current;
    if (!current[id]) return;
    pushHistory(activeSnapshotRef.current);
    const next = { ...current };
    delete next[id];
    editsRef.current = next;
    setEdits(next);
    activeSnapshotRef.current = cloneEdits(next);
    setSelectedId(null);
    setResetToken((value) => value + 1);
  };

  const removeBlock = () => {
    applyEdit((edit) => ({ ...edit, deleted: true }));
  };

  const restoreBlock = () => {
    applyEdit((edit) => ({ ...edit, deleted: false }));
    setResetToken((value) => value + 1);
  };

  const retryExtraction = () => {
    attemptedPages.current.delete(pageIndex);
    setExtractError(null);
    setBlocksByPage((current) => {
      if (!(pageIndex in current)) return current;
      const next = { ...current };
      delete next[pageIndex];
      return next;
    });
    setLoadingPage(true);
    setRefreshNonce((value) => value + 1);
  };

  const run = async () => {
    if (modifiedCount === 0) {
      op.setError('Haz clic sobre un texto y modifica su contenido o formato antes de aplicar.');
      return;
    }
    const payloads: TextEditPayload[] = modifiedList.map(({ block, edit }) => ({
      pageIndex: block.pageIndex,
      text: edit.text,
      fontSize: edit.fontSize,
      family: edit.family,
      bold: edit.bold,
      italic: edit.italic,
      underline: edit.underline,
      strikethrough: edit.strikethrough,
      align: edit.align,
      color: edit.color,
      coverColor: edit.coverColor,
      deleted: edit.deleted,
      keepOriginalFont: edit.keepOriginalFont,
      systemFontFamily: edit.keepOriginalFont ? null : edit.systemFamily,
      sourceFontResource: edit.keepOriginalFont && block.sourceFont ? block.sourceFont.resource : null,
      x: block.x,
      y: block.y,
      // Pequeño margen para que las métricas del navegador y de pdf-lib no rompan
      // una palabra que cabía justo en el ancho original.
      width: block.width + 1.5,
      height: block.height,
      firstBaselineY: block.firstBaselineY,
      lineHeightFactor: edit.lineHeightFactor,
    }));

    await op.run(async (report) => {
      const bytes = await applyTextEdits(file.bytes, payloads);
      const outputName = buildOutputName(file.name, 'texto-editado', 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });
      report(1, 1);
      const pages = [...new Set(payloads.map((item) => item.pageIndex + 1))].sort((a, b) => a - b);
      const firstPage = pages[0] ?? 1;
      return {
        title: 'Texto actualizado en el PDF',
        description: `${modifiedCount} ${modifiedCount === 1 ? 'bloque de texto editado' : 'bloques de texto editados'} en ${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}. El resto del documento no se ha modificado.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats: [
          { label: 'Textos editados', value: String(modifiedCount) },
          { label: 'Páginas', value: pages.join(', ') },
          { label: 'Tamaño', value: formatBytes(bytes.byteLength) },
        ],
        openInEditor: true,
        preview: { kind: 'pdf', bytes, pageNumber: firstPage },
        note: 'Cada texto se redibuja en su posición original conservando su tipografía (o una equivalente métrica si el PDF no incluye todos los caracteres); el texto sustituido se elimina del PDF y el resto de la página se conserva.',
      };
    });
  };

  if (op.result) {
    return (
      <div className="tool-page">
        <ToolHeader {...EDIT_META} />
        <ResultPanel result={op.result} onReset={op.reset} resetLabel="Seguir editando texto" />
      </div>
    );
  }

  const stageMaxWidth = Math.round(640 * zoom);
  const zoomStep = (delta: number) => setZoom((current) => Math.max(1, Math.min(2, Math.round((current + delta) * 100) / 100)));
  const pageLabel = `${pageIndex + 1} / ${file.pageCount}`;

  const hasSelection = Boolean(selectedBlock && selectedEdit);
  const toolsDisabled = !selectedBlock || !selectedEdit || selectedEdit.deleted;
  const displayFontSize = selectedEdit?.fontSize ?? DEFAULT_FONT_SIZE;
  const displayLineSpacing = selectedEdit?.lineHeightFactor ?? DEFAULT_LINE_SPACING;
  const fontPickerValue = selectedEdit
    ? selectedEdit.keepOriginalFont
      ? selectedBlock?.sourceFont
        ? 'original'
        : selectedEdit.family
      : selectedEdit.systemFamily
        ? `sys:${selectedEdit.systemFamily}`
        : selectedEdit.family
    : 'sans';

  const handleFontChange = (value: string) => {
    if (value === 'original') {
      applyEdit((edit) => ({ ...edit, keepOriginalFont: true, systemFamily: null }));
    } else if (value.startsWith('sys:')) {
      const familyName = value.slice(4);
      applyEdit((edit) => ({
        ...edit,
        keepOriginalFont: false,
        systemFamily: familyName,
        family: fontBucketForFamilyName(familyName),
      }));
    } else {
      applyEdit((edit) => ({ ...edit, keepOriginalFont: false, systemFamily: null, family: value as FontFamily }));
    }
  };

  const stepLineSpacing = (delta: number) => {
    applyEdit((edit) => {
      // Ajusta siempre a la rejilla de 0,05 (1.00, 1.05, …, 1.50, …, 2.00)
      // aunque el PDF original traiga un interlineado irregular como 1.54.
      const next = Math.round((edit.lineHeightFactor + delta) * 20) / 20;
      return {
        ...edit,
        lineHeightFactor: Math.max(LINE_SPACING_MIN, Math.min(LINE_SPACING_MAX, next)),
      };
    });
  };

  return (
    <div className="tool-page">
      <ToolHeader {...EDIT_META} />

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

            <div className="text-toolbar-tools">
              <button type="button" className="icon-btn icon-btn-sm" onClick={undo} disabled={past.length === 0 || op.busy} aria-label="Deshacer" title="Deshacer (Ctrl+Z)">
                <Undo2 size={16} />
              </button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={redo} disabled={future.length === 0 || op.busy} aria-label="Rehacer" title="Rehacer (Ctrl+Y)">
                <Redo2 size={16} />
              </button>
              <span className="toolbar-divider" aria-hidden="true" />
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => zoomStep(-0.25)} disabled={zoom <= 1} aria-label="Reducir zoom" title="Reducir zoom">
                <Minus size={15} />
              </button>
              <span className="zoom-value" aria-live="polite">{Math.round(zoom * 100)} %</span>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => zoomStep(0.25)} disabled={zoom >= 2} aria-label="Ampliar zoom" title="Ampliar zoom">
                <Plus size={15} />
              </button>
            </div>
          </div>

          <div className="text-stage-scroll">
            <div
              ref={stageRef}
              className="overlay-stage text-edit-stage"
              style={{ maxWidth: `${stageMaxWidth}px` }}
              onClick={(event) => {
                const target = event.target as HTMLElement | null;
                if (target?.closest('.text-block-editor, .text-block-preview, .text-hit, .text-block-deleted')) return;
                clearSelection();
              }}
              aria-label={`Página ${pageIndex + 1} del documento. Haz clic en un texto para editarlo.`}
            >
              <PdfPageCanvas doc={pdfState.doc} pageNumber={pageIndex + 1} />

              {pageScale > 0 ? (
                <div className="text-blocks-layer">
                  {currentBlocks.map((block) => {
                    const edit = edits[block.id];
                    const selected = selectedId === block.id;
                    const boxStyle: CSSProperties = {
                      left: `${block.x * pageScale}px`,
                      top: `${block.y * pageScale}px`,
                      width: `${Math.max(10, block.width * pageScale + 2)}px`,
                    };
                    const minHeightPx = `${Math.max(8, block.height * pageScale)}px`;

                    if (selected && edit) {
                      if (edit.deleted) {
                        return (
                          <button
                            key={block.id}
                            type="button"
                            className="text-block-deleted"
                            style={{ ...boxStyle, minHeight: minHeightPx, backgroundColor: edit.coverColor }}
                            onClick={() => selectBlock(block.id)}
                            aria-label="Texto eliminado. Pulsa para restaurarlo desde el panel derecho."
                            title="Texto eliminado"
                          >
                            <span>Texto eliminado</span>
                          </button>
                        );
                      }
                      return (
                        <BlockTextarea
                          key={`${block.id}-${resetToken}`}
                          block={block}
                          edit={edit}
                          scale={pageScale}
                          assignRef={(element) => {
                            textareaRef.current = element;
                          }}
                          onTextChange={handleTextChange}
                          onFocus={handleFocus}
                          onBlur={handleBlur}
                          onEscape={() => setSelectedId(null)}
                        />
                      );
                    }

                    if (selected) {
                      // Bloque seleccionado sin cambios todavía: se usa la edición original.
                      const fallback = makeEdit(block);
                      return (
                        <BlockTextarea
                          key={`${block.id}-${resetToken}`}
                          block={block}
                          edit={fallback}
                          scale={pageScale}
                          assignRef={(element) => {
                            textareaRef.current = element;
                          }}
                          onTextChange={handleTextChange}
                          onFocus={handleFocus}
                          onBlur={handleBlur}
                          onEscape={() => setSelectedId(null)}
                        />
                      );
                    }

                    if (edit) {
                      if (edit.deleted) {
                        return (
                          <button
                            key={block.id}
                            type="button"
                            className="text-block-deleted"
                            style={{ ...boxStyle, minHeight: minHeightPx, backgroundColor: edit.coverColor }}
                            onClick={() => selectBlock(block.id)}
                            aria-label={`Texto eliminado: ${snippet(block.text)}. Pulsa para seleccionarlo.`}
                          >
                            <span>Texto eliminado</span>
                          </button>
                        );
                      }
                      const aligned = sourceAlignedBox(block, edit, pageScale);
                      const useSourceFont = edit.keepOriginalFont && Boolean(block.sourceFont);
                      return (
                        <button
                          key={block.id}
                          type="button"
                          className="text-block-preview"
                          style={{
                            ...boxStyle,
                            top: `${aligned.top * pageScale}px`,
                            paddingTop: `${aligned.paddingTop}px`,
                            minHeight: `${aligned.minHeight}px`,
                            fontSize: `${edit.fontSize * pageScale}px`,
                            lineHeight: edit.lineHeightFactor,
                            fontFamily: useSourceFont
                              ? cssFontStackForSource(block.sourceFont, edit.family)
                              : edit.systemFamily
                                ? cssFontStackForFamily(edit.systemFamily, edit.family)
                                : cssFontFamily(edit.family),
                            fontWeight: edit.bold ? 700 : 400,
                            fontStyle: edit.italic ? 'italic' : 'normal',
                            textDecoration: textDecorationFor(edit),
                            textAlign: edit.align,
                            color: edit.color,
                            backgroundColor: edit.coverColor,
                          }}
                          onClick={() => selectBlock(block.id)}
                          aria-label={`Editar texto: ${snippet(edit.text)}`}
                          title="Haz clic para seguir editando"
                        >
                          {edit.text || ' '}
                        </button>
                      );
                    }

                    return (
                      <button
                        key={block.id}
                        type="button"
                        className="text-hit"
                        style={{ ...boxStyle, height: `${Math.max(8, block.height * pageScale)}px` }}
                        onClick={() => selectBlock(block.id)}
                        aria-label={`Editar texto: ${snippet(block.text)}`}
                        title="Haz clic para editar este texto"
                      />
                    );
                  })}
                </div>
              ) : null}

              {loadingPage ? (
                <div className="text-extract-overlay" role="status" aria-live="polite">
                  <LoaderCircle size={22} className="spin" aria-hidden="true" />
                  <span>Analizando el texto de la página…</span>
                </div>
              ) : null}
            </div>
          </div>

          {extractError ? (
            <div className="alert alert-error" role="alert">
              <span>{extractError}</span>
              <button type="button" className="link-btn" onClick={retryExtraction}>
                Reintentar
              </button>
            </div>
          ) : null}

          {!loadingPage && !extractError && (blocksByPage[pageIndex]?.length ?? 0) === 0 ? (
            <p className="stage-empty-hint">
              No se ha encontrado texto editable en esta página. Puede ser una imagen escaneada o texto girado; también puedes añadir texto nuevo con la herramienta <strong>Añadir texto</strong>.
            </p>
          ) : (
            <p className="stage-empty-hint">
              <strong>Haz clic sobre cualquier texto</strong> para reescribirlo directamente en la página. Selecciona el texto y usa la barra de formato de la derecha. Pulsa <kbd>Esc</kbd> o fuera del texto para terminar ese bloque.
            </p>
          )}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Aplicando los cambios de texto" />

          <div className="form-actions form-actions-between">
            <Button variant="primary" size="lg" loading={op.busy} icon={<Check size={18} />} onClick={() => void run()}>
              Aplicar cambios al PDF
            </Button>
            <span className="form-actions-note">
              {modifiedCount === 0 ? 'Sin cambios todavía' : `${modifiedCount} ${modifiedCount === 1 ? 'texto modificado' : 'textos modificados'} en ${new Set(modifiedList.map((item) => item.block.pageIndex)).size} ${new Set(modifiedList.map((item) => item.block.pageIndex)).size === 1 ? 'página' : 'páginas'}`}
            </span>
          </div>
        </section>

        <aside className="tool-side text-edit-side">
          <FileContextCard file={file} />

          <div
            className={`panel tool-side-card text-format-card ${hasSelection ? '' : 'is-idle'}`}
            aria-disabled={toolsDisabled || undefined}
          >
            <div className="inspector-head">
              <div>
                <span className="eyebrow">Edición de texto</span>
                <h3>Herramientas de texto</h3>
              </div>
              {hasSelection ? (
                <button
                  type="button"
                  className="icon-btn icon-btn-danger"
                  onClick={removeBlock}
                  disabled={selectedEdit?.deleted ?? false}
                  aria-label="Eliminar texto seleccionado"
                  title="Eliminar texto"
                >
                  <Trash2 size={17} />
                </button>
              ) : null}
            </div>

            {hasSelection && selectedEdit?.deleted ? (
              <div className="text-deleted-state">
                <p>El texto original se eliminará del PDF y el hueco quedará vacío. Podrás restaurarlo antes de aplicar si cambias de opinión.</p>
                <div className="text-deleted-actions">
                  <Button variant="secondary" size="sm" icon={<RotateCcw size={15} />} onClick={restoreBlock}>
                    Restaurar texto
                  </Button>
                  <Button variant="ghost" size="sm" onClick={clearSelection}>
                    Cerrar
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {hasSelection && selectedEdit ? (
                  <div className="text-format-target" title={selectedEdit.text}>
                    <span>Texto seleccionado</span>
                    <strong>{selectedEdit.text.trim() ? `«${snippet(selectedEdit.text, 68)}»` : 'Sin texto'}</strong>
                  </div>
                ) : (
                  <div className="text-format-idle" role="status">
                    <span className="text-format-idle-icon" aria-hidden="true">
                      <MousePointerClick size={18} />
                    </span>
                    <div>
                      <strong>Haz clic en un texto de la página</strong>
                      <span>Escríbelo de nuevo y dale formato como en Word. Pulsa <kbd>Esc</kbd> para terminar.</span>
                    </div>
                  </div>
                )}

                <div className="format-toolbar" role="toolbar" aria-label="Formato del texto">
                  <div className="format-group" role="group" aria-label="Estilo de letra">
                    <button type="button" className={`format-btn ${selectedEdit?.bold ? 'is-active' : ''}`} onClick={() => applyEdit((edit) => ({ ...edit, bold: !edit.bold }))} aria-pressed={selectedEdit?.bold ?? false} aria-label="Negrita" title="Negrita" disabled={toolsDisabled}>
                      <Bold size={18} />
                    </button>
                    <button type="button" className={`format-btn ${selectedEdit?.italic ? 'is-active' : ''}`} onClick={() => applyEdit((edit) => ({ ...edit, italic: !edit.italic }))} aria-pressed={selectedEdit?.italic ?? false} aria-label="Cursiva" title="Cursiva" disabled={toolsDisabled}>
                      <Italic size={18} />
                    </button>
                    <button type="button" className={`format-btn ${selectedEdit?.underline ? 'is-active' : ''}`} onClick={() => applyEdit((edit) => ({ ...edit, underline: !edit.underline }))} aria-pressed={selectedEdit?.underline ?? false} aria-label="Subrayado" title="Subrayado" disabled={toolsDisabled}>
                      <Underline size={18} />
                    </button>
                    <button type="button" className={`format-btn ${selectedEdit?.strikethrough ? 'is-active' : ''}`} onClick={() => applyEdit((edit) => ({ ...edit, strikethrough: !edit.strikethrough }))} aria-pressed={selectedEdit?.strikethrough ?? false} aria-label="Tachado" title="Tachado" disabled={toolsDisabled}>
                      <Strikethrough size={18} />
                    </button>
                  </div>
                  <div className="format-group" role="group" aria-label="Alineación">
                    {(
                      [
                        { id: 'left', label: 'Alinear a la izquierda', icon: <AlignLeft size={18} /> },
                        { id: 'center', label: 'Centrar', icon: <AlignCenter size={18} /> },
                        { id: 'right', label: 'Alinear a la derecha', icon: <AlignRight size={18} /> },
                      ] as { id: TextAlign; label: string; icon: ReactNode }[]
                    ).map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={`format-btn ${selectedEdit?.align === option.id ? 'is-active' : ''}`}
                        onClick={() => applyEdit((edit) => ({ ...edit, align: option.id }))}
                        aria-pressed={selectedEdit?.align === option.id}
                        aria-label={option.label}
                        title={option.label}
                        disabled={toolsDisabled}
                      >
                        {option.icon}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="text-font-family">Tipografía</label>
                  <FontPicker
                    id="text-font-family"
                    value={fontPickerValue}
                    disabled={toolsDisabled}
                    loading={loadingFonts}
                    sourceFontLabel={selectedBlock?.sourceFont?.displayName ?? null}
                    sourceFontPreviewCss={
                      selectedBlock?.sourceFont
                        ? cssFontStackForSource(selectedBlock.sourceFont, selectedBlock.family)
                        : undefined
                    }
                    wordFonts={wordFonts}
                    onChange={handleFontChange}
                  />
                  {selectedEdit?.systemFamily ? (
                    <p className="field-hint">
                      Tipografía de Word: {selectedEdit.systemFamily}. Se incrusta en el PDF al aplicar; negrita y cursiva usan la variante instalada más cercana.
                    </p>
                  ) : selectedBlock?.sourceFont && selectedEdit ? (
                    <p className="field-hint">
                      {selectedEdit.keepOriginalFont
                        ? `Tipografía original detectada: ${selectedBlock.sourceFont.displayName}. Se conserva al aplicar (o una equivalente métrica si el PDF no incluye todos los caracteres).`
                        : `Se usará la fuente estándar PDF seleccionada en lugar de la original (${selectedBlock.sourceFont.displayName}).`}
                    </p>
                  ) : null}
                </div>

                <div className="field-row text-format-measures">
                  <div className="field">
                    <label className="field-label" htmlFor="text-font-size">
                      Tamaño <span className="field-value">{displayFontSize} pt</span>
                    </label>
                    <div className="size-stepper">
                      <button
                        type="button"
                        className="size-btn"
                        onClick={() => applyEdit((edit) => ({ ...edit, fontSize: Math.max(4, Math.round((edit.fontSize - 1) * 2) / 2) }))}
                        aria-label="Reducir tamaño"
                        title="Reducir tamaño"
                        disabled={toolsDisabled || displayFontSize <= 4}
                      >
                        <Minus size={14} />
                      </button>
                      <FontSizeInput
                        value={displayFontSize}
                        disabled={toolsDisabled}
                        onCommit={(value) => applyEdit((edit) => ({ ...edit, fontSize: value }))}
                      />
                      <button
                        type="button"
                        className="size-btn"
                        onClick={() => applyEdit((edit) => ({ ...edit, fontSize: Math.min(200, Math.round((edit.fontSize + 1) * 2) / 2) }))}
                        aria-label="Aumentar tamaño"
                        title="Aumentar tamaño"
                        disabled={toolsDisabled || displayFontSize >= 200}
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="field">
                    <span className="field-label" id="text-line-spacing-label">
                      Interlineado <span className="field-value">{displayLineSpacing.toFixed(2)}</span>
                    </span>
                    <div className="size-stepper" role="group" aria-labelledby="text-line-spacing-label">
                      <button
                        type="button"
                        className="size-btn"
                        onClick={() => stepLineSpacing(-LINE_SPACING_STEP)}
                        aria-label="Reducir interlineado"
                        title="Reducir interlineado"
                        disabled={toolsDisabled || displayLineSpacing <= LINE_SPACING_MIN + 0.001}
                      >
                        <Minus size={14} />
                      </button>
                      <span className="size-value" aria-live="polite">
                        {displayLineSpacing.toFixed(2)}
                      </span>
                      <button
                        type="button"
                        className="size-btn"
                        onClick={() => stepLineSpacing(LINE_SPACING_STEP)}
                        aria-label="Aumentar interlineado"
                        title="Aumentar interlineado"
                        disabled={toolsDisabled || displayLineSpacing >= LINE_SPACING_MAX - 0.001}
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="field">
                  <span className="field-label">Color del texto</span>
                  <div className="swatches" role="group" aria-label="Color del texto">
                    {TEXT_SWATCHES.map((swatch) => {
                      const selected = selectedEdit?.color.toUpperCase() === swatch.hex;
                      return (
                        <button
                          key={swatch.hex}
                          type="button"
                          className={`swatch ${selected ? 'is-selected' : ''} ${swatch.hex === '#FFFFFF' ? 'swatch-light' : ''}`}
                          style={{ backgroundColor: swatch.hex }}
                          onClick={() => applyEdit((edit) => ({ ...edit, color: swatch.hex }))}
                          aria-label={`Color ${swatch.name}`}
                          aria-pressed={selected}
                          title={swatch.name}
                          disabled={toolsDisabled}
                        >
                          {selected ? <Check size={13} aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                    <input
                      type="color"
                      className="swatch-color"
                      value={selectedEdit?.color ?? '#18191B'}
                      disabled={toolsDisabled}
                      onChange={(event) => applyEdit((edit) => ({ ...edit, color: event.target.value.toUpperCase() }))}
                      aria-label="Color de texto personalizado"
                    />
                  </div>
                </div>

                <div className="field">
                  <span className="field-label">
                    <span>Fondo que tapa el texto original</span>
                    <PaintBucket size={14} aria-hidden="true" />
                  </span>
                  <div className="swatches" role="group" aria-label="Color de fondo">
                    {COVER_SWATCHES.map((swatch) => {
                      const selected = selectedEdit?.coverColor.toUpperCase() === swatch.hex;
                      return (
                        <button
                          key={swatch.hex}
                          type="button"
                          className={`swatch ${selected ? 'is-selected' : ''}`}
                          style={{ backgroundColor: swatch.hex }}
                          onClick={() => applyEdit((edit) => ({ ...edit, coverColor: swatch.hex }))}
                          aria-label={`Fondo ${swatch.name}`}
                          aria-pressed={selected}
                          title={`Fondo ${swatch.name}`}
                          disabled={toolsDisabled}
                        />
                      );
                    })}
                    <input
                      type="color"
                      className="swatch-color"
                      value={selectedEdit?.coverColor ?? '#FFFFFF'}
                      disabled={toolsDisabled}
                      onChange={(event) => applyEdit((edit) => ({ ...edit, coverColor: event.target.value.toUpperCase() }))}
                      aria-label="Color de fondo personalizado"
                    />
                    <button
                      type="button"
                      className="chip-btn"
                      onClick={() => applyEdit((edit) => ({ ...edit, coverColor: selectedBlock ? selectedBlock.coverColor.toUpperCase() : edit.coverColor }))}
                      title="Volver al fondo detectado automáticamente"
                      disabled={toolsDisabled}
                    >
                      Detectado
                    </button>
                  </div>
                  {selectedBlock ? (
                    <p className="field-hint">Se detectó automáticamente ({selectedBlock.coverColor}). Cámbialo si el texto está sobre una imagen o degradado.</p>
                  ) : null}
                </div>

                {selectedBlock && selectedEdit && !selectedBlock.sourceFont &&
                !selectedEdit.systemFamily &&
                (selectedBlock.family !== selectedEdit.family || selectedBlock.bold !== selectedEdit.bold || selectedBlock.italic !== selectedEdit.italic) ? (
                  <p className="field-hint">La fuente original se sustituirá por la fuente estándar PDF seleccionada; las métricas pueden variar ligeramente.</p>
                ) : null}

                {hasSelection && selectedBlock ? (
                  <div className="format-actions">
                    <Button variant="ghost" size="sm" icon={<RotateCcw size={15} />} onClick={resetBlock} disabled={!edits[selectedBlock.id]}>
                      Restablecer bloque
                    </Button>
                    <Button variant="ghost" size="sm" onClick={clearSelection}>
                      Terminar edición
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>

          <details className="panel text-blocks-card" open>
            <summary>
              <span>Textos de esta página ({loadingPage ? '…' : currentBlocks.length})</span>
              <ChevronRight size={16} aria-hidden="true" />
            </summary>
            <div className="text-blocks-list">
              {loadingPage ? (
                <span className="field-hint">Analizando la página…</span>
              ) : currentBlocks.length === 0 ? (
                <span className="field-hint">No hay texto editable en esta página.</span>
              ) : (
                currentBlocks.map((block) => {
                  const edit = edits[block.id];
                  const modified = isModified(block, edit);
                  return (
                    <button
                      key={block.id}
                      type="button"
                      className={`text-block-item ${selectedId === block.id ? 'is-selected' : ''} ${modified ? 'is-modified' : ''}`}
                      onClick={() => selectBlock(block.id)}
                    >
                      <span className="text-block-item-copy">{snippet(edit?.deleted ? '(eliminado) ' + block.text : (edit?.text ?? block.text), 52)}</span>
                      <span className="text-block-item-meta">
                        {block.fontSize} pt
                        {modified ? <i aria-label="Modificado" /> : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </details>
        </aside>
      </div>
    </div>
  );
}

export function EditTextTool() {
  const { file, openFirstPdf, busy } = useDocument();
  const formKey = useToolFormKey(file);
  if (file) return <EditTextWorkspace key={formKey} file={file} />;
  return (
    <div className="tool-page">
      <ToolHeader {...EDIT_META} />
      <div className="panel empty-file-panel">
        <FileDropzone
          onFiles={(files) => void openFirstPdf(files)}
          disabled={busy}
          title="Empieza con un PDF"
          hint="Podrás hacer clic sobre sus textos y reescribirlos como en un procesador de textos."
        />
      </div>
    </div>
  );
}
