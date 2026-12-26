import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';
import { createServer, type Server } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createDefaultUpdateService } from '../../server/src/app.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM: 'windows' | 'macos' | 'linux' =
  process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
const APP_NAME = 'GDO PDF';
const APP_ID = 'com.galvanizadoradeoccidente.gdopdf';
/** Feed firmado publicado gratis en GitHub Pages y clave pública Ed25519 de producción. */
const DEFAULT_UPDATE_FEED_URL = 'https://akerzii.github.io/gdo-pdf/feed.json';
const DEFAULT_UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAH69vPFeGqOrw9wkcezubyTVTvSM21MtIWYJwwZbb1e4=';
const DEFAULT_UPDATE_KEY_ID = 'gdo-release-2026';

let mainWindow: BrowserWindow | null = null;
let localServer: Server | null = null;
let localOrigin = '';

function resolveResources(): { webDist: string; updateLocalFeed: string } {
  if (app.isPackaged) {
    return {
      webDist: join(process.resourcesPath, 'web'),
      updateLocalFeed: join(process.resourcesPath, 'updates', 'feed.json'),
    };
  }
  const repoRoot = join(HERE, '..', '..', '..');
  return {
    webDist: join(repoRoot, 'apps', 'web', 'dist'),
    updateLocalFeed: join(repoRoot, 'updates', 'feed.json'),
  };
}

async function startLocalServer(): Promise<number> {
  const { webDist, updateLocalFeed } = resolveResources();
  const version = app.getVersion();
  const updateService = createDefaultUpdateService({
    version,
    updateChannel: process.env.GDO_UPDATE_CHANNEL ?? 'stable',
    updateFeedUrl: process.env.GDO_UPDATE_FEED_URL || DEFAULT_UPDATE_FEED_URL,
    updateLocalFeed: process.env.GDO_UPDATE_LOCAL_FEED || updateLocalFeed,
    updatePublicKey: process.env.GDO_UPDATE_PUBLIC_KEY || DEFAULT_UPDATE_PUBLIC_KEY,
    updateKeyId: process.env.GDO_UPDATE_KEY_ID || DEFAULT_UPDATE_KEY_ID,
    updateCacheTtlMs: 5 * 60 * 1000,
  });
  const expressApp = createApp({ version, updateService, webDist });
  const server = createServer(expressApp);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  localServer = server;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo iniciar el servidor local de GDO PDF.');
  localOrigin = `http://127.0.0.1:${address.port}`;
  return address.port;
}

function registerIpc(): void {
  ipcMain.on('gdo:info', (event) => {
    event.returnValue = { runtime: 'desktop', platform: PLATFORM, version: app.getVersion() };
  });

  ipcMain.handle('gdo:save-file', async (event, payload: unknown) => {
    const data = payload as { suggestedName?: unknown; data?: unknown } | null;
    const suggestedName =
      typeof data?.suggestedName === 'string' && data.suggestedName.trim() ? data.suggestedName.trim() : 'documento.pdf';
    let buffer: Buffer;
    if (data?.data instanceof ArrayBuffer) {
      buffer = Buffer.from(data.data);
    } else if (ArrayBuffer.isView(data?.data)) {
      const view = data.data as ArrayBufferView;
      buffer = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
    } else {
      throw new Error('Archivo no válido para guardar.');
    }

    const options = {
      title: 'Guardar archivo',
      defaultPath: join(app.getPath('downloads'), suggestedName),
    };
    const owner = BrowserWindow.fromWebContents(event.sender);
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { saved: false };
    await writeFile(result.filePath, buffer);
    return { saved: true, path: result.filePath };
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1040,
    minHeight: 700,
    show: false,
    backgroundColor: '#f3f4f6',
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const contents = mainWindow.webContents;
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith(localOrigin)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());

  void mainWindow.loadURL(`${localOrigin}/`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
      registerIpc();
      await startLocalServer();
      if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
      createWindow();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
      });
    })
    .catch((error: unknown) => {
      dialog.showErrorBox(APP_NAME, error instanceof Error ? error.message : 'No se pudo iniciar GDO PDF.');
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    localServer?.close();
  });
}
