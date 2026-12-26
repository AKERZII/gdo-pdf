import { contextBridge, ipcRenderer } from 'electron';

interface DesktopInfo {
  runtime: 'desktop';
  platform: 'windows' | 'macos' | 'linux';
  version: string;
}

const info = ipcRenderer.sendSync('gdo:info') as DesktopInfo;

contextBridge.exposeInMainWorld('gdoDesktop', {
  runtime: 'desktop',
  platform: info.platform,
  version: info.version,
  saveFile: (suggestedName: string, bytes: Uint8Array) => {
    const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const buffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
    return ipcRenderer.invoke('gdo:save-file', { suggestedName, data: buffer });
  },
});
