export interface CurrentFile {
  /** Identificador efímero de la sesión en memoria (no se persiste). */
  id: string;
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  size: number;
  /** Quién produjo la versión actual; el editor no recarga su propio resultado. */
  origin: 'upload' | 'tool' | 'editor';
}

export type ToolCategory = 'organizar' | 'editar' | 'firmar' | 'convertir';

export type ToolId =
  | 'editor'
  | 'merge'
  | 'split'
  | 'compress'
  | 'rotate'
  | 'remove-pages'
  | 'watermark'
  | 'edit-text'
  | 'page-numbers'
  | 'metadata'
  | 'sign'
  | 'pdf-to-images'
  | 'images-to-pdf'
  | 'pdf-to-text';

export interface ToolDefinition {
  id: ToolId;
  name: string;
  shortName: string;
  description: string;
  category: ToolCategory;
  icon: string;
  tint: 'orange' | 'teal' | 'gold' | 'blue';
  route: string;
}

export interface OutputFile {
  name: string;
  bytes: Uint8Array;
  mime: string;
}

export interface UpdateCheckResponse {
  ok: true;
  status: 'up-to-date' | 'update-available';
  currentVersion: string;
  latestVersion: string;
  channel: string;
  runtime: 'web' | 'desktop';
  platform: string;
  checkedAt: string;
  releasedAt: string;
  notes: string[];
  asset: { url: string; sha256: string; size: number } | null;
  verified: {
    algorithm: 'Ed25519';
    keyId: string;
    source: 'remote-feed' | 'local-demo-feed';
  };
}

export interface HealthResponse {
  ok: true;
  name: string;
  version: string;
  database: false;
  storage: 'none';
  timestamp: string;
}

declare global {
  interface DesktopUpdateProgress {
    phase: 'downloading' | 'verifying' | 'installing';
    received?: number;
    total?: number;
  }

  interface Window {
    /** La futura app de escritorio podrá inyectar aquí su runtime y versión. */
    gdoDesktop?: {
      runtime: 'desktop';
      platform: 'windows' | 'macos' | 'linux';
      version?: string;
      /** Diálogo nativo «Guardar como» en la app de escritorio. */
      saveFile?: (suggestedName: string, bytes: Uint8Array) => Promise<{ saved: boolean; path?: string }>;
      /** Descarga, verifica e instala una actualización en la app de escritorio. */
      installUpdate?: (asset: { url: string; sha256: string; size: number }) => Promise<{ started: boolean; path?: string; dryRun?: boolean }>;
      onUpdateProgress?: (callback: (progress: DesktopUpdateProgress) => void) => number;
      offUpdateProgress?: (id: number) => void;
      /** Controles propios de la ventana (minimizar, maximizar/restaurar y cerrar). */
      windowControls?: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => boolean;
        onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
      };
    };
  }
}
