import { app, BrowserWindow, Menu, dialog, ipcMain, shell, type IpcMainEvent } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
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

interface UpdateAsset {
  url: string;
  sha256: string;
  size: number;
}

type UpdateProgressPhase = 'downloading' | 'verifying' | 'installing';

interface UpdateProgress {
  phase: UpdateProgressPhase;
  received?: number;
  total?: number;
}

let updateBusy = false;

function parseUpdateAsset(payload: unknown): UpdateAsset {
  if (!payload || typeof payload !== 'object') throw new Error('Datos de actualización no válidos.');
  const candidate = payload as Record<string, unknown>;
  const url = typeof candidate.url === 'string' ? candidate.url : '';
  const sha256 = typeof candidate.sha256 === 'string' ? candidate.sha256.toLowerCase() : '';
  const size = typeof candidate.size === 'number' ? candidate.size : Number.NaN;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('La URL de la actualización no es válida.');
  }
  const localHttp = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !localHttp) {
    throw new Error('La actualización debe descargarse por HTTPS.');
  }
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('El hash SHA-256 de la actualización no es válido.');
  if (!Number.isSafeInteger(size) || size <= 0 || size > 1024 * 1024 * 1024) {
    throw new Error('El tamaño de la actualización no es válido.');
  }
  return { url, sha256, size };
}

async function downloadUpdate(asset: UpdateAsset, onProgress: (progress: UpdateProgress) => void): Promise<string> {
  const url = new URL(asset.url);
  const updatesDir = join(app.getPath('temp'), 'gdo-pdf-updates');
  await mkdir(updatesDir, { recursive: true });
  const rawName = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? 'GDO-PDF-Setup.exe');
  const safeName = rawName.replace(/[^\w.\-]+/g, '_');
  const target = join(updatesDir, safeName.toLowerCase().endsWith('.exe') ? safeName : `${safeName}.exe`);

  const response = await fetch(asset.url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`No se pudo descargar la actualización (HTTP ${response.status}).`);
  }

  const handle = await open(target, 'w');
  const hash = createHash('sha256');
  let received = 0;
  let lastEmit = 0;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      received += value.byteLength;
      if (received > asset.size) {
        throw new Error('El archivo descargado supera el tamaño esperado.');
      }
      hash.update(value);
      await handle.write(value);
      const now = Date.now();
      if (now - lastEmit >= 120) {
        lastEmit = now;
        onProgress({ phase: 'downloading', received, total: asset.size });
      }
    }
  } catch (error) {
    await handle.close();
    await rm(target, { force: true });
    throw error;
  }
  await handle.close();
  onProgress({ phase: 'downloading', received, total: asset.size });

  if (received !== asset.size) {
    await rm(target, { force: true });
    throw new Error(`El tamaño descargado (${received} bytes) no coincide con el esperado (${asset.size} bytes).`);
  }
  onProgress({ phase: 'verifying' });
  const digest = hash.digest('hex');
  if (digest !== asset.sha256) {
    await rm(target, { force: true });
    throw new Error('La verificación SHA-256 de la actualización ha fallado. No se ha instalado nada.');
  }
  return target;
}

function registerIpc(): void {
  ipcMain.on('gdo:info', (event) => {
    event.returnValue = { runtime: 'desktop', platform: PLATFORM, version: app.getVersion() };
  });

  // Controles de ventana propios (la ventana no tiene barra de título del sistema).
  const windowOf = (event: IpcMainEvent): BrowserWindow | null => BrowserWindow.fromWebContents(event.sender);
  ipcMain.on('gdo:window:minimize', (event) => windowOf(event)?.minimize());
  ipcMain.on('gdo:window:toggle-maximize', (event) => {
    const win = windowOf(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('gdo:window:close', (event) => windowOf(event)?.close());
  ipcMain.on('gdo:window:is-maximized', (event) => {
    event.returnValue = windowOf(event)?.isMaximized() ?? false;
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

  ipcMain.handle('gdo:update:install', async (event, payload: unknown) => {
    if (updateBusy) throw new Error('Ya hay una actualización en curso.');
    const asset = parseUpdateAsset(payload);
    if (!app.isPackaged) {
      throw new Error('La actualización automática solo está disponible en la aplicación instalada.');
    }
    if (process.platform !== 'win32') {
      throw new Error('La instalación automática está disponible en Windows. Descarga el instalador manualmente.');
    }

    updateBusy = true;
    const send = (progress: UpdateProgress): void => {
      if (!event.sender.isDestroyed()) event.sender.send('gdo:update-progress', progress);
    };

    try {
      send({ phase: 'downloading', received: 0, total: asset.size });
      const installer = await downloadUpdate(asset, send);
      send({ phase: 'installing' });

      if (process.env.GDO_UPDATE_DRY_RUN === '1') {
        updateBusy = false;
        return { started: false, dryRun: true, path: installer };
      }

      // Instalador NSIS por usuario (sin administrador) en modo silencioso: --updated
      // espera/cierra la app en ejecución y --force-run vuelve a abrir GDO PDF al terminar.
      const child = spawn(installer, ['/S', '--updated', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      setTimeout(() => app.quit(), 650);
      return { started: true, path: installer };
    } catch (error) {
      updateBusy = false;
      throw error;
    }
  });
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1040,
    minHeight: 700,
    show: false,
    backgroundColor: '#f3f4f6',
    title: APP_NAME,
    autoHideMenuBar: true,
    // Sin barra de título del sistema: la app ocupa toda la ventana. En Windows
    // y Linux la ventana es frameless y los botones de minimizar, maximizar y
    // cerrar son propios (cuadrados, con efecto al pasar el cursor) sobre la
    // barra superior de la interfaz. En macOS se conservan los semáforos nativos.
    ...(isMac ? { titleBarStyle: 'hidden' as const } : { frame: false }),
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  const notifyMaximized = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('gdo:window:maximized', mainWindow.isMaximized());
    }
  };
  mainWindow.on('maximize', notifyMaximized);
  mainWindow.on('unmaximize', notifyMaximized);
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
