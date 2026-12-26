import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { FontFamily } from '../lib/pdf/engine';
import { cssFontFamily } from '../lib/pdf/textLayout';
import {
  cssFontStackForFamily,
  fontBucketForFamilyName,
} from '../lib/pdf/textFonts';
import type { WordFontFamily } from '../lib/pdf/systemFonts';

export const STANDARD_FONT_OPTIONS: { value: FontFamily; label: string }[] = [
  { value: 'sans', label: 'Sans (Helvetica / Arial)' },
  { value: 'serif', label: 'Serif (Times)' },
  { value: 'mono', label: 'Mono (Courier)' },
];

type FontGroupKey = 'original' | 'word' | 'standard';

const GROUP_LABELS: Record<FontGroupKey, string> = {
  original: 'Original',
  word: 'Tipografías de Word',
  standard: 'Estándar PDF',
};

const GROUP_ORDER: FontGroupKey[] = ['original', 'word', 'standard'];

interface FontOption {
  /** Valor que entiende EditTextTool: original | sys:<Familia> | sans | serif | mono. */
  value: string;
  label: string;
  triggerLabel: string;
  tag: string;
  group: FontGroupKey;
  previewCss: string;
  searchText: string;
}

/** Minúsculas y sin diacríticos: «Géorgia» o «georgia» encuentran Georgia. */
function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export interface FontPickerProps {
  id: string;
  value: string;
  disabled?: boolean;
  loading?: boolean;
  sourceFontLabel: string | null;
  /** Pila CSS para previsualizar la tipografía original detectada. */
  sourceFontPreviewCss?: string;
  wordFonts: WordFontFamily[];
  onChange: (value: string) => void;
}

/**
 * Selector de tipografías con buscador: muestra la fuente actual, abre un panel
 * con campo de búsqueda y filtra al instante las tipografías de Word instaladas
 * (197 en Windows), la original del PDF y las estándar. Teclado: ↑ ↓ Enter Esc.
 */
