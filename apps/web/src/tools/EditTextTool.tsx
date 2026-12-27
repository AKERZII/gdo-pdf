import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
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
  GripVertical,
  ImagePlus,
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
  Type,
  Underline,
  Undo2,
} from 'lucide-react';
import type { CurrentFile } from '../types';
import { Button } from '../components/Button';
import { FileDropzone } from '../components/FileDropzone';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { useDocument } from '../context/DocumentContext';
import { usePdfJs } from '../hooks/usePdfJs';
import {
  addImageOverlays,
  addImageOverlaysBehind,
  applyTextEdits,
  type FontFamily,
  type ImageOverlayItem,
  type TextEditPayload,
} from '../lib/pdf/engine';
import { extractPageTextBlocks, type ExtractedTextBlock } from '../lib/pdf/textExtract';
import { CSS_FONT_METRICS, baselineRatio, cssFontFamily, type TextAlign } from '../lib/pdf/textLayout';
import {
  cssFontStackForFamily,
  cssFontStackForSource,
  fontBucketForFamilyName,
  sourceFontCssMetrics,
} from '../lib/pdf/textFonts';
import { listWordFonts, type WordFontFamily } from '../lib/pdf/systemFonts';
import { FontPicker } from './FontPicker';
import { ImageInspectorCard } from './ImageInspectorCard';
import { buildFlowRegions, caretIndexFromFlowPoint, caretIndexFromPoint, caretLocationFromPoint, computeFlowShifts, type FlowRegion, type FlowRegionsResult } from './textFlow';
import {
  IMAGE_ACCEPT,
  clamp,
  cloneImages,
  duplicateImageRect,
  initialImageRect,
  moveImageRect,
  prepareImageFile,
  resizeImageRect,
  resizeImageToHeight,
  resizeImageToWidth,
  rotateImageQuarter,
  type ImageHandle,
  type ImageLayer,
  type ImageRect,
  type InsertedImage,
} from './imageObject';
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

const EDIT_META = {
  category: 'Editar',
  title: 'Editar texto',
  description: 'Reescribe los textos del PDF con formato, añade cuadros de texto nuevos e inserta imágenes sobre la página, como en un procesador de textos.',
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
  /** Fondo transparente (cuadros de texto nuevos sin relleno). */
  transparentBackground: boolean;
  deleted: boolean;
  /** Conservar la tipografía original del PDF (por defecto). */
  keepOriginalFont: boolean;
  /** Fuente elegida de la lista de Word/Windows (null si se usa la original o una estándar PDF). */
  systemFamily: string | null;
}

type EditMap = Record<string, EditState>;
type PageBlocks = Record<number, ExtractedTextBlock[]>;

type RenderItem =
  | { kind: 'block'; block: ExtractedTextBlock }
  | { kind: 'region'; region: FlowRegion; block: ExtractedTextBlock };

/** Estado que guarda el historial (deshacer/rehacer): textos + imágenes + cuadros nuevos. */
interface WorkspaceSnapshot {
  edits: EditMap;
  images: InsertedImage[];
  newBlocks: ExtractedTextBlock[];
}

const LINE_SPACING_MIN = 0.8;
const LINE_SPACING_MAX = 3;
const LINE_SPACING_STEP = 0.05;
const DEFAULT_FONT_SIZE = 12;
const DEFAULT_LINE_SPACING = 1.2;
const NEW_TEXT_FONT_SIZE = 16;
const NEW_TEXT_LINE_SPACING = 1.2;
const NEW_TEXT_WIDTH_FRACTION = 0.4;
const NEW_TEXT_MIN_WIDTH_PT = 48;
const NEW_TEXT_DEFAULT_COLOR = '#18191B';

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
    transparentBackground: Boolean(block.isNew),
    deleted: false,
    keepOriginalFont: !block.isNew,
    systemFamily: null,
  };
}

