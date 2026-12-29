import { useLocation, useNavigate } from 'react-router-dom';
import { FilePenLine, Home, X } from 'lucide-react';
import { Brand } from './Brand';
import { ToolIcon } from './ToolIcon';
import { CATEGORY_LABELS, TOOLS } from '../tools/registry';
import type { ToolCategory } from '../types';
import { useEditor } from '../context/EditorContext';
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
              className={`side-link ${location.pathname === '/herramientas/edit-text' ? 'is-active' : ''}`}
              onClick={() => go('/herramientas/edit-text')}
              aria-current={location.pathname === '/herramientas/edit-text' ? 'page' : undefined}
            >
              <FilePenLine size={18} aria-hidden="true" />
              <span>Editor de texto</span>
            </button>
          </nav>

          <div className="side-section-label">Herramientas</div>
          <nav className="side-tools" aria-label="Herramientas PDF">
            {CATEGORY_ORDER.map((category) => (
              <div key={category} className="side-group">
                <span className="side-group-title">{CATEGORY_LABELS[category]}</span>
                {TOOLS.filter((tool) => tool.category === category && tool.id !== 'edit-text').map((tool) => {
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
          <div className="side-signature" title="Créditos de GDO PDF">
            <span>Desarrollado por:</span>
            <strong>Juan Pablo Garibay Ramírez — Desarrollador Jr.</strong>
          </div>
        </div>
      </aside>
    </>
  );
}
