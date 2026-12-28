import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { FileText, LockKeyhole, Menu, RefreshCw, X } from 'lucide-react';
import { findTool } from '../tools/registry';
import { useDocument } from '../context/DocumentContext';
import { useUpdate } from '../context/UpdateContext';
import { useEditor } from '../context/EditorContext';
import { formatBytes } from '../lib/files';

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { file, clearFile } = useDocument();
  const { flushIfDirty } = useEditor();
  const { data: update, loading, error, appVersion } = useUpdate();
  const windowControls =
    typeof window !== 'undefined' && window.gdoDesktop?.runtime === 'desktop' && window.gdoDesktop.platform !== 'macos'
      ? window.gdoDesktop.windowControls
      : undefined;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!windowControls) return;
    setMaximized(windowControls.isMaximized());
    return windowControls.onMaximizedChange(setMaximized);
  }, [windowControls]);

  let title = 'Inicio';
  if (location.pathname === '/editor') title = 'Editor de páginas';
  else if (location.pathname === '/actualizaciones') title = 'Actualizaciones';
  else if (location.pathname.startsWith('/herramientas/')) {
    const tool = findTool(location.pathname.split('/')[2]);
    title = tool?.name ?? 'Herramienta';
  }

  const updateLabel = loading && !update
    ? 'Comprobando…'
    : update?.status === 'update-available'
      ? `Nueva ${update.latestVersion}`
      : error
        ? 'Sin conexión'
        : `v${appVersion}`;
  const updateClass = update?.status === 'update-available' ? 'has-update' : error ? 'has-error' : 'is-current';

  const handleClear = async () => {
    if (!file) return;
    await flushIfDirty();
    clearFile();
    if (location.pathname !== '/') navigate('/');
  };

  return (
    <header
      className="topbar"
      onDoubleClick={(event) => {
        if (!windowControls) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('button, a, input, .file-chip')) return;
        windowControls.toggleMaximize();
      }}
    >
      <div className="topbar-left">
        <button type="button" className="icon-btn topbar-menu" onClick={onMenu} aria-label="Abrir menú de navegación">
          <Menu size={21} />
        </button>
        <div className="topbar-title">
          <span className="topbar-eyebrow">GDO PDF</span>
          <span className="topbar-sep" aria-hidden="true">
            /
          </span>
          <span className="topbar-heading">{title}</span>
        </div>
      </div>

      <div className="topbar-right">
        {file ? (
          <div className="file-chip" title={`${file.name} · ${file.pageCount} páginas · ${formatBytes(file.size)}`}>
            <button type="button" className="file-chip-main" onClick={() => navigate('/editor')}>
              <FileText size={16} aria-hidden="true" />
              <span className="file-chip-name">{file.name}</span>
              <span className="file-chip-meta">
                {file.pageCount} {file.pageCount === 1 ? 'pág.' : 'págs.'}
              </span>
            </button>
            <button type="button" className="file-chip-close" onClick={handleClear} aria-label={`Quitar ${file.name}`}>
              <X size={14} />
            </button>
          </div>
        ) : null}

        <span className="local-pill" title="Los documentos se procesan en tu navegador; el servidor no los recibe ni los guarda.">
          <LockKeyhole size={14} aria-hidden="true" />
          <span>Local</span>
        </span>

        <button
          type="button"
          className={`version-pill ${updateClass}`}
          onClick={async () => {
            const ok = await flushIfDirty();
            if (ok) navigate('/actualizaciones');
          }}
          aria-label={`Estado de actualizaciones: ${updateLabel}. Ir a actualizaciones.`}
        >
          <RefreshCw size={14} aria-hidden="true" className={loading ? 'spin' : ''} />
          <span>{updateLabel}</span>
          <i aria-hidden="true" />
        </button>
      </div>

      {windowControls ? (
        <div className="window-controls" role="group" aria-label="Controles de ventana">
          <button
            type="button"
            className="window-control-btn"
            onClick={() => windowControls.minimize()}
            aria-label="Minimizar ventana"
            title="Minimizar"
          >
            <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
              <path d="M0.5 5.5h10" />
            </svg>
          </button>
          <button
            type="button"
            className="window-control-btn"
            onClick={() => windowControls.toggleMaximize()}
            aria-label={maximized ? 'Restaurar ventana' : 'Maximizar ventana'}
            title={maximized ? 'Restaurar' : 'Maximizar'}
          >
            {maximized ? (
              <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
                <path d="M2.5 2.5V0.5h8v8h-2" />
                <rect x="0.5" y="2.5" width="8" height="8" />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
                <rect x="0.5" y="0.5" width="10" height="10" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="window-control-btn is-close"
            onClick={() => windowControls.close()}
            aria-label="Cerrar ventana"
            title="Cerrar"
          >
            <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
              <path d="M0.5 0.5l10 10M10.5 0.5l-10 10" />
            </svg>
          </button>
        </div>
      ) : null}
    </header>
  );
}
