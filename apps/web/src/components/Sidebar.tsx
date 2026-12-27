import { useLocation, useNavigate } from 'react-router-dom';
import { FilePenLine, Home, LayoutGrid, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { Brand } from './Brand';
import { ToolIcon } from './ToolIcon';
import { CATEGORY_LABELS, TOOLS } from '../tools/registry';
import type { ToolCategory } from '../types';
import { useEditor } from '../context/EditorContext';
import { useUpdate } from '../context/UpdateContext';
import { useDocument } from '../context/DocumentContext';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORY_ORDER: ToolCategory[] = ['organizar', 'editar', 'firmar', 'convertir'];

export function Sidebar({ open, onClose }: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { flushIfDirty } = useEditor();
  const { data: update, appVersion, runtime } = useUpdate();
  const { clearFile } = useDocument();

  const go = async (to: string) => {
    if (to !== '/editor') {
      const ok = await flushIfDirty();
      if (!ok) return;
    }
    onClose();
    navigate(to);
  };

  const handleHome = async () => {
    const ok = await flushIfDirty();
    if (!ok) return;
    onClose();
    navigate('/');
  };

  const handleUpdates = async () => {
    const ok = await flushIfDirty();
    if (!ok) return;
    onClose();
    navigate('/actualizaciones');
  };

  return (
    <>
      <div className={`sidebar-backdrop ${open ? 'is-visible' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside className={`sidebar ${open ? 'is-open' : ''}`} aria-label="Navegación principal">
        <div className="sidebar-head">
          <button type="button" className="brand-button" onClick={handleHome} aria-label="GDO PDF, ir al inicio">
            <Brand />
          </button>
          <button type="button" className="icon-btn sidebar-close" onClick={onClose} aria-label="Cerrar menú">
            <X size={20} />
          </button>
        </div>

        <div className="sidebar-scroll">
          <nav className="side-nav" aria-label="Principal">
            <button
              type="button"
              className={`side-link ${location.pathname === '/' ? 'is-active' : ''}`}
              onClick={handleHome}
              aria-current={location.pathname === '/' ? 'page' : undefined}
            >
              <Home size={18} aria-hidden="true" />
              <span>Inicio</span>
            </button>
            {/* El editor de texto es el atractivo principal de la aplicación. */}
            <button
              type="button"
              className={`side-link side-link-featured ${location.pathname === '/herramientas/edit-text' ? 'is-active' : ''}`}
              onClick={() => go('/herramientas/edit-text')}
              aria-current={location.pathname === '/herramientas/edit-text' ? 'page' : undefined}
              title="Edita el texto de tu PDF como en Word: el atractivo principal de GDO PDF"
            >
              <span className="side-link-icon">
                <FilePenLine size={17} aria-hidden="true" />
              </span>
              <span className="side-link-copy">
                <span>Editor de texto</span>
                <small>Escribe como en Word</small>
              </span>
              <span className="side-tag side-tag-featured">Principal</span>
            </button>
            <button
              type="button"
              className={`side-link ${location.pathname === '/editor' ? 'is-active' : ''}`}
              onClick={() => go('/editor')}
              aria-current={location.pathname === '/editor' ? 'page' : undefined}
            >
              <LayoutGrid size={18} aria-hidden="true" />
              <span>Editor de páginas</span>
              <span className="side-tag">Beta</span>
            </button>
          </nav>

          <div className="side-section-label">Herramientas</div>
          <nav className="side-tools" aria-label="Herramientas PDF">
            {CATEGORY_ORDER.map((category) => (
              <div key={category} className="side-group">
                <span className="side-group-title">{CATEGORY_LABELS[category]}</span>
                {TOOLS.filter((tool) => tool.category === category && tool.id !== 'editor' && tool.id !== 'edit-text').map((tool) => {
                  const active = location.pathname === tool.route;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      className={`side-tool ${active ? 'is-active' : ''}`}
                      onClick={() => go(tool.route)}
                      aria-current={active ? 'page' : undefined}
                    >
                      <span className={`side-tool-icon tint-${tool.tint}`}>
                        <ToolIcon name={tool.icon} size={15} />
                      </span>
                      <span>{tool.name}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>

        <div className="sidebar-foot">
          <button type="button" className="side-update" onClick={handleUpdates}>
            <span className="side-update-icon">
              <RefreshCw size={16} aria-hidden="true" />
            </span>
            <span className="side-update-copy">
              <strong>Actualizaciones</strong>
              <span>
                {update?.status === 'update-available' ? `Nueva versión ${update.latestVersion}` : `Versión ${appVersion} · ${runtime.runtime === 'web' ? 'web' : 'escritorio'}`}
              </span>
            </span>
            {update?.status === 'update-available' ? <span className="pulse-dot" aria-hidden="true" /> : null}
          </button>
          <div className="side-privacy">
            <ShieldCheck size={17} aria-hidden="true" />
            <div>
              <strong>Sin base de datos</strong>
              <span>Los documentos viven solo en esta pestaña.</span>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
