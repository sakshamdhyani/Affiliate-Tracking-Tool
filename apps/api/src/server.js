import fs from 'node:fs';
import path from 'node:path';
import { createClient } from 'redis';
import { RedisStore } from 'connect-redis';
import { loadConfig, ROOT_DIR } from '@tracker/config';
import { createPool } from '@tracker/db';
import { createOutQueue } from '@tracker/queue';
import { createApiApp } from './app.js';

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL, { max: 5 });

const redis = createClient({ url: cfg.REDIS_URL });
redis.on('error', (err) => console.error('[api] redis error:', err.message));
await redis.connect();

const queue = createOutQueue(cfg.REDIS_URL);
queue.on('error', (err) => console.error('[api] queue error:', err.message));

const store = new RedisStore({ client: redis, prefix: 'trk:sess:', ttl: 7 * 24 * 60 * 60 });

const panelDir = path.join(ROOT_DIR, 'apps/panel/dist');
const app = createApiApp({
  pool,
  cfg,
  store,
  queue,
  panelDir: fs.existsSync(path.join(panelDir, 'index.html')) ? panelDir : undefined,
});

const server = app.listen(cfg.API_PORT, '127.0.0.1', () => {
  console.log(`[api] listening on 127.0.0.1:${cfg.API_PORT}`);
});

function shutdown(signal) {
  console.log(`[api] ${signal}: closing`);
  server.close(async () => {
    await redis.quit().catch(() => {});
    await queue.close().catch(() => {});
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
