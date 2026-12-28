import { useEffect, useState } from 'react';
import { Menu } from 'lucide-react';

/**
 * En escritorio (>= 1025 px) no hay barra superior: la página empieza arriba y
 * la ventana se arrastra desde una franja transparente en la parte de arriba.
 * En móvil/tableta queda solo el botón de menú para abrir la barra lateral.
 * En la app de escritorio se añaden además los controles propios de ventana.
 */
export function TopBar({ onMenu }: { onMenu: () => void }) {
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

  const toggleMaximize = () => windowControls?.toggleMaximize();

  return (
    <>
      <header className="topbar-mobile">
        <button type="button" className="icon-btn topbar-menu" onClick={onMenu} aria-label="Abrir menú de navegación">
          <Menu size={21} />
        </button>
      </header>

      {windowControls ? (
        <>
          <div className="window-drag-strip" aria-hidden="true" onDoubleClick={toggleMaximize} />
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
              onClick={toggleMaximize}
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
        </>
      ) : null}
    </>
  );
}