/** Crea un cuadro de texto nuevo (vacío) centrado horizontalmente en la página. */
function makeNewTextBlock(
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
  indexOnPage: number,
): ExtractedTextBlock {
  const width = Math.round(pageWidth * NEW_TEXT_WIDTH_FRACTION);
  const offset = Math.min(0.12, indexOnPage * 0.035);
  const x = Math.round(clamp(pageWidth * 0.3 + pageWidth * offset, 8, Math.max(8, pageWidth - width - 8)));
  const y = Math.round(clamp(pageHeight * 0.36 + pageHeight * offset, 12, Math.max(12, pageHeight - 64)));
  return {
    id: newId('ntext'),
    pageIndex,
    pageNumber: pageIndex + 1,
    text: '',
    x,
    y,
    width,
    height: Math.round(NEW_TEXT_FONT_SIZE * NEW_TEXT_LINE_SPACING),
    firstBaselineY: y + NEW_TEXT_FONT_SIZE * 0.9,
    lineHeightFactor: NEW_TEXT_LINE_SPACING,
    fontSize: NEW_TEXT_FONT_SIZE,
    family: 'sans',
    bold: false,
    italic: false,
    align: 'left',
    color: NEW_TEXT_DEFAULT_COLOR,
    coverColor: '#FFFFFF',
    lines: [],
    pageWidth,
    pageHeight,
    sourceFont: null,
    isNew: true,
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
    a.transparentBackground === b.transparentBackground &&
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

function cloneNewBlocks(blocks: ExtractedTextBlock[]): ExtractedTextBlock[] {
  return blocks.map((block) => ({ ...block }));
}

function newBlocksEqual(a: ExtractedTextBlock[], b: ExtractedTextBlock[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((block, index) => {
    const other = b[index]!;
    return (
      block.id === other.id &&
      block.pageIndex === other.pageIndex &&
      Math.abs(block.x - other.x) < 0.001 &&
      Math.abs(block.y - other.y) < 0.001 &&
      Math.abs(block.width - other.width) < 0.001
    );
  });
}

function cloneSnapshot(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    edits: cloneEdits(snapshot.edits),
    images: cloneImages(snapshot.images),
    newBlocks: cloneNewBlocks(snapshot.newBlocks),
  };
}

function sameRect(a: ImageRect, b: ImageRect): boolean {
  return (
    Math.abs(a.x - b.x) < 0.00001 &&
    Math.abs(a.y - b.y) < 0.00001 &&
    Math.abs(a.width - b.width) < 0.00001 &&
    Math.abs(a.height - b.height) < 0.00001
  );
}

function imagesEqual(a: InsertedImage[], b: InsertedImage[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((image, index) => {
    const other = b[index]!;
    return (
      image.id === other.id &&
      image.pageIndex === other.pageIndex &&
      image.name === other.name &&
      image.rotation === other.rotation &&
      Math.abs(image.opacity - other.opacity) < 0.00001 &&
      image.layer === other.layer &&
      image.bytes === other.bytes &&
      image.url === other.url &&
      sameRect(image, other)
    );
  });
}

function sameSnapshot(a: WorkspaceSnapshot, b: WorkspaceSnapshot): boolean {
  return editsEqual(a.edits, b.edits) && imagesEqual(a.images, b.images) && newBlocksEqual(a.newBlocks, b.newBlocks);
}

function isModified(block: ExtractedTextBlock, edit: EditState | undefined): boolean {
  if (!edit) return false;
  // Un cuadro de texto nuevo solo cuenta como cambio cuando tiene contenido.
  if (block.isNew) return edit.text.trim().length > 0;
  // Región de flujo (varios párrafos unificados): cambia si se elimina, o si cambia el texto o su formato.
  if (block.isRegion) {
    if (edit.deleted) return true;
    return (
      edit.text !== block.text ||
      edit.fontSize !== block.fontSize ||
      edit.family !== block.family ||
      edit.bold !== block.bold ||
      edit.italic !== block.italic ||
      edit.underline ||
      edit.strikethrough ||
      edit.align !== block.align ||
      Math.abs(edit.lineHeightFactor - block.lineHeightFactor) > 0.005 ||
      edit.color.toUpperCase() !== block.color.toUpperCase() ||
      edit.coverColor.toUpperCase() !== block.coverColor.toUpperCase() ||
      !edit.keepOriginalFont ||
      edit.systemFamily !== null
    );
  }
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
  // Los cuadros nuevos, las regiones de flujo y los textos ya editados se
  // dibujan con el alto que ocupa su contenido actual (no el original): así,
  // si el texto se acorta, los párrafos siguientes suben justo debajo y no
  // quedan huecos blancos ni texto superpuesto. El texto original se tapa con
  // una máscara aparte.
  if (block.isNew || block.isRegion) return { top: block.y, paddingTop: 0, minHeight: 8 };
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
    minHeight: 8,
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
  placeholder?: string;
}

function BlockTextarea({ block, edit, scale, assignRef, onTextChange, onFocus, onBlur, onEscape, placeholder }: BlockTextareaProps) {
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
    edit.transparentBackground,
    edit.keepOriginalFont,
    block.width,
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
    backgroundColor: edit.transparentBackground ? 'transparent' : edit.coverColor,
    caretColor: 'var(--blue)',
  };

  return (
    <textarea
      ref={(element) => {
        localRef.current = element;
        assignRef(element);
      }}
      id={`text-edit-${block.id}`}
      className={`text-block-editor ${block.isNew ? 'is-new-text' : 'is-inline-text'}`}
      style={style}
      defaultValue={edit.text}
      wrap="soft"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      placeholder={placeholder}
      aria-label={block.isNew ? `Editar cuadro de texto nuevo${edit.text.trim() ? `: ${snippet(edit.text)}` : ''}` : `Editar texto: ${snippet(block.text)}`}
      onInput={(event) => {
        onTextChange(block.id, event.currentTarget.value);
        resize();
      }}
      onClick={(event) => {
        const element = event.currentTarget;
        // En regiones unificadas los párrafos se separan con líneas en blanco para
        // reproducir el espaciado original. Si se pulsa en ese hueco (que parece
        // vacío), el cursor se lleva al final del párrafo anterior o al inicio del
        // siguiente según la mitad pulsada, en vez de dejar escribir caracteres
        // sueltos en una línea en blanco intermedia.
        window.setTimeout(() => {
          const value = element.value;
          const start = element.selectionStart;
          if (start !== element.selectionEnd) return;
          if (start <= 0 || start >= value.length) return;
          if (value[start - 1] !== '\n' || value[start] !== '\n') return;
          let runStart = start - 1;
          while (runStart > 0 && value[runStart - 1] === '\n') runStart -= 1;
          let runEnd = start;
          while (runEnd + 1 < value.length && value[runEnd + 1] === '\n') runEnd += 1;
          const advances = runEnd - runStart;
          const target = start - runStart <= advances / 2 ? runStart : runEnd + 1;
          element.setSelectionRange(target, target);
        }, 0);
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
  const stageScrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCaretRef = useRef<{ start: number; end: number } | null>(null);
  const attemptedPages = useRef<Set<number>>(new Set());

  const [pageIndex, setPageIndex] = useState(0);
  const [blocksByPage, setBlocksByPage] = useState<PageBlocks>({});
  const [pageRotations, setPageRotations] = useState<Record<number, number>>({});
  const [loadingPage, setLoadingPage] = useState(true);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [edits, setEdits] = useState<EditMap>({});
  const [images, setImages] = useState<InsertedImage[]>([]);
  const [newBlocks, setNewBlocks] = useState<ExtractedTextBlock[]>([]);
  const [past, setPast] = useState<WorkspaceSnapshot[]>([]);
  const [future, setFuture] = useState<WorkspaceSnapshot[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const [draggingImageId, setDraggingImageId] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState(0);
  const [stageWidth, setStageWidth] = useState(0);
  // Espacio útil (sin relleno) del marco con scroll para ajustar la página completa.
  const [stageViewport, setStageViewport] = useState({ width: 0, height: 0 });
  const [pageSize, setPageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [wordFonts, setWordFonts] = useState<WordFontFamily[]>([]);
  const [loadingFonts, setLoadingFonts] = useState(true);

  const editsRef = useRef<EditMap>({});
  const imagesRef = useRef<InsertedImage[]>([]);
  const newBlocksRef = useRef<ExtractedTextBlock[]>([]);
  const activeSnapshotRef = useRef<WorkspaceSnapshot>({ edits: {}, images: [], newBlocks: [] });
  const pastRef = useRef<WorkspaceSnapshot[]>([]);
  const futureRef = useRef<WorkspaceSnapshot[]>([]);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const selectedImageIdRef = useRef<string | null>(null);
  selectedImageIdRef.current = selectedImageId;
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const imageGestureRef = useRef<WorkspaceSnapshot | null>(null);
  const imageDragRef = useRef<{
    id: string;
    mode: 'move' | ImageHandle;
    startX: number;
    startY: number;
    origin: ImageRect;
    pageWidthPx: number;
    pageHeightPx: number;
  } | null>(null);
  const createdUrlsRef = useRef<Set<string>>(new Set());
  const textDragRef = useRef<{
    id: string;
    mode: 'move' | 'width';
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originWidth: number;
    moved: boolean;
    pageWidthPx: number;
    pageHeightPx: number;
    pageWidthPt: number;
    pageHeightPt: number;
  } | null>(null);
  const suppressTextClickUntilRef = useRef(0);

  const updateHistory = useCallback((nextPast: WorkspaceSnapshot[], nextFuture: WorkspaceSnapshot[]) => {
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
    imagesRef.current = [];
    newBlocksRef.current = [];
    activeSnapshotRef.current = { edits: {}, images: [], newBlocks: [] };
    pastRef.current = [];
    futureRef.current = [];
    imageGestureRef.current = null;
    imageDragRef.current = null;
    textDragRef.current = null;
    for (const url of createdUrlsRef.current) URL.revokeObjectURL(url);
    createdUrlsRef.current.clear();
    setBlocksByPage({});
    setPageRotations({});
    setEdits({});
    setImages([]);
    setNewBlocks([]);
    setPast([]);
    setFuture([]);
    setSelectedId(null);
    setSelectedImageId(null);
    setDraggingImageId(null);
    setResetToken((value) => value + 1);
    setPageIndex(0);
    setExtractError(null);
    setLoadingPage(true);
  }, [file.id]);

  // Liberar las vistas previas de las imágenes al salir del editor.
  useEffect(() => {
    const urls = createdUrlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  // Si deshacer/rehacer elimina la imagen seleccionada, se vuelve al panel de texto.
  useEffect(() => {
    if (selectedImageId && !images.some((image) => image.id === selectedImageId)) {
      setSelectedImageId(null);
    }
  }, [images, selectedImageId]);

  // Rotación de cada página: el flujo de párrafos solo se aplica a páginas sin girar
  // (en páginas con /Rotate no se puede quitar el texto original del content stream).
  useEffect(() => {
    const doc = pdfState.doc;
    if (!doc || pdfState.forKey !== file.id) return;
    let cancelled = false;
    void doc
      .getPage(pageIndex + 1)
      .then((page) => {
        if (cancelled) return;
        const rotation = (((page.rotate ?? 0) % 360) + 360) % 360;
        setPageRotations((current) => (current[pageIndex] === rotation ? current : { ...current, [pageIndex]: rotation }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [file.id, pageIndex, pdfState.doc, pdfState.forKey]);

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

  // Medir el marco de la página (ancho útil y alto máximo visible, el mismo
  // min(72vh, 920px) de `.text-stage-scroll`) para mostrar la hoja completa sin
  // necesidad de hacer scroll cuando el zoom está en «Ajuste».
  useEffect(() => {
    const node = stageScrollRef.current;
    if (!node) return;
    const update = () => {
      const style = window.getComputedStyle(node);
      const padX = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
      const padY = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
      // Además del alto máximo del marco (min(72vh, 920px) en CSS), se descuenta
      // lo que ocupa la cabecera para que la hoja entera quepa en la ventana sin
      // tener que hacer scroll ni dentro del marco ni en la página.
      const topInDocument = node.getBoundingClientRect().top + window.scrollY;
      const visibleHeight = window.innerHeight - topInDocument - 12;
      const maxHeight = Math.max(260, Math.min(window.innerHeight * 0.72, 920, visibleHeight));
      setStageViewport({
        width: Math.max(0, node.clientWidth - padX),
        height: Math.max(0, maxHeight - padY),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [pageIndex, pdfState.doc]);

  const currentBlocks = blocksByPage[pageIndex] ?? [];

  // Regiones de flujo: párrafos consecutivos con el mismo estilo que se editan
  // como un solo texto continuo, como en Word.
  const flowRegionsByPage = useMemo(() => {
    const result = new Map<number, FlowRegionsResult>();
    for (const [key, blocks] of Object.entries(blocksByPage)) {
      if (blocks.length > 0) result.set(Number(key), buildFlowRegions(blocks));
    }
    return result;
  }, [blocksByPage]);
  const regionByBlockId = useMemo(() => {
    const map = new Map<string, FlowRegion>();
    for (const result of flowRegionsByPage.values()) {
      for (const [blockId, region] of result.byBlockId) map.set(blockId, region);
    }
    return map;
  }, [flowRegionsByPage]);
  const regionById = useMemo(() => {
    const map = new Map<string, FlowRegion>();
    for (const result of flowRegionsByPage.values()) {
      for (const [id, region] of result.byId) map.set(id, region);
    }
    return map;
  }, [flowRegionsByPage]);
  const regionByBlockIdRef = useRef(regionByBlockId);
  regionByBlockIdRef.current = regionByBlockId;

  // Unidades de flujo por página: cada región sustituye a sus bloques miembros.
  const flowUnitsByPage = useMemo(() => {
    const result = new Map<number, ExtractedTextBlock[]>();
    for (const [key, blocks] of Object.entries(blocksByPage)) {
      if (blocks.length === 0) continue;
      const page = Number(key);
      const regionsResult = flowRegionsByPage.get(page);
      const units: ExtractedTextBlock[] = [];
      const seenRegions = new Set<string>();
      for (const block of blocks) {
        const region = regionsResult?.byBlockId.get(block.id);
        if (region) {
          if (seenRegions.has(region.id)) continue;
          seenRegions.add(region.id);
          // El alto de la unidad cubre la extensión original de la región para
          // decidir qué párrafos de debajo son de su misma columna.
          units.push({ ...region.block, height: Math.max(region.block.height, region.originalBottom - region.block.y) });
        } else {
          units.push(block);
        }
      }
      result.set(page, units);
    }
    return result;
  }, [blocksByPage, flowRegionsByPage]);

  // Flujo tipo Word: si un texto crece o se acorta, las unidades siguientes de su
  // misma columna se desplazan lo necesario (títulos superiores, pies e imágenes
  // se quedan donde estaban). No se aplica en páginas giradas.
  const flowShiftsByPage = useMemo(() => {
    const result = new Map<number, Map<string, number>>();
    for (const [key, units] of flowUnitsByPage) {
      const page = Number(key);
      if ((pageRotations[page] ?? 0) !== 0 || units.length === 0) continue;
      const shifts = computeFlowShifts<EditState>(units, edits, units[0]!.pageHeight, isModified);
      if (shifts.size > 0) result.set(page, shifts);
    }
    return result;
  }, [flowUnitsByPage, edits, pageRotations]);

  // Bloques originales con la posición ya desplazada por el flujo.
  const effectiveBlocksByPage = useMemo(() => {
    const result: Record<number, ExtractedTextBlock[]> = {};
    for (const [key, blocks] of Object.entries(blocksByPage)) {
      const page = Number(key);
      const pageShifts = flowShiftsByPage.get(page);
      result[page] = blocks.map((block) => {
        const region = regionByBlockId.get(block.id);
        const shift = pageShifts?.get(region ? region.id : block.id) ?? 0;
        if (!shift) return block;
        return {
          ...block,
          y: block.y + shift,
          firstBaselineY: block.firstBaselineY + shift,
          lines: block.lines.map((line) => ({ ...line, baselineY: line.baselineY + shift })),
        };
      });
    }
    return result;
  }, [blocksByPage, flowShiftsByPage, regionByBlockId]);

  // Bloques sintéticos de cada región con su posición efectiva.
  const effectiveRegionsByPage = useMemo(() => {
    const result = new Map<number, Map<string, ExtractedTextBlock>>();
    for (const [key, regionsResult] of flowRegionsByPage) {
      const page = Number(key);
      const map = new Map<string, ExtractedTextBlock>();
      for (const region of regionsResult.regions) {
        const shift = flowShiftsByPage.get(page)?.get(region.id) ?? 0;
        map.set(region.id, shift ? { ...region.block, y: region.block.y + shift, firstBaselineY: region.block.firstBaselineY + shift } : region.block);
      }
      result.set(page, map);
    }
    return result;
  }, [flowRegionsByPage, flowShiftsByPage]);

  const blockById = useMemo(() => {
    const lookup: Record<string, ExtractedTextBlock> = {};
    for (const blocks of Object.values(effectiveBlocksByPage)) {
      for (const block of blocks) lookup[block.id] = block;
    }
    for (const map of effectiveRegionsByPage.values()) {
      for (const [id, block] of map) lookup[id] = block;
    }
    for (const block of newBlocks) lookup[block.id] = block;
    return lookup;
  }, [effectiveBlocksByPage, effectiveRegionsByPage, newBlocks]);
  const blockByIdRef = useRef(blockById);
  blockByIdRef.current = blockById;

  // Si deshacer/rehacer elimina el cuadro de texto seleccionado, se cierra el inspector.
  useEffect(() => {
    if (selectedId && !blockById[selectedId]) setSelectedId(null);
  }, [blockById, selectedId]);

  const pageWidthPt = pageSize.width || currentBlocks[0]?.pageWidth || 595.28;
  const pageHeightPt = pageSize.height || currentBlocks[0]?.pageHeight || 841.89;
  const pageScale = stageWidth > 0 && pageWidthPt > 0 ? stageWidth / pageWidthPt : 0;
  // Lista de bloques originales (desplazados) + cuadros nuevos.
  const pageBlocks = useMemo(
    () => [...(effectiveBlocksByPage[pageIndex] ?? []), ...newBlocks.filter((block) => block.pageIndex === pageIndex)],
    [effectiveBlocksByPage, newBlocks, pageIndex],
  );

  // Lista del panel derecho: cada región de flujo aparece como un solo texto
  // (sus párrafos unificados) en lugar de repetirse bloque a bloque.
  const pageListItems = useMemo(() => {
    const regionsResult = flowRegionsByPage.get(pageIndex);
    const effectiveRegions = effectiveRegionsByPage.get(pageIndex);
    const effectiveBlocks = new Map((effectiveBlocksByPage[pageIndex] ?? []).map((block) => [block.id, block]));
    const items: ExtractedTextBlock[] = [];
    const seenRegions = new Set<string>();
    for (const raw of currentBlocks) {
      const region = regionsResult?.byBlockId.get(raw.id);
      if (region) {
        if (seenRegions.has(region.id)) continue;
        seenRegions.add(region.id);
        items.push(effectiveRegions?.get(region.id) ?? region.block);
      } else {
        items.push(effectiveBlocks.get(raw.id) ?? raw);
      }
    }
    items.push(...newBlocks.filter((block) => block.pageIndex === pageIndex));
    return items;
  }, [currentBlocks, flowRegionsByPage, effectiveRegionsByPage, effectiveBlocksByPage, newBlocks, pageIndex]);

  // Elementos que se dibujan en la página: bloques sueltos y regiones activas o
  // seleccionadas (que sustituyen a sus párrafos). Los cuadros nuevos van aparte.
  const renderItemsByPage = useMemo(() => {
    const effectiveLookupByPage = new Map<number, Map<string, ExtractedTextBlock>>();
    for (const [key, blocks] of Object.entries(effectiveBlocksByPage)) {
      effectiveLookupByPage.set(Number(key), new Map(blocks.map((block) => [block.id, block])));
    }
    const result = new Map<number, RenderItem[]>();
    for (const [key, blocks] of Object.entries(blocksByPage)) {
      const page = Number(key);
      const regionsResult = flowRegionsByPage.get(page);
      const lookup = effectiveLookupByPage.get(page);
      const items: RenderItem[] = [];
      const seenRegions = new Set<string>();
      for (const raw of blocks) {
        const region = regionsResult?.byBlockId.get(raw.id);
        if (region) {
          const active = Boolean(edits[region.id] && isModified(region.block, edits[region.id]));
          const selected = selectedId === region.id;
          if (active || selected) {
            if (!seenRegions.has(region.id)) {
              seenRegions.add(region.id);
              items.push({ kind: 'region', region, block: effectiveRegionsByPage.get(page)?.get(region.id) ?? region.block });
            }
          } else {
            items.push({ kind: 'block', block: lookup?.get(raw.id) ?? raw });
          }
        } else {
          items.push({ kind: 'block', block: lookup?.get(raw.id) ?? raw });
        }
      }
      result.set(page, items);
    }
    return result;
  }, [blocksByPage, flowRegionsByPage, effectiveBlocksByPage, effectiveRegionsByPage, edits, selectedId]);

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
  const editedExistingCount = modifiedList.filter((item) => !item.block.isNew).length;
  const newTextCount = modifiedList.filter((item) => item.block.isNew && !item.edit.deleted).length;

  const selectedImage = selectedImageId ? (images.find((image) => image.id === selectedImageId) ?? null) : null;
  const pageImages = useMemo(() => images.filter((image) => image.pageIndex === pageIndex), [images, pageIndex]);
  // Las imágenes «detrás» se pintan bajo el lienzo transparente de la página (y
  // por tanto debajo del texto original); las «delante», encima de todo.
  const backImages = pageImages.filter((image) => image.layer === 'back');
  const frontImages = pageImages.filter((image) => image.layer === 'front');
  // Si la imagen seleccionada está «detrás», se dibuja en su capa real y encima
  // se superpone solo el marco de selección con sus tiradores.
  const editingBackImage =
    selectedImage && selectedImage.layer === 'back' && selectedImage.pageIndex === pageIndex
      ? selectedImage
      : null;

  const commitPendingText = useCallback(() => {
    let working = editsRef.current;
    let removedUntouched = false;
    const cleaned: EditMap = {};
    for (const [id, edit] of Object.entries(working)) {
      const block = blockByIdRef.current[id];
      // Un cuadro nuevo vacío conserva sus ajustes de formato aunque aún no tenga texto;
      // solo se descarta si sigue exactamente como recién creado.
      const untouched = block ? (block.isNew ? sameEdit(edit, makeEdit(block)) : !isModified(block, edit)) : false;
      if (untouched) {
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
    if (!editsEqual(working, activeSnapshotRef.current.edits)) {
      const snapshot = cloneSnapshot(activeSnapshotRef.current);
      updateHistory([...pastRef.current.slice(-29), snapshot], []);
      activeSnapshotRef.current = {
        edits: cloneEdits(working),
        images: cloneImages(imagesRef.current),
        newBlocks: cloneNewBlocks(newBlocksRef.current),
      };
    }
  }, [updateHistory]);

  const handleBlur = useCallback(() => {
    commitPendingText();
  }, [commitPendingText]);

  const handleFocus = useCallback(() => {
    activeSnapshotRef.current = cloneSnapshot({
      edits: editsRef.current,
      images: imagesRef.current,
      newBlocks: newBlocksRef.current,
    });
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
      setSelectedImageId(null);
      if (selectedIdRef.current === id) {
        const element = textareaRef.current;
        element?.focus({ preventScroll: true });
        return;
      }
      // Si había otro bloque seleccionado, perder el foco confirma su edición.
      if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
      discardEmptyNewText(id);
      activeSnapshotRef.current = cloneSnapshot({
        edits: editsRef.current,
        images: imagesRef.current,
        newBlocks: newBlocksRef.current,
      });
      setSelectedId(id);
      window.setTimeout(() => {
        document.getElementById(`text-edit-${id}`)?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }, 30);
    },
    [],
  );

  /**
   * Descarta los cuadros de texto nuevos que se han quedado vacíos (y sin
   * formato personalizado) al salir de ellos: así no quedan marcadores
   * «Escribe aquí…» sueltos por la página cuando se hace clic en otro sitio.
   */
  const discardEmptyNewText = useCallback((keepId?: string | null) => {
    const blocks = newBlocksRef.current;
    if (blocks.length === 0) return;
    const currentEdits = editsRef.current;
    let changed = false;
    let nextEdits = currentEdits;
    const nextBlocks = blocks.filter((block) => {
      if (block.id === keepId) return true;
      const edit = currentEdits[block.id];
      if (edit && edit.text.trim().length > 0) return true;
      if (edit && !sameEdit(edit, makeEdit(block))) return true;
      changed = true;
      if (edit) {
        if (nextEdits === currentEdits) nextEdits = { ...currentEdits };
        delete nextEdits[block.id];
      }
      return false;
    });
    if (!changed) return;
    newBlocksRef.current = nextBlocks;
    editsRef.current = nextEdits;
    setNewBlocks(nextBlocks);
    setEdits(nextEdits);
  }, []);

  const endTextEditing = useCallback(() => {
    discardEmptyNewText();
    setSelectedId(null);
  }, [discardEmptyNewText]);

  const clearSelection = useCallback(() => {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    discardEmptyNewText();
    setSelectedId(null);
    setSelectedImageId(null);
  }, [discardEmptyNewText]);

  /**
   * Clic sobre un texto original: si pertenece a una región de flujo se abre la
   * edición de toda la región (párrafos unificados) con el cursor en el punto
   * pulsado; si es un bloque suelto, se edita ese bloque igualmente en el punto.
   */
  const selectBlockAtHit = (block: ExtractedTextBlock, event: ReactMouseEvent<HTMLButtonElement>) => {
    const stage = stageRef.current;
    const region = regionByBlockIdRef.current.get(block.id);
    const currentEdit = editsRef.current[block.id];
    const pristine = !currentEdit || (currentEdit.text === block.text && !currentEdit.deleted);
    pendingCaretRef.current = null;
    if (pristine && !block.isNew && stage) {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const vx = ((event.clientX - rect.left) / rect.width) * pageWidthPt;
        const vy = ((event.clientY - rect.top) / rect.height) * pageHeightPt;
        const style = currentEdit ?? makeEdit(block);
        if (region) {
          const location = caretLocationFromPoint(block, style, vx, vy);
          const lineStart = location ? region.lineStarts[block.id]?.[location.lineIndex] : undefined;
          if (location && lineStart !== undefined) {
            const index = lineStart + location.offset;
            pendingCaretRef.current = { start: index, end: index };
          }
        } else {
          const index = caretIndexFromPoint(block, style, vx, vy);
          if (index !== null) pendingCaretRef.current = { start: index, end: index };
        }
      }
    }
    selectBlock(region ? region.id : block.id);
  };

  /**
   * Clic sobre un texto ya modificado (vista previa): abre la edición y coloca
   * el cursor en la línea y el carácter más cercanos al punto pulsado, en vez
   * de mandarlo siempre al final del bloque.
   */
  const beginEditAtPoint = (block: ExtractedTextBlock, edit: EditState, event: ReactMouseEvent<HTMLElement>) => {
    const stage = stageRef.current;
    pendingCaretRef.current = null;
    if (stage) {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const vx = ((event.clientX - rect.left) / rect.width) * pageWidthPt;
        const vy = ((event.clientY - rect.top) / rect.height) * pageHeightPt;
        const index = caretIndexFromFlowPoint(block, edit, vx, vy);
        if (index !== null) pendingCaretRef.current = { start: index, end: index };
      }
    }
    selectBlock(block.id);
  };

  /** Clic en la lista de textos: si el bloque pertenece a una región, se abre la región. */
  const selectListBlock = (block: ExtractedTextBlock) => {
    const region = regionByBlockIdRef.current.get(block.id);
    if (region) {
      const start = region.lineStarts[block.id]?.[0] ?? 0;
      pendingCaretRef.current = { start, end: start };
      selectBlock(region.id);
    } else {
      pendingCaretRef.current = null;
      selectBlock(block.id);
    }
  };

  // Enfocar el textarea al seleccionar un bloque o al deshacer/rehacer. Si se ha
  // hecho clic en un punto del texto, el cursor se coloca ahí (como en Word).
  useEffect(() => {
    if (!selectedId) return;
    const element = textareaRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const pending = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const length = element.value.length;
    const start = pending ? Math.max(0, Math.min(pending.start, length)) : length;
    const end = pending ? Math.max(0, Math.min(pending.end, length)) : length;
    try {
      element.setSelectionRange(start, end);
    } catch {
      // Algunos navegadores no permiten seleccionar mientras el elemento se acaba de montar.
    }
  }, [selectedId, resetToken]);

  const snapshotNow = useCallback(
    (): WorkspaceSnapshot => ({
      edits: cloneEdits(editsRef.current),
      images: cloneImages(imagesRef.current),
      newBlocks: cloneNewBlocks(newBlocksRef.current),
    }),
    [],
  );

  const pushPast = useCallback(
    (snapshot: WorkspaceSnapshot) => {
      updateHistory([...pastRef.current.slice(-29), cloneSnapshot(snapshot)], []);
    },
    [updateHistory],
  );

  const setActiveFromRefs = useCallback(
    (nextEdits: EditMap, nextImages: InsertedImage[], nextNewBlocks: ExtractedTextBlock[] = newBlocksRef.current) => {
      activeSnapshotRef.current = {
        edits: cloneEdits(nextEdits),
        images: cloneImages(nextImages),
        newBlocks: cloneNewBlocks(nextNewBlocks),
      };
    },
    [],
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
      pushPast(activeSnapshotRef.current);
      const next: EditMap = { ...current, [id]: updated };
      editsRef.current = next;
      setEdits(next);
      setActiveFromRefs(next, imagesRef.current, newBlocksRef.current);
      op.setError(null);
    },
    [op, pushPast, setActiveFromRefs],
  );

  /* ----------------------------- Imágenes ----------------------------- */

  const applyImages = useCallback(
    (updater: (current: InsertedImage[]) => InsertedImage[]) => {
      const current = imagesRef.current;
      const next = updater(current);
      if (next === current || imagesEqual(current, next)) return;
      pushPast(activeSnapshotRef.current);
      imagesRef.current = next;
      setImages(next);
      setActiveFromRefs(editsRef.current, next, newBlocksRef.current);
      op.setError(null);
    },
    [op, pushPast, setActiveFromRefs],
  );

  /** Cambia una imagen sin registrar historial (arrastre u opacidad en curso). */
  const patchImageLive = useCallback((id: string, patch: Partial<InsertedImage>) => {
    const current = imagesRef.current;
    let changed = false;
    const next = current.map((image) => {
      if (image.id !== id) return image;
      changed = true;
      return { ...image, ...patch };
    });
    if (!changed) return;
    imagesRef.current = next;
    setImages(next);
  }, []);

  /* ------------------- Cuadros de texto nuevos ----------------------- */

  /** Cambia la geometría de un cuadro nuevo sin registrar historial (arrastre en curso). */
  const patchNewBlockLive = useCallback((id: string, patch: Partial<ExtractedTextBlock>) => {
    const current = newBlocksRef.current;
    let changed = false;
    const next = current.map((block) => {
      if (block.id !== id) return block;
      changed = true;
      return { ...block, ...patch };
    });
    if (!changed) return;
    newBlocksRef.current = next;
    setNewBlocks(next);
  }, []);

  /** Sustituye los cuadros nuevos (y opcionalmente las ediciones) como un paso de historial. */
  const commitNewBlocks = useCallback(
    (nextBlocks: ExtractedTextBlock[], nextEdits: EditMap = editsRef.current) => {
      pushPast(activeSnapshotRef.current);
      newBlocksRef.current = nextBlocks;
      editsRef.current = nextEdits;
      setNewBlocks(nextBlocks);
      setEdits(nextEdits);
      setActiveFromRefs(nextEdits, imagesRef.current, nextBlocks);
      op.setError(null);
    },
    [op, pushPast, setActiveFromRefs],
  );

  const addNewTextBlock = () => {
    if (op.busy) return;
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    discardEmptyNewText();
    setSelectedImageId(null);
    setSelectedId(null);
    const indexOnPage = newBlocksRef.current.filter((block) => block.pageIndex === pageIndex).length;
    const block = makeNewTextBlock(pageIndex, pageWidthPt, pageHeightPt, indexOnPage);
    commitNewBlocks([...newBlocksRef.current, block]);
    setSelectedId(block.id);
  };

  /**
   * Doble clic en una zona vacía de la página: crea ahí mismo un cuadro de texto
   * nuevo y transparente, listo para escribir (como escribir en una hoja en blanco).
   */
  const addNewTextBlockAt = (vx: number, vy: number) => {
    if (op.busy || loadingPage) return;
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    discardEmptyNewText();
    setSelectedImageId(null);
    setSelectedId(null);
    const indexOnPage = newBlocksRef.current.filter((block) => block.pageIndex === pageIndex).length;
    const base = makeNewTextBlock(pageIndex, pageWidthPt, pageHeightPt, indexOnPage);
    const width = Math.max(90, Math.min(Math.round(pageWidthPt * 0.55), Math.round(pageWidthPt - vx - 16)));
    const x = Math.max(8, Math.min(Math.round(vx - 4), Math.max(8, pageWidthPt - width - 8)));
    const y = Math.max(12, Math.min(Math.round(vy - NEW_TEXT_FONT_SIZE * 0.9), Math.max(12, pageHeightPt - 48)));
    const block: ExtractedTextBlock = {
      ...base,
      x,
      y,
      width,
      firstBaselineY: y + NEW_TEXT_FONT_SIZE * 0.9,
      align: 'left',
    };
    commitNewBlocks([...newBlocksRef.current, block]);
    setSelectedId(block.id);
  };

  const deleteNewTextBlock = (id: string) => {
    if (!newBlocksRef.current.some((block) => block.id === id)) return;
    const nextEdits = { ...editsRef.current };
    delete nextEdits[id];
    commitNewBlocks(
      newBlocksRef.current.filter((block) => block.id !== id),
      nextEdits,
    );
    setSelectedId((current) => (current === id ? null : current));
  };

  const startNewTextDrag = (event: ReactPointerEvent<HTMLElement>, block: ExtractedTextBlock, mode: 'move' | 'width') => {
    if (op.busy || event.button !== 0) return;
    event.stopPropagation();
    if (mode === 'width') event.preventDefault();
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    textDragRef.current = {
      id: block.id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      originX: block.x,
      originY: block.y,
      originWidth: block.width,
      moved: false,
      pageWidthPx: Math.max(1, rect.width),
      pageHeightPx: Math.max(1, rect.height),
      pageWidthPt,
      pageHeightPt,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Algunos navegadores no admiten captura; el arrastre sigue funcionando.
    }
  };

  const onNewTextPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = textDragRef.current;
    if (!drag) return;
    const dxPx = event.clientX - drag.startX;
    const dyPx = event.clientY - drag.startY;
    if (!drag.moved) {
      // Un clic sin arrastre selecciona el cuadro para escribir; solo se mueve si supera el umbral.
      // El tirador de ancho siempre arrastra (no distingue clic de arrastre).
      if (drag.mode !== 'width' && Math.hypot(dxPx, dyPx) < 5) return;
      drag.moved = true;
      beginEditGesture();
      if (selectedIdRef.current !== drag.id) setSelectedId(null);
    }
    const dxPt = (dxPx / drag.pageWidthPx) * drag.pageWidthPt;
    const dyPt = (dyPx / drag.pageHeightPx) * drag.pageHeightPt;
    if (drag.mode === 'move') {
      patchNewBlockLive(drag.id, {
        x: Math.round(clamp(drag.originX + dxPt, 0, Math.max(0, drag.pageWidthPt - drag.originWidth))),
        y: Math.round(clamp(drag.originY + dyPt, 0, Math.max(0, drag.pageHeightPt - 28))),
      });
    } else {
      patchNewBlockLive(drag.id, {
        width: Math.round(clamp(drag.originWidth + dxPt, NEW_TEXT_MIN_WIDTH_PT, Math.max(NEW_TEXT_MIN_WIDTH_PT, drag.pageWidthPt - drag.originX))),
      });
    }
  };

  const onNewTextPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = textDragRef.current;
    if (!drag) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Sin captura activa.
    }
    textDragRef.current = null;
    if (!drag.moved) return;
    suppressTextClickUntilRef.current = performance.now() + 180;
    commitEditGesture();
    if (drag.mode === 'move' && selectedIdRef.current !== drag.id) selectBlock(drag.id);
  };

  const beginImageGesture = useCallback(() => {
    if (!imageGestureRef.current) imageGestureRef.current = cloneSnapshot(snapshotNow());
  }, [snapshotNow]);

  /** Cierra un arrastre/deslizamiento: un solo paso de historial si hubo cambio. */
  const commitImageGesture = useCallback(() => {
    const base = imageGestureRef.current;
    if (!base) return;
    imageGestureRef.current = null;
    const now = snapshotNow();
    if (sameSnapshot(base, now)) return;
    pushPast(base);
    activeSnapshotRef.current = now;
  }, [pushPast, snapshotNow]);

  const beginEditGesture = beginImageGesture;
  const commitEditGesture = commitImageGesture;

  const selectImage = useCallback(
    (id: string) => {
      const image = imagesRef.current.find((item) => item.id === id);
      if (!image) return;
      if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
      setSelectedId(null);
      if (image.pageIndex !== pageIndex) {
        op.setError(null);
        setPageSize({ width: 0, height: 0 });
        setPageIndex(image.pageIndex);
      }
      setSelectedImageId(id);
    },
    [op, pageIndex],
  );

  const handleImageInput = async (selectedFile: File | null | undefined) => {
    if (!selectedFile) return;
    op.setError(null);
    try {
      const prepared = await prepareImageFile(selectedFile);
      const indexOnPage = imagesRef.current.filter((image) => image.pageIndex === pageIndex).length;
      const aspect = prepared.naturalWidth / prepared.naturalHeight;
      const rect = initialImageRect(aspect, pageWidthPt, pageHeightPt, indexOnPage);
      const image: InsertedImage = {
        id: newId('img'),
        pageIndex,
        name: selectedFile.name || 'Imagen',
        ...rect,
        rotation: 0,
        opacity: 1,
        layer: 'front',
        bytes: prepared.bytes,
        mime: prepared.mime,
        naturalWidth: prepared.naturalWidth,
        naturalHeight: prepared.naturalHeight,
        url: prepared.url,
        initial: { ...rect, rotation: 0, opacity: 1, layer: 'front' },
      };
      createdUrlsRef.current.add(prepared.url);
      if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
      applyImages((list) => [...list, image]);
      setSelectedId(null);
      setSelectedImageId(image.id);
    } catch (error) {
      op.setError(error instanceof Error ? error.message : 'No se pudo insertar la imagen.');
    }
  };

  const deleteImage = useCallback(
    (id: string) => {
      if (!imagesRef.current.some((image) => image.id === id)) return;
      applyImages((list) => list.filter((image) => image.id !== id));
      setSelectedImageId((current) => (current === id ? null : current));
    },
    [applyImages],
  );

  const duplicateImage = useCallback(
    (id: string) => {
      const source = imagesRef.current.find((image) => image.id === id);
      if (!source) return;
      const rect = duplicateImageRect(source);
      const copy: InsertedImage = {
        ...source,
        id: newId('img'),
        name: source.name.replace(/(\.[a-z0-9]+)?$/i, ' (copia)$1'),
        ...rect,
        // «Restablecer» en la copia vuelve al estado en que se duplicó.
        initial: { ...rect, rotation: source.rotation, opacity: source.opacity, layer: source.layer },
      };
      applyImages((list) => [...list, copy]);
      setSelectedImageId(copy.id);
    },
    [applyImages],
  );

  const rotateImage = (id: string, delta: 90 | -90) => {
    const image = imagesRef.current.find((item) => item.id === id);
    if (!image) return;
    const rotated = rotateImageQuarter(image, delta, pageWidthPt, pageHeightPt);
    applyImages((list) =>
      list.map((item) => (item.id === id ? { ...item, ...rotated.rect, rotation: rotated.rotation } : item)),
    );
  };

  const setImageLayer = (id: string, layer: ImageLayer) => {
    applyImages((list) =>
      list.map((item) => (item.id === id && item.layer !== layer ? { ...item, layer } : item)),
    );
  };

  const previewImageOpacity = (id: string, opacity: number) => {
    beginImageGesture();
    patchImageLive(id, { opacity: clamp(opacity, 0.1, 1) });
  };

  const resizeImageWidth = (id: string, width: number) => {
    const image = imagesRef.current.find((item) => item.id === id);
    if (!image) return;
    const rect = resizeImageToWidth(image, width, pageWidthPt, pageHeightPt);
    applyImages((list) => list.map((item) => (item.id === id ? { ...item, ...rect } : item)));
  };

  const resizeImageHeight = (id: string, height: number) => {
    const image = imagesRef.current.find((item) => item.id === id);
    if (!image) return;
    const rect = resizeImageToHeight(image, height, pageWidthPt, pageHeightPt);
    applyImages((list) => list.map((item) => (item.id === id ? { ...item, ...rect } : item)));
  };

  const resetImage = (id: string) => {
    const image = imagesRef.current.find((item) => item.id === id);
    if (!image) return;
    applyImages((list) =>
      list.map((item) => (item.id === id ? { ...item, ...image.initial } : item)),
    );
  };

  const startImageDrag = (event: ReactPointerEvent<HTMLElement>, image: InsertedImage, mode: 'move' | ImageHandle) => {
    if (op.busy) return;
    event.stopPropagation();
    event.preventDefault();
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (selectedImageIdRef.current !== image.id) {
      setSelectedId(null);
      setSelectedImageId(image.id);
    }
    imageDragRef.current = {
      id: image.id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      origin: { x: image.x, y: image.y, width: image.width, height: image.height },
      pageWidthPx: Math.max(1, rect.width),
      pageHeightPx: Math.max(1, rect.height),
    };
    beginImageGesture();
    setDraggingImageId(image.id);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Algunos navegadores no admiten captura; el arrastre sigue funcionando.
    }
    try {
      event.currentTarget.focus({ preventScroll: true });
    } catch {
      // Sin foco programático.
    }
  };

  const onImagePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = imageDragRef.current;
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / drag.pageWidthPx;
    const dy = (event.clientY - drag.startY) / drag.pageHeightPx;
    if (drag.mode === 'move') {
      patchImageLive(drag.id, moveImageRect(drag.origin, dx, dy));
    } else {
      patchImageLive(
        drag.id,
        resizeImageRect(drag.origin, drag.mode, dx, dy, pageWidthPt, pageHeightPt, event.shiftKey),
      );
    }
  };

  const onImagePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (!imageDragRef.current) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Sin captura activa.
    }
    imageDragRef.current = null;
    setDraggingImageId(null);
    commitImageGesture();
  };

  const undo = useCallback(() => {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const currentPast = pastRef.current;
    if (currentPast.length === 0) return;
    imageGestureRef.current = null;
    const previous = cloneSnapshot(currentPast[currentPast.length - 1]!);
    updateHistory(currentPast.slice(0, -1), [snapshotNow(), ...futureRef.current.slice(0, 29)]);
    editsRef.current = previous.edits;
    imagesRef.current = previous.images;
    newBlocksRef.current = previous.newBlocks;
    setEdits(previous.edits);
    setImages(previous.images);
    setNewBlocks(previous.newBlocks);
    activeSnapshotRef.current = cloneSnapshot(previous);
    setResetToken((value) => value + 1);
  }, [snapshotNow, updateHistory]);

  const redo = useCallback(() => {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const currentFuture = futureRef.current;
    if (currentFuture.length === 0) return;
    imageGestureRef.current = null;
    const nextState = cloneSnapshot(currentFuture[0]!);
    updateHistory([...pastRef.current.slice(-29), snapshotNow()], currentFuture.slice(1));
    editsRef.current = nextState.edits;
    imagesRef.current = nextState.images;
    newBlocksRef.current = nextState.newBlocks;
    setEdits(nextState.edits);
    setImages(nextState.images);
    setNewBlocks(nextState.newBlocks);
    activeSnapshotRef.current = cloneSnapshot(nextState);
    setResetToken((value) => value + 1);
  }, [snapshotNow, updateHistory]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod) {
        if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) redo();
          else undo();
        } else if (key === 'y') {
          event.preventDefault();
          redo();
        }
        return;
      }
      const imageId = selectedImageIdRef.current;
      if (!imageId) {
        // Escape también cierra el cuadro de texto seleccionado si el foco no está escribiendo.
        if (event.key === 'Escape' && selectedIdRef.current) {
          event.preventDefault();
          setSelectedId(null);
        }
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        deleteImage(imageId);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setSelectedImageId(null);
      } else if (event.key.startsWith('Arrow')) {
        event.preventDefault();
        const step = event.shiftKey ? 0.05 : 0.01;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        applyImages((list) =>
          list.map((image) =>
            image.id === imageId ? { ...image, ...moveImageRect(image, dx, dy) } : image,
          ),
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [applyImages, deleteImage, redo, undo]);

  const goToPage = (next: number) => {
    const clamped = Math.max(0, Math.min(file.pageCount - 1, next));
    if (clamped === pageIndex) return;
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    setSelectedId(null);
    setSelectedImageId(null);
    setPageSize({ width: 0, height: 0 });
    op.setError(null);
    setPageIndex(clamped);
  };

  const resetBlock = () => {
    const id = selectedIdRef.current;
    if (!id) return;
    const current = editsRef.current;
    if (!current[id]) return;
    pushPast(activeSnapshotRef.current);
    const next = { ...current };
    delete next[id];
    editsRef.current = next;
    setEdits(next);
    setActiveFromRefs(next, imagesRef.current, newBlocksRef.current);
    setSelectedId(null);
    setResetToken((value) => value + 1);
  };

  const removeBlock = () => {
    const id = selectedIdRef.current;
    const block = id ? blockByIdRef.current[id] : null;
    if (!block) return;
    // Los cuadros nuevos se eliminan del todo; los textos originales se marcan como eliminados.
    if (block.isNew) {
      deleteNewTextBlock(block.id);
      return;
    }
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
    if (modifiedCount === 0 && images.length === 0) {
      op.setError('Haz clic sobre un texto y modifícalo, añade un texto nuevo o inserta una imagen antes de aplicar.');
      return;
    }
    // Bloques originales (sin desplazamiento) para localizar su región de origen.
    const rawById = new Map<string, ExtractedTextBlock>();
    for (const blocks of Object.values(blocksByPage)) {
      for (const block of blocks) rawById.set(block.id, block);
    }
    // Mismo orden que en la vista previa: primero los textos originales y al
    // final los cuadros nuevos (que se dibujan encima de los anteriores).
    const orderedModified = [...modifiedList].sort(
      (a, b) => Number(Boolean(a.block.isNew)) - Number(Boolean(b.block.isNew)),
    );
    const payloads: TextEditPayload[] = orderedModified.map(({ block, edit }) => {
      const isNew = Boolean(block.isNew);
      // Una región de flujo agrupa varios párrafos originales: se quitan todos sus
      // rectángulos originales y se redibuja el texto unificado en su posición.
      const region = block.isRegion ? regionById.get(block.id) : undefined;
      const raw = region ? region.block : isNew ? undefined : rawById.get(block.id);
      const shifted = Boolean(raw) && Math.abs(block.y - raw!.y) > 0.01;
      return {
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
        deleted: isNew ? false : edit.deleted,
        inserted: isNew || undefined,
        transparentBackground: isNew ? edit.transparentBackground : undefined,
        keepOriginalFont: isNew ? false : edit.keepOriginalFont,
        systemFontFamily: isNew ? edit.systemFamily : edit.keepOriginalFont ? null : edit.systemFamily,
        sourceFontResource: !isNew && edit.keepOriginalFont && block.sourceFont ? block.sourceFont.resource : null,
        x: block.x,
        y: block.y,
        // Pequeño margen para que las métricas del navegador y de pdf-lib no rompan
        // una palabra que cabía justo en el ancho original.
        width: block.width + 1.5,
        height: block.height,
        // Los cuadros nuevos se anclan por arriba: la línea base se recalcula con
        // el tamaño e interlineado actuales; los textos originales la conservan.
        firstBaselineY: isNew ? block.y + baselineRatio(edit.family, edit.lineHeightFactor) * edit.fontSize : block.firstBaselineY,
        lineHeightFactor: edit.lineHeightFactor,
        stripRegion: shifted && raw && !region ? { x: raw.x, y: raw.y, width: raw.width + 1.5, height: raw.height } : undefined,
        stripRegions: region
          ? region.memberRects.map((rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }))
          : undefined,
      };
    });

    // Párrafos sin editar que el flujo ha desplazado: se redibujan en su nueva
    // posición y su texto original se quita de la ubicación antigua. Si el
    // párrafo pertenece a una región, se desplaza con ella.
    const modifiedIds = new Set(orderedModified.map((item) => item.id));
    const followPayloads: TextEditPayload[] = [];
    for (const [pageKey, shifts] of flowShiftsByPage) {
      const page = Number(pageKey);
      const rawBlocks = blocksByPage[page] ?? [];
      const regionsResult = flowRegionsByPage.get(page);
      for (const raw of rawBlocks) {
        const region = regionsResult?.byBlockId.get(raw.id);
        const unitId = region ? region.id : raw.id;
        const shift = shifts.get(unitId) ?? 0;
        if (Math.abs(shift) < 0.01 || modifiedIds.has(unitId)) continue;
        const base = makeEdit(raw);
        followPayloads.push({
          pageIndex: raw.pageIndex,
          text: raw.text,
          fontSize: base.fontSize,
          family: base.family,
          bold: base.bold,
          italic: base.italic,
          underline: false,
          strikethrough: false,
          align: base.align,
          color: base.color,
          coverColor: base.coverColor,
          deleted: false,
          keepOriginalFont: true,
          systemFontFamily: null,
          sourceFontResource: raw.sourceFont?.resource ?? null,
          x: raw.x,
          y: raw.y + shift,
          width: raw.width + 1.5,
          height: raw.height,
          firstBaselineY: raw.firstBaselineY + shift,
          lineHeightFactor: raw.lineHeightFactor,
          stripRegion: { x: raw.x, y: raw.y, width: raw.width + 1.5, height: raw.height },
          followOnly: true,
        });
      }
    }
    const allTextPayloads = [...payloads, ...followPayloads];

    const backItems: ImageOverlayItem[] = images
      .filter((image) => image.layer === 'back')
      .map((image) => ({
        pageIndex: image.pageIndex,
        x: image.x,
        y: image.y,
        width: image.width,
        height: image.height,
        bytes: image.bytes,
        mime: image.mime,
        rotation: image.rotation,
        opacity: image.opacity,
      }));
    const frontItems: ImageOverlayItem[] = images
      .filter((image) => image.layer === 'front')
      .map((image) => ({
        pageIndex: image.pageIndex,
        x: image.x,
        y: image.y,
        width: image.width,
        height: image.height,
        bytes: image.bytes,
        mime: image.mime,
        rotation: image.rotation,
        opacity: image.opacity,
      }));

    await op.run(async (report) => {
      let bytes = file.bytes;
      // El texto editado y las imágenes «delante» se añaden encima del contenido;
      // las imágenes «detrás» se anteponen a la página para quedar debajo de todo.
      if (allTextPayloads.length > 0) bytes = await applyTextEdits(bytes, allTextPayloads);
      if (backItems.length > 0) bytes = await addImageOverlaysBehind(bytes, backItems);
      if (frontItems.length > 0) bytes = await addImageOverlays(bytes, frontItems);
      report(1, 1);

      const hasImages = images.length > 0;
      const onlyImages = allTextPayloads.length === 0 && hasImages;
      const onlyNewText = editedExistingCount === 0 && newTextCount > 0 && !hasImages;
      const suffix = onlyImages
        ? 'con-imagenes'
        : onlyNewText
          ? 'con-texto'
          : hasImages
            ? 'texto-e-imagenes'
            : 'texto-editado';
      const outputName = buildOutputName(file.name, suffix, 'pdf');
      await replaceFile({ bytes, name: outputName, origin: 'tool', pageCount: file.pageCount });

      const pages = [
        ...new Set([...allTextPayloads.map((item) => item.pageIndex + 1), ...images.map((image) => image.pageIndex + 1)]),
      ].sort((a, b) => a - b);
      const firstPage = pages[0] ?? 1;
      const counts: string[] = [];
      if (editedExistingCount > 0) {
        counts.push(`${editedExistingCount} ${editedExistingCount === 1 ? 'bloque de texto editado' : 'bloques de texto editados'}`);
      }
      if (newTextCount > 0) {
        counts.push(`${newTextCount} ${newTextCount === 1 ? 'texto nuevo' : 'textos nuevos'}`);
      }
      if (images.length > 0) {
        counts.push(`${images.length} ${images.length === 1 ? 'imagen insertada' : 'imágenes insertadas'}`);
      }
      const stats: { label: string; value: string }[] = [];
      if (editedExistingCount > 0) stats.push({ label: 'Textos editados', value: String(editedExistingCount) });
      if (newTextCount > 0) stats.push({ label: 'Textos nuevos', value: String(newTextCount) });
      if (images.length > 0) stats.push({ label: 'Imágenes insertadas', value: String(images.length) });
      stats.push({ label: 'Páginas', value: pages.join(', ') });
      stats.push({ label: 'Tamaño', value: formatBytes(bytes.byteLength) });
      const notes: string[] = [];
      if (followPayloads.length > 0) {
        notes.push('Los párrafos siguientes de la misma columna se han desplazado para acompañar el nuevo alto del texto.');
      }
      if (editedExistingCount > 0) {
        notes.push(
          'Cada texto editado se redibuja en su posición original conservando su tipografía (o una equivalente métrica si el PDF no incluye todos los caracteres); el texto sustituido se elimina del PDF.',
        );
      }
      if (newTextCount > 0) {
        notes.push('Los textos nuevos se dibujan en la posición, tamaño y formato elegidos, por encima del contenido original de la página.');
      }
      if (images.length > 0) {
        notes.push('Las imágenes se incrustan en la página con su posición, tamaño, giro y opacidad, sin aplanar el resto del documento.');
      }
      return {
        title: onlyImages
          ? 'Imágenes insertadas en el PDF'
          : hasImages
            ? 'Texto e imágenes aplicados al PDF'
            : onlyNewText
              ? 'Texto añadido al PDF'
              : 'Texto actualizado en el PDF',
        description: `${counts.join(' y ')} en ${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}. El resto del documento no se ha modificado.`,
        files: [{ name: outputName, bytes, mime: 'application/pdf' }],
        zipName: `${fileBaseName(outputName)}.zip`,
        stats,
        openInEditor: true,
        preview: { kind: 'pdf', bytes, pageNumber: firstPage },
        note: notes.join(' '),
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

  // Zoom 1 = «Ajuste»: la página entera cabe en el marco sin scroll. Los botones
  // −/+ amplían o reducen respecto a ese ajuste (0,75×–2,5×).
  const pageAspect = pageHeightPt > 0 ? pageWidthPt / pageHeightPt : 612 / 792;
  const fitStageWidth =
    stageViewport.width > 0 && stageViewport.height > 0
      ? Math.max(180, Math.floor(Math.min(stageViewport.width, stageViewport.height * pageAspect) - 2))
      : 640;
  const stageMaxWidth = Math.round(fitStageWidth * zoom);
  const zoomStep = (delta: number) =>
    setZoom((current) => Math.max(0.75, Math.min(2.5, Math.round((current + delta) * 100) / 100)));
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

  const changedPageCount = new Set([
    ...modifiedList.map((item) => item.block.pageIndex),
    ...images.map((image) => image.pageIndex),
  ]).size;
  const changeParts: string[] = [];
  if (editedExistingCount > 0) {
    changeParts.push(`${editedExistingCount} ${editedExistingCount === 1 ? 'texto modificado' : 'textos modificados'}`);
  }
  if (newTextCount > 0) {
    changeParts.push(`${newTextCount} ${newTextCount === 1 ? 'texto nuevo' : 'textos nuevos'}`);
  }
  if (images.length > 0) {
    changeParts.push(`${images.length} ${images.length === 1 ? 'imagen insertada' : 'imágenes insertadas'}`);
  }
  const changesLabel =
    changeParts.length === 0
      ? 'Sin cambios todavía'
      : `${changeParts.join(' y ')} en ${changedPageCount} ${changedPageCount === 1 ? 'página' : 'páginas'}`;

  /**
   * Objeto de imagen sobre la página. La caja ya es la visual (girada); el
   * marco interior se contra-rota para que 90° y 270° intercambien sus lados.
   * Variantes: «normal» (imagen delante), «back» (imagen detrás, sin marco) y
   * «overlay» (solo marco y tiradores de la imagen de atrás seleccionada).
   */
  const renderImageObject = (image: InsertedImage, variant: 'normal' | 'back' | 'overlay' = 'normal') => {
    const overlay = variant === 'overlay';
    const selected = variant === 'normal' ? selectedImageId === image.id : overlay;
    const dragging = draggingImageId === image.id;
    const quarterTurn = image.rotation === 90 || image.rotation === 270;
    const stageAspect = pageWidthPt / Math.max(1, pageHeightPt);
    const frameWidthPct = quarterTurn
      ? ((image.height / Math.max(0.0001, image.width)) / stageAspect) * 100
      : 100;
    const frameHeightPct = quarterTurn
      ? ((image.width / Math.max(0.0001, image.height)) * stageAspect) * 100
      : 100;
    const handleLabels: Record<ImageHandle, string> = {
      nw: 'Redimensionar desde la esquina superior izquierda',
      ne: 'Redimensionar desde la esquina superior derecha',
      sw: 'Redimensionar desde la esquina inferior izquierda',
      se: 'Redimensionar desde la esquina inferior derecha',
    };
    return (
      <div
        key={`${image.id}-${variant}`}
        className={`image-object ${selected ? 'is-selected' : ''} ${overlay ? 'is-overlay' : ''} ${dragging ? 'is-dragging' : ''}`}
        style={{
          left: `${image.x * 100}%`,
          top: `${image.y * 100}%`,
          width: `${image.width * 100}%`,
          height: `${image.height * 100}%`,
          zIndex: selected ? 50 : undefined,
        }}
        role="button"
        tabIndex={0}
        aria-label={`Imagen ${image.name}. Arrastra para moverla; usa las esquinas para redimensionar.`}
        title="Arrastra para mover · esquinas para redimensionar"
        onPointerDown={(event) => startImageDrag(event, image, 'move')}
        onPointerMove={onImagePointerMove}
        onPointerUp={onImagePointerUp}
        onPointerCancel={onImagePointerUp}
        onClick={(event) => event.stopPropagation()}
      >
        {overlay ? null : (
          <span
            className="image-object-frame"
            style={{
              width: `${frameWidthPct}%`,
              height: `${frameHeightPct}%`,
              opacity: image.opacity,
              transform: `translate(-50%, -50%) rotate(${image.rotation}deg)`,
            }}
          >
            <img src={image.url} alt="" draggable={false} />
          </span>
        )}
        {selected ? (
          <>
            {(['nw', 'ne', 'sw', 'se'] as ImageHandle[]).map((handle) => (
              <button
                key={handle}
                type="button"
                className={`image-handle is-${handle}`}
                tabIndex={-1}
                aria-label={handleLabels[handle]}
                onPointerDown={(event) => startImageDrag(event, image, handle)}
                onPointerMove={onImagePointerMove}
                onPointerUp={onImagePointerUp}
                onPointerCancel={onImagePointerUp}
                onClick={(event) => event.stopPropagation()}
              />
            ))}
          </>
        ) : null}
      </div>
    );
  };

  /**
   * Cuadro de texto nuevo: seleccionado se escribe directamente sobre la página
   * (con tirador para mover y para cambiar el ancho); sin seleccionar se ve como
   * vista previa y se arrastra o se hace clic para editar.
   */
  const renderNewTextBlock = (block: ExtractedTextBlock) => {
    const edit = edits[block.id] ?? makeEdit(block);
    const selected = selectedId === block.id;
    const widthPx = Math.max(24, block.width * pageScale);
    const left = block.x * pageScale;
    const top = block.y * pageScale;

    if (selected) {
      return (
        <Fragment key={block.id}>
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
            onEscape={endTextEditing}
            placeholder="Escribe aquí…"
          />
          <div
            className={`new-text-frame ${top < 32 ? 'is-tight-top' : ''}`}
            style={{ left: `${left}px`, top: `${top}px`, width: `${widthPx}px` }}
          >
            <button
              type="button"
              className="new-text-move"
              tabIndex={-1}
              aria-label="Arrastrar para mover el cuadro de texto"
              title="Arrastra para mover el cuadro"
              onPointerDown={(event) => startNewTextDrag(event, block, 'move')}
              onPointerMove={onNewTextPointerMove}
              onPointerUp={onNewTextPointerUp}
              onPointerCancel={onNewTextPointerUp}
              onClick={(event) => event.stopPropagation()}
            >
              <GripVertical size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="new-text-width"
              tabIndex={-1}
              aria-label="Arrastrar para cambiar el ancho del cuadro de texto"
              title="Arrastra para cambiar el ancho"
              onPointerDown={(event) => startNewTextDrag(event, block, 'width')}
              onPointerMove={onNewTextPointerMove}
              onPointerUp={onNewTextPointerUp}
              onPointerCancel={onNewTextPointerUp}
              onClick={(event) => event.stopPropagation()}
            />
          </div>
        </Fragment>
      );
    }

    if (edit.text.trim().length === 0) {
      return (
        <button
          key={block.id}
          type="button"
          className="text-block-new-empty"
          style={{ left: `${left}px`, top: `${top}px`, width: `${widthPx}px` }}
          onPointerDown={(event) => startNewTextDrag(event, block, 'move')}
          onPointerMove={onNewTextPointerMove}
          onPointerUp={onNewTextPointerUp}
          onPointerCancel={onNewTextPointerUp}
          onClick={(event) => {
            event.stopPropagation();
            if (performance.now() < suppressTextClickUntilRef.current) return;
            selectBlock(block.id);
          }}
          aria-label="Cuadro de texto nuevo vacío. Haz clic para escribir o arrastra para moverlo."
          title="Cuadro de texto vacío · clic para escribir"
        >
          Escribe aquí…
        </button>
      );
    }

    return (
      <button
        key={block.id}
        type="button"
        className="text-block-preview new-text-preview"
        style={{
          left: `${left}px`,
          top: `${top}px`,
          width: `${Math.max(12, block.width * pageScale + 2)}px`,
          minHeight: `${Math.max(8, block.height * pageScale)}px`,
          fontSize: `${edit.fontSize * pageScale}px`,
          lineHeight: edit.lineHeightFactor,
          fontFamily: edit.systemFamily
            ? cssFontStackForFamily(edit.systemFamily, edit.family)
            : cssFontFamily(edit.family),
          fontWeight: edit.bold ? 700 : 400,
          fontStyle: edit.italic ? 'italic' : 'normal',
          textDecoration: textDecorationFor(edit),
          textAlign: edit.align,
          color: edit.color,
          backgroundColor: edit.transparentBackground ? 'transparent' : edit.coverColor,
        }}
        onPointerDown={(event) => startNewTextDrag(event, block, 'move')}
        onPointerMove={onNewTextPointerMove}
        onPointerUp={onNewTextPointerUp}
        onPointerCancel={onNewTextPointerUp}
        onClick={(event) => {
          event.stopPropagation();
          if (performance.now() < suppressTextClickUntilRef.current) return;
          beginEditAtPoint(block, edit, event);
        }}
        aria-label={`Editar texto: ${snippet(edit.text)}`}
        title="Haz clic para editar o arrastra para mover"
      >
        {edit.text}
      </button>
    );
  };

  /** Región de flujo (varios párrafos unificados): se edita como un solo texto continuo. */
  const renderRegionBlock = (block: ExtractedTextBlock) => {
    const edit = edits[block.id] ?? makeEdit(block);
    const selected = selectedId === block.id;
    const left = block.x * pageScale;
    const top = block.y * pageScale;
    const widthPx = Math.max(12, block.width * pageScale + 2);

    // Un texto eliminado desaparece de la página (como en Word); se puede
    // restaurar desde la lista o desde el panel derecho.
    if (edit.deleted) return null;

    if (selected) {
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
          onEscape={endTextEditing}
        />
      );
    }

    const useSourceFont = edit.keepOriginalFont && Boolean(block.sourceFont);
    return (
      <button
        key={block.id}
        type="button"
        className="text-block-preview is-region-preview"
        style={{
          left: `${left}px`,
          top: `${top}px`,
          width: `${widthPx}px`,
          minHeight: '8px',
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
          backgroundColor: edit.transparentBackground ? 'transparent' : edit.coverColor,
        }}
        onClick={(event) => beginEditAtPoint(block, edit, event)}
        aria-label={`Editar texto: ${snippet(edit.text)}`}
        title="Haz clic para seguir editando"
      >
        {edit.text || ' '}
      </button>
    );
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
              <button
                type="button"
                className="insert-text-btn"
                onClick={addNewTextBlock}
                disabled={op.busy || loadingPage}
                title="Añadir un cuadro de texto nuevo en esta página"
              >
                <Type size={16} aria-hidden="true" />
                <span>Añadir texto</span>
              </button>
              <button
                type="button"
                className="insert-image-btn"
                onClick={() => imageInputRef.current?.click()}
                disabled={op.busy}
                title="Insertar una imagen (PNG, JPG, WebP, GIF o BMP) en esta página"
              >
                <ImagePlus size={16} aria-hidden="true" />
                <span>Insertar imagen</span>
              </button>
              <span className="toolbar-divider" aria-hidden="true" />
              <button type="button" className="icon-btn icon-btn-sm" onClick={undo} disabled={past.length === 0 || op.busy} aria-label="Deshacer" title="Deshacer (Ctrl+Z)">
                <Undo2 size={16} />
              </button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={redo} disabled={future.length === 0 || op.busy} aria-label="Rehacer" title="Rehacer (Ctrl+Y)">
                <Redo2 size={16} />
              </button>
              <span className="toolbar-divider" aria-hidden="true" />
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => zoomStep(-0.25)} disabled={zoom <= 0.75} aria-label="Reducir zoom" title="Reducir zoom">
                <Minus size={15} />
              </button>
              <span className="zoom-value" aria-live="polite" title="Ajuste = página completa visible sin scroll">
                {zoom === 1 ? 'Ajuste' : `${Math.round(zoom * 100)} %`}
              </span>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => zoomStep(0.25)} disabled={zoom >= 2.5} aria-label="Ampliar zoom" title="Ampliar zoom">
                <Plus size={15} />
              </button>
            </div>
          </div>

          <input
            ref={imageInputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const selectedFile = event.target.files?.[0];
              event.target.value = '';
              void handleImageInput(selectedFile);
            }}
          />

          <div className="text-stage-scroll" ref={stageScrollRef}>
            <div
              ref={stageRef}
              className="overlay-stage text-edit-stage"
              style={{ maxWidth: `${stageMaxWidth}px` }}
              onClick={(event) => {
                const target = event.target as HTMLElement | null;
                if (target?.closest('.text-block-editor, .text-block-preview, .text-hit, .text-block-deleted, .image-object, .new-text-frame, .text-block-new-empty')) return;
                if (op.busy || loadingPage) return;
                // Como en una hoja en blanco: hacer clic en una zona vacía de la
                // página coloca el cursor ahí para escribir directamente.
                const stage = stageRef.current;
                if (!stage) return;
                const rect = stage.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const vx = ((event.clientX - rect.left) / rect.width) * pageWidthPt;
                const vy = ((event.clientY - rect.top) / rect.height) * pageHeightPt;
                addNewTextBlockAt(vx, vy);
              }}
              onDoubleClick={(event) => {
                const target = event.target as HTMLElement | null;
                if (target?.closest('.text-block-editor, .text-block-preview, .text-hit, .text-block-deleted, .image-object, .new-text-frame, .text-block-new-empty')) return;
                if (op.busy || loadingPage) return;
                const stage = stageRef.current;
                if (!stage) return;
                const rect = stage.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const vx = ((event.clientX - rect.left) / rect.width) * pageWidthPt;
                const vy = ((event.clientY - rect.top) / rect.height) * pageHeightPt;
                event.preventDefault();
                addNewTextBlockAt(vx, vy);
              }}
              aria-label={`Página ${pageIndex + 1} del documento. Haz clic en un texto para editarlo, haz doble clic en una zona vacía para escribir ahí o inserta una imagen.`}
            >
              <PdfPageCanvas
                doc={pdfState.doc}
                pageNumber={pageIndex + 1}
                transparent
                onRendered={(info) => {
                  setPageSize((current) =>
                    Math.abs(current.width - info.baseWidthPt) < 0.01 && Math.abs(current.height - info.baseHeightPt) < 0.01
                      ? current
                      : { width: info.baseWidthPt, height: info.baseHeightPt },
                  );
                }}
              />

              {pageScale > 0 ? (
                <div className="text-blocks-layer">
                  {/* Tapa el texto original (en el lienzo) de los párrafos que se han
                      desplazado por el flujo, que están editados o seleccionados: debajo
                      se dibuja su nueva versión (o nada, si se han eliminado). */}
                  {currentBlocks.map((block) => {
                    const region = regionByBlockId.get(block.id);
                    const regionShownAsUnit = region
                      ? Boolean((edits[region.id] && isModified(region.block, edits[region.id])) || selectedId === region.id)
                      : false;
                    const singleShown = !region && (Boolean(edits[block.id]) || selectedId === block.id);
                    const shift = flowShiftsByPage.get(pageIndex)?.get(region ? region.id : block.id) ?? 0;
                    if (!regionShownAsUnit && !singleShown && Math.abs(shift) < 0.01) return null;
                    return (
                      <span
                        key={`flow-mask-${block.id}`}
                        className="text-flow-mask"
                        aria-hidden="true"
                        style={{
                          // Un pequeño margen extra cubre los ascendentes y el suavizado
                          // del texto original para que no queden restos visibles.
                          left: `${(block.x - 2) * pageScale}px`,
                          top: `${(block.y - 3) * pageScale}px`,
                          width: `${Math.max(10, (block.width + 4) * pageScale + 2)}px`,
                          height: `${Math.max(8, (block.height + 5) * pageScale)}px`,
                          backgroundColor: block.coverColor,
                        }}
                      />
                    );
                  })}
                  {(renderItemsByPage.get(pageIndex) ?? []).map((item) => {
                    if (item.kind === 'region') return renderRegionBlock(item.block);
                    const block = item.block;
                    const edit = edits[block.id];
                    const selected = selectedId === block.id;
                    const boxStyle: CSSProperties = {
                      left: `${block.x * pageScale}px`,
                      top: `${block.y * pageScale}px`,
                      width: `${Math.max(10, block.width * pageScale + 2)}px`,
                    };

                    // Como en Word, un texto eliminado desaparece de la página; el hueco
                    // lo ocupan los párrafos siguientes y se puede restaurar desde la lista
                    // o desde el panel derecho.
                    if (edit?.deleted) return null;

                    if (selected && edit) {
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
                          onEscape={endTextEditing}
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
                          onEscape={endTextEditing}
                        />
                      );
                    }

                    const blockRegion = regionByBlockId.get(block.id);
                    const flowShift = flowShiftsByPage.get(pageIndex)?.get(blockRegion ? blockRegion.id : block.id) ?? 0;
                    // Los párrafos que el flujo desplaza se dibujan en su nueva posición
                    // aunque no estén editados (el texto original queda tapado por la máscara).
                    if (edit || Math.abs(flowShift) > 0.01) {
                      const display = edit ?? makeEdit(block);
                      const aligned = sourceAlignedBox(block, display, pageScale);
                      const useSourceFont = display.keepOriginalFont && Boolean(block.sourceFont);
                      return (
                        <button
                          key={block.id}
                          type="button"
                          className={`text-block-preview ${edit ? '' : 'is-flow-preview'}`}
                          style={{
                            ...boxStyle,
                            top: `${aligned.top * pageScale}px`,
                            paddingTop: `${aligned.paddingTop}px`,
                            minHeight: `${aligned.minHeight}px`,
                            fontSize: `${display.fontSize * pageScale}px`,
                            lineHeight: display.lineHeightFactor,
                            fontFamily: useSourceFont
                              ? cssFontStackForSource(block.sourceFont, display.family)
                              : display.systemFamily
                                ? cssFontStackForFamily(display.systemFamily, display.family)
                                : cssFontFamily(display.family),
                            fontWeight: display.bold ? 700 : 400,
                            fontStyle: display.italic ? 'italic' : 'normal',
                            textDecoration: textDecorationFor(display),
                            textAlign: display.align,
                            color: display.color,
                            backgroundColor: display.transparentBackground ? 'transparent' : display.coverColor,
                          }}
                          onClick={(event) => {
                            if (edit) beginEditAtPoint(block, edit, event);
                            else selectBlockAtHit(block, event);
                          }}
                          aria-label={`Editar texto: ${snippet(display.text)}`}
                          title={edit ? 'Haz clic para seguir editando' : 'Haz clic para editar este texto'}
                        >
                          {display.text || ' '}
                        </button>
                      );
                    }

                    // Texto original sin editar: cada línea tiene su propia zona de clic
                    // ajustada al texto, para que pulsar en un espacio vacío de alrededor
                    // o entre párrafos no seleccione ni edite nada.
                    if (block.lines.length > 0) {
                      return (
                        <Fragment key={block.id}>
                          {block.lines.map((line, lineIndex) => {
                            const lineSize = Math.max(4, line.fontSize || block.fontSize);
                            const leftPt = line.x - 1.5;
                            const topPt = line.baselineY - lineSize * 0.9;
                            return (
                              <button
                                key={`${block.id}-line-${lineIndex}`}
                                type="button"
                                className="text-hit text-hit-line"
                                style={{
                                  left: `${leftPt * pageScale}px`,
                                  top: `${topPt * pageScale}px`,
                                  width: `${Math.max(8, (line.width + 3) * pageScale)}px`,
                                  height: `${lineSize * 1.18 * pageScale}px`,
                                }}
                                onClick={(event) => selectBlockAtHit(block, event)}
                                aria-label={`Editar texto: ${snippet(line.text || block.text)}`}
                                title="Haz clic para editar este texto"
                              />
                            );
                          })}
                        </Fragment>
                      );
                    }

                    return (
                      <button
                        key={block.id}
                        type="button"
                        className="text-hit"
                        style={{ ...boxStyle, height: `${Math.max(8, block.height * pageScale)}px` }}
                        onClick={(event) => selectBlockAtHit(block, event)}
                        aria-label={`Editar texto: ${snippet(block.text)}`}
                        title="Haz clic para editar este texto"
                      />
                    );
                  })}
                  {newBlocks.filter((block) => block.pageIndex === pageIndex).map((block) => renderNewTextBlock(block))}
                </div>
              ) : null}

              {backImages.length > 0 ? (
                <div className="inserted-images-layer is-back" aria-label="Imágenes detrás del texto">
                  {backImages.map((image) => renderImageObject(image, 'back'))}
                </div>
              ) : null}
              {frontImages.length > 0 ? (
                <div className="inserted-images-layer is-front" aria-label="Imágenes delante del texto">
                  {frontImages.map((image) => renderImageObject(image, 'normal'))}
                </div>
              ) : null}
              {editingBackImage ? (
                <div className="inserted-images-layer is-editing" aria-label="Marco de selección de la imagen">
                  {renderImageObject(editingBackImage, 'overlay')}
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
              No se ha encontrado texto editable en esta página. Puede ser una imagen escaneada o texto girado; puedes añadir texto nuevo con <strong>Añadir texto</strong>.
            </p>
          ) : (
            <p className="stage-empty-hint">
              <strong>Haz clic sobre cualquier texto</strong> para escribir directamente donde pulsas: si el párrafo crece o se acorta, los párrafos siguientes de su columna se desplazan solos y los títulos, pies e imágenes se quedan en su sitio. También puedes <strong>hacer clic en una zona vacía</strong> para escribir ahí mismo, usar <strong>Añadir texto</strong> o <strong>Insertar imagen</strong>. Pulsa <kbd>Esc</kbd> o fuera del texto para terminar.
            </p>
          )}

          <ErrorBanner message={op.error} />
          <RunProgress busy={op.busy} progress={op.progress} label="Aplicando los cambios al PDF" />

          <div className="form-actions form-actions-between">
            <Button variant="primary" size="lg" loading={op.busy} icon={<Check size={18} />} onClick={() => void run()}>
              Aplicar cambios al PDF
            </Button>
            <span className="form-actions-note">{changesLabel}</span>
          </div>
        </section>

        <aside className="tool-side text-edit-side">
          <FileContextCard file={file} />

          {selectedImage ? (
            <ImageInspectorCard
              image={selectedImage}
              pageWidthPt={pageWidthPt}
              pageHeightPt={pageHeightPt}
              onDelete={() => deleteImage(selectedImage.id)}
              onDuplicate={() => duplicateImage(selectedImage.id)}
              onDone={() => setSelectedImageId(null)}
              onRotate={(delta) => rotateImage(selectedImage.id, delta)}
              onLayerChange={(layer) => setImageLayer(selectedImage.id, layer)}
              onOpacityPreview={(opacity) => previewImageOpacity(selectedImage.id, opacity)}
              onOpacityCommit={commitImageGesture}
              onResizeWidth={(width) => resizeImageWidth(selectedImage.id, width)}
              onResizeHeight={(height) => resizeImageHeight(selectedImage.id, height)}
              onReset={() => resetImage(selectedImage.id)}
            />
          ) : (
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
                    <span>{selectedBlock?.isNew ? 'Cuadro de texto nuevo' : 'Texto seleccionado'}</span>
                    <strong>
                      {selectedEdit.text.trim()
                        ? `«${snippet(selectedEdit.text, 68)}»`
                        : selectedBlock?.isNew
                          ? 'Escribe en la página para añadir contenido'
                          : 'Sin texto'}
                    </strong>
                  </div>
                ) : (
                  <div className="text-format-idle" role="status">
                    <span className="text-format-idle-icon" aria-hidden="true">
                      <MousePointerClick size={18} />
                    </span>
                    <div>
                      <strong>Haz clic en un texto de la página</strong>
                      <span>Escríbelo de nuevo y dale formato como en Word, o crea un cuadro nuevo con «Añadir texto».</span>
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
                    <span>{selectedBlock?.isNew ? 'Fondo del cuadro' : 'Fondo que tapa el texto original'}</span>
                    <PaintBucket size={14} aria-hidden="true" />
                  </span>
                  <div className="swatches" role="group" aria-label={selectedBlock?.isNew ? 'Fondo del cuadro de texto' : 'Color de fondo'}>
                    {selectedBlock?.isNew ? (
                      <button
                        type="button"
                        className={`chip-btn ${selectedEdit?.transparentBackground ? 'is-active' : ''}`}
                        onClick={() => applyEdit((edit) => ({ ...edit, transparentBackground: true }))}
                        aria-pressed={selectedEdit?.transparentBackground ?? false}
                        title="Sin fondo: deja ver lo que haya debajo"
                        disabled={toolsDisabled}
                      >
                        Sin fondo
                      </button>
                    ) : null}
                    {COVER_SWATCHES.map((swatch) => {
                      const selected =
                        selectedEdit?.coverColor.toUpperCase() === swatch.hex &&
                        !(selectedBlock?.isNew && selectedEdit?.transparentBackground);
                      return (
                        <button
                          key={swatch.hex}
                          type="button"
                          className={`swatch ${selected ? 'is-selected' : ''}`}
                          style={{ backgroundColor: swatch.hex }}
                          onClick={() =>
                            applyEdit((edit) => ({
                              ...edit,
                              coverColor: swatch.hex,
                              transparentBackground: false,
                            }))
                          }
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
                      onChange={(event) =>
                        applyEdit((edit) => ({
                          ...edit,
                          coverColor: event.target.value.toUpperCase(),
                          transparentBackground: false,
                        }))
                      }
                      aria-label="Color de fondo personalizado"
                    />
                    {!selectedBlock?.isNew ? (
                      <button
                        type="button"
                        className="chip-btn"
                        onClick={() => applyEdit((edit) => ({ ...edit, coverColor: selectedBlock ? selectedBlock.coverColor.toUpperCase() : edit.coverColor }))}
                        title="Volver al fondo detectado automáticamente"
                        disabled={toolsDisabled}
                      >
                        Detectado
                      </button>
                    ) : null}
                  </div>
                  {selectedBlock?.isNew ? (
                    <p className="field-hint">Sin fondo deja ver lo que haya debajo; con fondo se pinta un rectángulo del color elegido.</p>
                  ) : selectedBlock ? (
                    <p className="field-hint">Se detectó automáticamente ({selectedBlock.coverColor}). Cámbialo si el texto está sobre una imagen o degradado.</p>
                  ) : null}
                </div>

                {selectedBlock && selectedEdit && !selectedBlock.isNew && !selectedBlock.sourceFont &&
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
          )}

          {images.length > 0 ? (
            <details className="panel text-blocks-card image-objects-card" open>
              <summary>
                <span>Imágenes insertadas ({images.length})</span>
                <ChevronRight size={16} aria-hidden="true" />
              </summary>
              <div className="image-objects-list">
                {images.map((image) => (
                  <button
                    key={image.id}
                    type="button"
                    className={`image-object-item ${selectedImageId === image.id ? 'is-selected' : ''}`}
                    onClick={() => selectImage(image.id)}
                    aria-label={`Seleccionar imagen ${image.name} de la página ${image.pageIndex + 1}`}
                  >
                    <span className="image-object-item-thumb" aria-hidden="true">
                      <img src={image.url} alt="" draggable={false} />
                    </span>
                    <span className="image-object-item-copy">
                      <strong>{snippet(image.name, 28)}</strong>
                      <span>
                        Página {image.pageIndex + 1} · {Math.round(image.width * 100)} % del ancho
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </details>
          ) : null}

          <details className="panel text-blocks-card" open>
            <summary>
              <span>Textos de esta página ({loadingPage ? '…' : pageListItems.length})</span>
              <ChevronRight size={16} aria-hidden="true" />
            </summary>
            <div className="text-blocks-list">
              {loadingPage && pageListItems.length === 0 ? (
                <span className="field-hint">Analizando la página…</span>
              ) : pageListItems.length === 0 ? (
                <span className="field-hint">No hay texto editable en esta página.</span>
              ) : (
                pageListItems.map((block) => {
                  const edit = edits[block.id];
                  const modified = isModified(block, edit);
                  const fullText = edit?.deleted ? '(eliminado) ' + block.text : (edit?.text ?? block.text);
                  // En una región unificada se indica cuántos párrafos más incluye,
                  // para que no parezca que faltan textos en la lista.
                  const regionParagraphs = block.isRegion
                    ? fullText.split(/\n+/).map((part) => part.trim()).filter(Boolean)
                    : [];
                  const copy = block.isNew
                    ? edit?.text.trim()
                      ? snippet(edit.text, 52)
                      : 'Cuadro de texto nuevo (vacío)'
                    : block.isRegion && regionParagraphs.length > 1
                      ? `${snippet(regionParagraphs[0]!, 32)} (+${regionParagraphs.length - 1} párrafos)`
                      : snippet(fullText, 52);
                  return (
                    <button
                      key={block.id}
                      type="button"
                      className={`text-block-item ${selectedId === block.id ? 'is-selected' : ''} ${modified ? 'is-modified' : ''}`}
                      onClick={() => selectListBlock(block)}
                      title={
                        block.isRegion
                          ? 'Párrafos unidos como un solo texto: al hacer clic en cualquiera de ellos se editan todos seguidos.'
                          : undefined
                      }
                    >
                      <span className="text-block-item-copy">{copy}</span>
                      <span className="text-block-item-meta">
                        {block.isNew ? 'Nuevo' : block.isRegion ? `${block.fontSize} pt · unido` : `${block.fontSize} pt`}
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
