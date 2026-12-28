import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  listInstalledFontFamilies,
  readInstalledFontBytes,
  resolveInstalledFont,
} from './systemFonts.js';
import {
  createUpdateService,
  UpdateFeedError,
  type Platform,
  type Runtime,
  type UpdateService,
} from './updates/service.js';

export interface CreateAppOptions {
  version: string;
  updateService: UpdateService;
  webDist?: string;
  serveStatic?: boolean;
}

function securityHeaders() {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        // La app se sirve por HTTP en la red local (sin TLS). Con
        // upgrade-insecure-requests el navegador intentaría cargar los assets
        // por HTTPS y la página quedaría en blanco fuera de localhost.
        upgradeInsecureRequests: null,
      },
    },
    // Sin HTTPS no tiene sentido HSTS (y en HTTP el navegador lo ignora).
    strictTransportSecurity: false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' },
  });
}

export function createApp(options: CreateAppOptions): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders());
  app.use(compression());
  app.use(express.json({ limit: '16kb' }));

  // La API nunca guarda documentos ni datos: solo salud y actualizaciones.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-GDO-Data-Policy', 'stateless; no-database; no-document-storage');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      name: 'GDO PDF',
      version: options.version,
      database: false,
      storage: 'none',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/updates/check', async (req, res) => {
    const runtimeParam = typeof req.query.runtime === 'string' ? req.query.runtime : 'web';
    const platformParam =
      typeof req.query.platform === 'string'
        ? req.query.platform
        : runtimeParam === 'desktop'
          ? ''
          : 'web';
    const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined;
    const currentVersion = typeof req.query.current === 'string' ? req.query.current : undefined;

    if (runtimeParam !== 'web' && runtimeParam !== 'desktop') {
      res.status(400).json({ ok: false, code: 'bad-request', error: 'Runtime no válido.' });
      return;
    }

    try {
      const result = await options.updateService.check({
        runtime: runtimeParam as Runtime,
        platform: platformParam as Platform,
        channel,
        currentVersion,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof UpdateFeedError) {
        const status = error.code === 'bad-request' ? 400 : error.code === 'channel-unavailable' ? 404 : 502;
        res.status(status).json({ ok: false, code: error.code, error: error.message });
        return;
      }
      res.status(500).json({ ok: false, code: 'internal', error: 'No se pudo comprobar la actualización.' });
    }
  });

  // Lista de familias tipográficas instaladas (las disponibles en Word) para el selector del editor.
  app.get('/api/system-fonts/list', async (_req, res) => {
    try {
      const families = await listInstalledFontFamilies();
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json({ ok: true, families });
    } catch {
      res.json({ ok: true, families: [] });
    }
  });

  // Fuentes instaladas en Windows (las de Word) para conservar o cambiar la tipografía al editar texto.
  // Solo se sirven fuentes del catálogo del registro.
  app.get('/api/system-fonts/resolve', async (req, res) => {
    const baseFont = typeof req.query.baseFont === 'string' ? req.query.baseFont.trim() : '';
    if (!baseFont || baseFont.length > 120) {
      res.status(400).json({ ok: false, code: 'bad-request', error: 'Indica el nombre de la fuente (baseFont).' });
      return;
    }
    const bold = req.query.bold === '1' || req.query.bold === 'true';
    const italic = req.query.italic === '1' || req.query.italic === 'true';
    const allowStyleFallback = req.query.fallback === '1' || req.query.fallback === 'true';
    try {
      const entry = await resolveInstalledFont(baseFont, bold, italic, allowStyleFallback);
      if (!entry) {
        res.status(404).json({ ok: false, code: 'font-not-found', error: 'La fuente no está instalada en este equipo.' });
        return;
      }
      const bytes = await readInstalledFontBytes(entry);
      const contentType = entry.format === 'otf' ? 'font/otf' : entry.format === 'ttc' ? 'font/collection' : 'font/ttf';
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-GDO-System-Font', entry.familyKey);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(bytes);
    } catch {
      res.status(500).json({ ok: false, code: 'internal', error: 'No se pudo leer la fuente instalada.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, code: 'not-found', error: 'Ruta de API no encontrada.' });
  });

  const indexHtml = options.webDist ? resolve(options.webDist, 'index.html') : '';
  const hasWeb = Boolean(options.serveStatic !== false && options.webDist && existsSync(indexHtml));

  if (hasWeb && options.webDist) {
    const webDist = options.webDist;
    app.use(
      express.static(webDist, {
        index: false,
        fallthrough: true,
        setHeaders(res, filePath) {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (normalized.endsWith('.html') || normalized.includes('/demo/')) {
            // El HTML y el PDF de ejemplo cambian entre versiones: revalidar siempre con ETag.
            res.setHeader('Cache-Control', 'no-cache');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      }),
    );

    // Fallback de la SPA: cualquier GET que no sea API ni un archivo existente
    // recibe index.html para que React Router resuelva la ruta.
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml, (error) => {
        if (error) next(error);
      });
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .status(200)
        .type('text/plain; charset=utf-8')
        .send(
          'GDO PDF API en marcha. Compila la web con "npm run build" o usa el servidor de desarrollo de Vite en el puerto 5173.',
        );
    });
  }

  // Manejo de errores sin filtrar trazas al cliente.
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (req.path.startsWith('/api/')) {
      res.status(500).json({ ok: false, code: 'internal', error: 'Error interno del servidor.' });
      return;
    }
    void error;
    res.status(500).type('text/plain; charset=utf-8').send('No se pudo cargar la aplicación. Inténtalo de nuevo.');
  });

  return app;
}

export function createDefaultUpdateService(config: {
  version: string;
  updateChannel: string;
  updateFeedUrl?: string;
  updateLocalFeed: string;
  updatePublicKey: string;
  updateKeyId: string;
  updateCacheTtlMs?: number;
}): UpdateService {
  return createUpdateService({
    appVersion: config.version,
    channel: config.updateChannel,
    publicKey: config.updatePublicKey,
    keyId: config.updateKeyId,
    feedUrl: config.updateFeedUrl,
    localFeedPath: config.updateLocalFeed,
    cacheTtlMs: config.updateCacheTtlMs,
  });
}
