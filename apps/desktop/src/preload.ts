import { contextBridge, ipcRenderer } from 'electron';

interface DesktopInfo {
  runtime: 'desktop';
  platform: 'windows' | 'macos' | 'linux';
  version: string;
}

interface UpdateAssetPayload {
  url: string;
  sha256: string;
  size: number;
}

type UpdateProgressListener = (progress: unknown) => void;

const info = ipcRenderer.sendSync('gdo:info') as DesktopInfo;
const progressListeners = new Map<number, UpdateProgressListener>();
let nextListenerId = 0;

ipcRenderer.on('gdo:update-progress', (_event, progress: unknown) => {
  for (const listener of progressListeners.values()) listener(progress);
});

contextBridge.exposeInMainWorld('gdoDesktop', {
  runtime: 'desktop',
  platform: info.platform,
  version: info.version,
  saveFile: (suggestedName: string, bytes: Uint8Array) => {
    const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const buffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
    return ipcRenderer.invoke('gdo:save-file', { suggestedName, data: buffer });
  },
  installUpdate: (asset: UpdateAssetPayload) =>
    ipcRenderer.invoke('gdo:update:install', {
      url: asset.url,
      sha256: asset.sha256,
      size: asset.size,
    }),
  onUpdateProgress: (callback: UpdateProgressListener) => {
    nextListenerId += 1;
    const id = nextListenerId;
    progressListeners.set(id, callback);
    return id;
  },
  offUpdateProgress: (id: number) => {
    progressListeners.delete(id);
  },
  windowControls: {
    minimize: () => ipcRenderer.send('gdo:window:minimize'),
    toggleMaximize: () => ipcRenderer.send('gdo:window:toggle-maximize'),
    close: () => ipcRenderer.send('gdo:window:close'),
    isMaximized: () => ipcRenderer.sendSync('gdo:window:is-maximized') === true,
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const listener = (_event: unknown, maximized: boolean) => callback(Boolean(maximized));
      ipcRenderer.on('gdo:window:maximized', listener);
      return () => {
        ipcRenderer.removeListener('gdo:window:maximized', listener);
      };
    },
  },
});
