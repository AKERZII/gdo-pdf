import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import '@fontsource-variable/newsreader';
import '@fontsource-variable/newsreader/wght-italic.css';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource/caveat/400.css';
import '@fontsource/caveat/600.css';
import '@fontsource/caveat/700.css';
import './styles/index.css';
import App from './App';

// En la app de escritorio (Electron) la ventana no tiene barra de título del
// sistema: se marca el documento para reservar el hueco de los botones nativos
// y permitir arrastrar la ventana desde la barra superior.
if (typeof window !== 'undefined' && window.gdoDesktop?.runtime === 'desktop') {
  document.documentElement.classList.add('is-desktop');
  if (window.gdoDesktop.platform === 'macos') document.documentElement.classList.add('is-mac');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
