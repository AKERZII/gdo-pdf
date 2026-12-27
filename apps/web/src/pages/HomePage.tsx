import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Database,
  FilePenLine,
  FileText,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { CurrentFile, ToolCategory, ToolDefinition } from '../types';
import { CATEGORIES, CATEGORY_LABELS, TOOLS } from '../tools/registry';
import { ToolIcon } from '../components/ToolIcon';
import { Brand } from '../components/Brand';
import { PdfPageCanvas } from '../components/PdfPageCanvas';
import { FileDropzone } from '../components/FileDropzone';
import { useDocument } from '../context/DocumentContext';
import { useEditor } from '../context/EditorContext';
import { useUpdate } from '../context/UpdateContext';
import { usePdfJs } from '../hooks/usePdfJs';
import { formatBytes, isPdfFile } from '../lib/files';

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function useDemoBytes(enabled: boolean): Uint8Array | null {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  useEffect(() => {
    if (!enabled || bytes) return;
    let active = true;
    fetch('/demo/ejemplo-informe.pdf')
      .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error('demo'))))
      .then((buffer) => {
        if (active) setBytes(new Uint8Array(buffer));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [enabled, bytes]);
  return bytes;
}

function HeroVisual({ file }: { file: CurrentFile | null }) {
  const demoBytes = useDemoBytes(!file);
  const bytes = file ? file.bytes : demoBytes;
  const { doc } = usePdfJs(bytes);
  const total = file?.pageCount ?? 4;
  const pages = useMemo(() => {
    const list = [1];
    if (total >= 2) list.push(2);
    if (total >= 3) list.push(3);
    return list;
  }, [total]);

  return (
    <div className="hero-visual" aria-label="Vista previa de un documento dentro de GDO PDF">
      <div className="hero-visual-glow" aria-hidden="true" />
      <div className="hero-visual-head">
        <span className="hero-visual-kicker">{file ? 'Tu documento' : 'Así se ve un PDF aquí'}</span>
        <span className="hero-visual-pill">
          <LockKeyhole size={13} aria-hidden="true" /> Solo en tu equipo
        </span>
      </div>

      <div className="hero-pages">
        {pages.length >= 3 ? (
          <div className="hero-page hero-page-back2">
            <PdfPageCanvas doc={doc} pageNumber={pages[2]!} />
          </div>
        ) : null}
        {pages.length >= 2 ? (
          <div className="hero-page hero-page-back1">
            <PdfPageCanvas doc={doc} pageNumber={pages[1]!} />
          </div>
        ) : null}
        <div className="hero-page hero-page-front">
          <PdfPageCanvas doc={doc} pageNumber={pages[0]!} />
        </div>
      </div>

      <div className="hero-visual-foot">
        <span className="hero-status">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span className="hero-status-text">
            {file ? `${file.name} · ${file.pageCount} ${file.pageCount === 1 ? 'página' : 'páginas'}` : '4 páginas · listo para editar'}
          </span>
        </span>
        <span className="hero-visual-tools" aria-hidden="true">
          <span>Editar texto</span>
          <span>Reordenar</span>
          <span>Firmar</span>
        </span>
      </div>
    </div>
  );
}

function ToolCard({ tool, onOpen }: { tool: ToolDefinition; onOpen: (route: string) => void }) {
  // El editor de texto es el atractivo principal: su tarjeta ocupa toda la fila
  // y destaca sobre el resto de herramientas.
  const featured = tool.id === 'edit-text';
  return (
    <button type="button" className={`tool-card ${featured ? 'is-featured' : ''}`} onClick={() => onOpen(tool.route)}>
      {featured ? (
        <span className="tool-card-badge">
          <Sparkles size={12} aria-hidden="true" />
          El más destacado
        </span>
      ) : null}
      <span className={`tool-icon tint-${tool.tint}`}>
        <ToolIcon name={tool.icon} size={featured ? 28 : 23} />
      </span>
      <span className="tool-card-cat">{featured ? 'Editor principal' : CATEGORY_LABELS[tool.category]}</span>
      <span className="tool-card-name">{featured ? 'Editar texto, como en Word' : tool.name}</span>
      <span className="tool-card-desc">{tool.description}</span>
      {featured ? (
        <span className="tool-card-points" aria-hidden="true">
          <span>Escribe donde pulsas</span>
          <span>Párrafos que fluyen solos</span>
          <span>Conserva la tipografía original</span>
        </span>
      ) : null}
      <span className="tool-card-go">
        {featured ? 'Abrir editor de texto' : 'Abrir herramienta'}
        <ArrowUpRight size={17} aria-hidden="true" />
      </span>
    </button>
  );
}

