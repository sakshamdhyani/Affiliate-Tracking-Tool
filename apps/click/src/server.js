import { loadConfig } from '@tracker/config';
import { createPool } from '@tracker/db';
import { createOutQueue } from '@tracker/queue';
import { createClickApp } from './app.js';

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL);
const queue = createOutQueue(cfg.REDIS_URL);
queue.on('error', (err) => console.error('[click] queue error:', err.message));
const app = createClickApp({ pool, pagesDir: cfg.PAGES_DIR, queue });

const server = app.listen(cfg.CLICK_PORT, '127.0.0.1', () => {
  console.log(`[click] listening on 127.0.0.1:${cfg.CLICK_PORT} (pages: ${cfg.PAGES_DIR})`);
});
server.keepAliveTimeout = 65_000;

function shutdown(signal) {
  console.log(`[click] ${signal}: closing`);
  server.close(() => Promise.allSettled([queue.close(), pool.end()]).finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
