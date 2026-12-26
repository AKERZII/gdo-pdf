import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ToastProvider } from './context/ToastContext';
import { DocumentProvider } from './context/DocumentContext';
import { EditorProvider } from './context/EditorContext';
import { UpdateProvider } from './context/UpdateContext';
import { HomePage } from './pages/HomePage';
import { EditorPage } from './pages/EditorPage';
import { ToolPage } from './pages/ToolPage';
import { UpdatesPage } from './pages/UpdatesPage';

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <DocumentProvider>
          <UpdateProvider>
            <EditorProvider>
              <AppShell>
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/editor" element={<EditorPage />} />
                  <Route path="/herramientas/:toolId" element={<ToolPage />} />
                  <Route path="/actualizaciones" element={<UpdatesPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </AppShell>
            </EditorProvider>
          </UpdateProvider>
        </DocumentProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
