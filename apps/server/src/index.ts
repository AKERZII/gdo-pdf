import { createApp, createDefaultUpdateService } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
let updateService;
try {
  updateService = createDefaultUpdateService(config);
} catch (error) {
  console.error('[GDO PDF] Configuración de actualizaciones inválida:', error instanceof Error ? error.message : error);
  process.exit(1);
}

const app = createApp({
  version: config.version,
  updateService,
  webDist: config.webDist,
});

const server = app.listen(config.port, config.host, () => {
  console.log(`\n  GDO PDF ${config.version}`);
  console.log(`  Servidor: http://localhost:${config.port}`);
  console.log(`  Web:      ${config.webDist}`);
  console.log(`  Feed:     ${config.updateFeedUrl ?? config.updateLocalFeed} (${config.updateChannel})`);
  console.log('  Base de datos: ninguna · Documentos: solo en el navegador\n');
});

function shutdown(signal: string) {
  console.log(`\n[GDO PDF] ${signal} recibido, cerrando servidor…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