export function FontPicker({
  id,
  value,
  disabled = false,
  loading = false,
  sourceFontLabel,
  sourceFontPreviewCss,
  wordFonts,
  onChange,
}: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const listboxId = `${id}-listbox`;
  const optionDomId = (index: number) => `${id}-option-${index}`;

  const options = useMemo<FontOption[]>(() => {
    const list: FontOption[] = [];
    if (sourceFontLabel) {
      list.push({
        value: 'original',
        label: `Original (${sourceFontLabel})`,
        triggerLabel: sourceFontLabel,
        tag: 'Original',
        group: 'original',
        previewCss: sourceFontPreviewCss ?? 'inherit',
        searchText: normalizeSearch(`Original (${sourceFontLabel}) original del PDF`),
      });
    }
    for (const font of wordFonts) {
      list.push({
        value: `sys:${font.family}`,
        label: font.family,
        triggerLabel: font.family,
        tag: 'Word',
        group: 'word',
        previewCss: cssFontStackForFamily(font.family, fontBucketForFamilyName(font.family)),
        searchText: normalizeSearch(`${font.family} tipografias de word word`),
      });
    }
    for (const option of STANDARD_FONT_OPTIONS) {
      list.push({
        value: option.value,
        label: option.label,
        triggerLabel: option.label,
        tag: 'PDF',
        group: 'standard',
        previewCss: cssFontFamily(option.value),
        searchText: normalizeSearch(`${option.label} estandar pdf standard ${option.value}`),
      });
    }
    return list;
  }, [sourceFontLabel, sourceFontPreviewCss, wordFonts]);

  const queryTokens = useMemo(
    () => normalizeSearch(query).split(/\s+/).filter(Boolean),
    [query],
  );

  const filtered = useMemo(
    () => options.filter((option) => queryTokens.every((token) => option.searchText.includes(token))),
    [options, queryTokens],
  );

  const groups = useMemo(() => {
    const output: { key: FontGroupKey; label: string; items: { option: FontOption; index: number }[] }[] = [];
    let index = 0;
    for (const key of GROUP_ORDER) {
      const items: { option: FontOption; index: number }[] = [];
      for (const option of filtered) {
        if (option.group !== key) continue;
        items.push({ option, index });
        index += 1;
      }
      if (items.length > 0) output.push({ key, label: GROUP_LABELS[key], items });
    }
    return output;
  }, [filtered]);

  const safeActive = filtered.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), filtered.length - 1);
  const activeOption = safeActive >= 0 ? filtered[safeActive] : undefined;

  const currentOption = options.find((option) => option.value === value);
  const isSystemValue = value.startsWith('sys:');
  const systemName = isSystemValue ? value.slice(4) : null;
  const triggerText =
    currentOption?.triggerLabel ??
    (systemName ?? (value === 'original' ? (sourceFontLabel ?? 'Original') : value));
  const triggerTag = currentOption?.tag ?? (systemName ? 'Word' : value === 'original' ? 'Original' : 'PDF');
  const triggerCss =
    currentOption?.previewCss ??
    (systemName ? cssFontStackForFamily(systemName, fontBucketForFamilyName(systemName)) : undefined);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setQuery('');
    if (refocus) triggerRef.current?.focus();
  }, []);

  const openPicker = useCallback(() => {
    if (disabled) return;
    const currentIndex = options.findIndex((option) => option.value === value);
    setQuery('');
    setActiveIndex(currentIndex >= 0 ? currentIndex : 0);
    setOpen(true);
  }, [disabled, options, value]);

  const choose = useCallback(
    (nextValue: string) => {
      setOpen(false);
      setQuery('');
      triggerRef.current?.focus();
      if (nextValue !== value) onChange(nextValue);
    },
    [onChange, value],
  );

  // Enfocar el buscador al abrir.
  useEffect(() => {
    if (!open) return;
    const node = searchRef.current;
    node?.focus({ preventScroll: true });
  }, [open]);

  // Cerrar al pulsar fuera del selector.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && !root.contains(event.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [close, open]);

  // Mantener visible la opción activa dentro de la lista (sin mover la página).
  useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('.font-picker-option.is-active');
    if (!active) return;
    const stickyReserve = 28;
    const activeTop = active.offsetTop;
    const activeBottom = activeTop + active.offsetHeight;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    if (activeTop < viewTop + stickyReserve) {
      container.scrollTop = Math.max(0, activeTop - stickyReserve);
    } else if (activeBottom > viewBottom) {
      container.scrollTop = activeBottom - container.clientHeight;
    }
  }, [groupedKey(groups), open, query, safeActive]);

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filtered.length > 0) setActiveIndex((safeActive + 1) % filtered.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length > 0) setActiveIndex((safeActive - 1 + filtered.length) % filtered.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeOption) choose(activeOption.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(false);
    }
  };

  const metaText = loading
    ? 'Cargando tipografías instaladas…'
    : query.trim()
      ? `${filtered.length} ${filtered.length === 1 ? 'coincidencia' : 'coincidencias'}`
      : wordFonts.length > 0
        ? `${wordFonts.length} tipografías de Word instaladas`
        : 'Solo fuentes estándar PDF';

  return (
    <div className={`font-picker ${open ? 'is-open' : ''}`} ref={rootRef}>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        className="font-picker-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => (open ? close(false) : openPicker())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) openPicker();
          }
        }}
      >
        <span className="font-picker-trigger-copy">
          <span className="font-picker-trigger-name" style={triggerCss ? { fontFamily: triggerCss } : undefined}>
            {triggerText}
          </span>
          <span className="font-picker-trigger-tag">{triggerTag}</span>
        </span>
        <ChevronDown size={16} className="font-picker-chevron" aria-hidden="true" />
      </button>

      {open ? (
        <div className="font-picker-popover">
          <div className="font-picker-search">
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              placeholder="Buscar tipografía…"
              aria-label="Buscar tipografía"
              aria-controls={listboxId}
              aria-activedescendant={activeOption ? optionDomId(safeActive) : undefined}
              aria-autocomplete="list"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={onSearchKeyDown}
            />
            {query ? (
              <button
                type="button"
                className="font-picker-clear"
                aria-label="Borrar búsqueda"
                title="Borrar búsqueda"
                onClick={() => {
                  setQuery('');
                  setActiveIndex(0);
                  searchRef.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            ) : null}
          </div>

          <div className="font-picker-meta">
            <span aria-live="polite">{metaText}</span>
            {filtered.length > 0 ? <span className="font-picker-meta-keys">↑↓ · Enter</span> : null}
          </div>

          <div
            ref={listRef}
            id={listboxId}
            className="font-picker-list"
            role="listbox"
            aria-label="Tipografías disponibles"
          >
            {groups.map((group) => (
              <div
                key={group.key}
                className="font-picker-group"
                role="group"
                aria-labelledby={`${id}-group-${group.key}`}
              >
                <div className="font-picker-group-label" id={`${id}-group-${group.key}`} role="presentation">
                  <span>{group.label}</span>
                  <span className="font-picker-group-count">{group.items.length}</span>
                </div>
                {group.items.map(({ option, index }) => {
                  const selected = option.value === value;
                  const active = index === safeActive;
                  return (
                    <div
                      key={option.value}
                      id={optionDomId(index)}
                      role="option"
                      aria-selected={selected}
                      className={`font-picker-option ${selected ? 'is-selected' : ''} ${active ? 'is-active' : ''}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(option.value)}
                    >
                      <span className="font-picker-option-name" style={{ fontFamily: option.previewCss }}>
                        {option.label}
                      </span>
                      {selected ? <Check size={15} className="font-picker-option-check" aria-hidden="true" /> : null}
                    </div>
                  );
                })}
              </div>
            ))}
            {filtered.length === 0 ? (
              <div className="font-picker-empty">
                <p>No se encontró ninguna tipografía para «{query.trim()}».</p>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setQuery('');
                    setActiveIndex(0);
                    searchRef.current?.focus();
                  }}
                >
                  Mostrar todas
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Clave estable para repetir el desplazamiento solo cuando cambian los grupos visibles. */
function groupedKey(groups: { key: string; items: unknown[] }[]): string {
  return groups.map((group) => `${group.key}:${group.items.length}`).join('|');
}