function Step({ number, title, children }: { number: string; title: string; children: ReactNode }) {
  return (
    <li className="step-row">
      <span className="step-number">{number}</span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </li>
  );
}

export function HomePage() {
  const { file, openFirstPdf, openFile, busy, clearFile } = useDocument();
  const { flushIfDirty } = useEditor();
  const { data: update, appVersion } = useUpdate();
  const navigate = useNavigate();
  const location = useLocation();
  const catalogRef = useRef<HTMLElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<ToolCategory | 'todas'>('todas');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const wantsCatalog = location.hash === '#herramientas' || location.search.includes('seccion=herramientas');
    if (wantsCatalog) {
      window.setTimeout(() => catalogRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' }), 30);
    }
  }, [location.hash, location.search]);

  const handleUpload = async (files: File[]) => {
    if (files.length === 0) return;
    const ok = await flushIfDirty();
    if (!ok) return;
    const opened = await openFirstPdf(files);
    if (opened) navigate('/herramientas/edit-text');
  };

  const openTool = async (route: string) => {
    const ok = await flushIfDirty();
    if (!ok) return;
    navigate(route);
  };

  const handleReplaceFile = async (files: File[]) => {
    const candidate = files.find(isPdfFile);
    if (!candidate) return;
    const ok = await flushIfDirty();
    if (!ok) return;
    const opened = await openFile(candidate, { silent: true });
    if (opened) navigate('/herramientas/edit-text');
  };

  const filteredTools = useMemo(() => {
    const q = normalize(query.trim());
    return TOOLS.filter((tool) => {
      const matchesCategory = category === 'todas' || tool.category === category;
      const haystack = normalize(`${tool.name} ${tool.description} ${CATEGORY_LABELS[tool.category]}`);
      return matchesCategory && (!q || haystack.includes(q));
    }).sort((a, b) => Number(b.id === 'edit-text') - Number(a.id === 'edit-text'));
  }, [category, query]);

  const updateLabel =
    update?.status === 'update-available'
      ? `Nueva versión ${update.latestVersion} disponible`
      : `Versión ${appVersion} · al día`;

  return (
    <div className="home">
      <section className="hero">
        <div className="hero-copy">
          <span className="hero-eyebrow">
            <i aria-hidden="true" /> GDO PDF · Galvanizadora De Occidente
          </span>
          <h1>
            Edita tu PDF
            <br />
            <em>como en Word.</em>
          </h1>
          <p className="hero-lead">
            Escribe y corrige el texto directamente sobre la página, con párrafos que fluyen solos. Además organiza, firma y convierte tus documentos sin salir de tu equipo: sin cuentas, sin subidas y sin base de datos.
          </p>

          {file ? (
            <div className="continue-card">
              <span className="continue-icon" aria-hidden="true">
                <FileText size={24} />
              </span>
              <div className="continue-copy">
                <span className="eyebrow">Documento activo</span>
                <strong title={file.name}>{file.name}</strong>
                <span>
                  {file.pageCount} {file.pageCount === 1 ? 'página' : 'páginas'} · {formatBytes(file.size)}
                </span>
              </div>
              <div className="continue-actions">
                <button type="button" className="btn btn-primary btn-md" onClick={() => void openTool('/herramientas/edit-text')}>
                  <FilePenLine size={16} aria-hidden="true" />
                  Editar texto
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
                <button type="button" className="btn btn-ghost btn-md" onClick={() => void openTool('/editor')}>
                  Organizar páginas
                </button>
              </div>
              <div className="continue-secondary">
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? []);
                    if (files.length > 0) void handleReplaceFile(files);
                    event.target.value = '';
                  }}
                />
                <button type="button" className="link-btn" onClick={() => uploadInputRef.current?.click()}>
                  <Upload size={14} aria-hidden="true" /> Subir otro PDF
                </button>
                <span aria-hidden="true">·</span>
                <button type="button" className="link-btn" onClick={() => clearFile()}>
                  <X size={14} aria-hidden="true" /> Quitar archivo
                </button>
              </div>
            </div>
          ) : (
            <FileDropzone onFiles={(files) => void handleUpload(files)} disabled={busy} showDemo />
          )}

          <ul className="hero-facts" aria-label="Características principales">
            <li>
              <strong>{TOOLS.length}</strong>
              <span>herramientas PDF</span>
            </li>
            <li>
              <strong>0</strong>
              <span>archivos almacenados</span>
            </li>
            <li>
              <strong>100 %</strong>
              <span>en tu navegador</span>
            </li>
          </ul>
        </div>

        <div className="hero-side">
          <HeroVisual file={file} />
        </div>
      </section>

      <section className="catalog" id="herramientas" ref={catalogRef} aria-labelledby="catalog-title">
        <div className="section-head">
          <div className="section-head-copy">
            <span className="eyebrow">Catálogo</span>
            <h2 id="catalog-title">Todo lo que necesita tu PDF.</h2>
            <p>El <strong>editor de texto</strong> es el protagonista: escribe donde quieras, como en Word. Debajo tienes el resto de herramientas para tu PDF, sin registro y sin esperas.</p>
          </div>
          <div className="catalog-controls">
            <label className="search-box">
              <Search size={18} aria-hidden="true" />
              <span className="sr-only">Buscar herramienta</span>
              <input
                type="search"
                placeholder="Buscar: firmar, unir, comprimir…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="Borrar búsqueda">
                  <X size={15} />
                </button>
              ) : null}
            </label>
            <div className="filter-tabs" role="tablist" aria-label="Filtrar por categoría">
              {CATEGORIES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={category === item.id}
                  className={`filter-tab ${category === item.id ? 'is-active' : ''}`}
                  onClick={() => setCategory(item.id)}
                >
                  {item.label}
                  <span className="filter-count">
                    {item.id === 'todas' ? TOOLS.length : TOOLS.filter((tool) => tool.category === item.id).length}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredTools.length > 0 ? (
          <div className="tools-grid">
            {filteredTools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} onOpen={(route) => void openTool(route)} />
            ))}
          </div>
        ) : (
          <div className="catalog-empty">
            <span className="catalog-empty-icon" aria-hidden="true">
              <Search size={24} />
            </span>
            <h3>No hay herramientas con «{query}»</h3>
            <p>Prueba con otra palabra o vuelve a verlas todas.</p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setQuery('');
                setCategory('todas');
              }}
            >
              Ver todas las herramientas
            </button>
          </div>
        )}
      </section>

      <section className="process-section" aria-labelledby="process-title">
        <div className="process-intro">
          <span className="eyebrow">Cómo funciona</span>
          <h2 id="process-title">
            Tres pasos.
            <br />
            <em>Cero fricción.</em>
          </h2>
          <p>No hay que instalar nada, ni crear una cuenta, ni esperar a que un servidor termine. Tu equipo hace el trabajo y tú decides cuándo descargar.</p>
        </div>
        <ol className="process-steps">
          <Step number="01" title="Suelta tu PDF">
            Arrastra el archivo o elige una herramienta primero. El documento se lee en la memoria del navegador y nunca se sube a un servidor.
          </Step>
          <Step number="02" title="Haz los cambios">
            Edita el texto como en Word: escribe donde pulses y los párrafos se acomodan solos. También puedes reordenar páginas, estampar una marca de agua, colocar tu firma o convertir a imágenes. Verás el resultado antes de descargar y podrás deshacer en el editor.
          </Step>
          <Step number="03" title="Descarga y sigue">
            El archivo final se genera en tu equipo. Si quieres encadenar otra herramienta, el resultado se queda cargado como documento activo.
          </Step>
        </ol>
      </section>

      <section className="privacy-band" aria-labelledby="privacy-title">
        <div className="privacy-band-copy">
          <span className="privacy-pill">
            <ShieldCheck size={15} aria-hidden="true" /> Privacidad por diseño
          </span>
          <h2 id="privacy-title">
            Tu documento
            <br />
            <em>no toca un disco.</em>
          </h2>
          <p>
            GDO PDF no tiene base de datos, ni almacenamiento de archivos, ni historial. El servidor solo entrega la aplicación y el manifiesto firmado de actualizaciones; los PDF se procesan en tu navegador.
          </p>
          <button type="button" className="btn btn-primary btn-md" onClick={() => void openTool('/actualizaciones')}>
            <RefreshCw size={16} aria-hidden="true" />
            {updateLabel}
          </button>
        </div>

        <div className="privacy-grid">
          <div className="privacy-item">
            <span className="privacy-item-icon"><Database size={20} aria-hidden="true" /></span>
            <h3>Sin base de datos</h3>
            <p>No guardamos documentos, usuarios ni historial. No hay nada que filtrar ni que borrar.</p>
          </div>
          <div className="privacy-item">
            <span className="privacy-item-icon"><LockKeyhole size={20} aria-hidden="true" /></span>
            <h3>Sin cuentas ni cookies de seguimiento</h3>
            <p>Entras, trabajas y cierras la pestaña. No hay registro, suscripción ni rastreo publicitario.</p>
          </div>
          <div className="privacy-item">
            <span className="privacy-item-icon"><RefreshCw size={20} aria-hidden="true" /></span>
            <h3>Actualizaciones firmadas</h3>
            <p>La app comprueba un manifiesto remoto con firma Ed25519. Si la firma no cuadra, no se acepta.</p>
          </div>
          <div className="privacy-item">
            <span className="privacy-item-icon"><Check size={20} aria-hidden="true" /></span>
            <h3>Listo para escritorio</h3>
            <p>La misma base web está preparada para envolverse como aplicación de escritorio con autoactualización.</p>
          </div>
        </div>
      </section>

      <footer className="site-footer">
        <div className="footer-top">
          <div className="footer-brand">
            <span className="footer-logo">
              <Brand compact />
            </span>
            <p>
              Herramienta de documentos de <strong>Galvanizadora De Occidente</strong>. Editor de PDF local, sin base de datos y con actualizaciones verificadas.
            </p>
          </div>
          <div className="footer-col">
            <span className="footer-title">Organizar</span>
            {TOOLS.filter((tool) => tool.category === 'organizar').slice(0, 4).map((tool) => (
              <button key={tool.id} type="button" className="footer-link" onClick={() => void openTool(tool.route)}>
                {tool.name}
              </button>
            ))}
          </div>
          <div className="footer-col">
            <span className="footer-title">Editar y firmar</span>
            {TOOLS.filter((tool) => tool.category === 'editar' || tool.category === 'firmar').slice(0, 4).map((tool) => (
              <button key={tool.id} type="button" className="footer-link" onClick={() => void openTool(tool.route)}>
                {tool.name}
              </button>
            ))}
          </div>
          <div className="footer-col">
            <span className="footer-title">Convertir</span>
            {TOOLS.filter((tool) => tool.category === 'convertir').map((tool) => (
              <button key={tool.id} type="button" className="footer-link" onClick={() => void openTool(tool.route)}>
                {tool.name}
              </button>
            ))}
            <button type="button" className="footer-link" onClick={() => void openTool('/actualizaciones')}>
              Actualizaciones
            </button>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© 2026 Galvanizadora De Occidente · GDO PDF · Versión {appVersion}</span>
          <span>
            Inspirado en la idea de Stirling PDF. Proyecto independiente, sin afiliación con Stirling-Tools.
          </span>
        </div>
      </footer>
    </div>
  );
}
