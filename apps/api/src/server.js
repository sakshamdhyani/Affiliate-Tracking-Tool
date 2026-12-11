import fs from 'node:fs';
import path from 'node:path';
import { createClient } from 'redis';
import { RedisStore } from 'connect-redis';
import { loadConfig, ROOT_DIR } from '@tracker/config';
import { openGeo } from '@tracker/core';
import { createAlerter, createPool, settings } from '@tracker/db';
import { createOutQueue, createRedis, createRedisBus, createRedisKv, createRedisList } from '@tracker/queue';
import { createApiApp } from './app.js';
import { createWorkerWatch } from './workerWatch.js';

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL, { max: 5 });

const redis = createClient({ url: cfg.REDIS_URL });
redis.on('error', (err) => console.error('[api] redis error:', err.message));
await redis.connect();

const queue = createOutQueue(cfg.REDIS_URL);
queue.on('error', (err) => console.error('[api] queue error:', err.message));

const kvRedis = createRedis(cfg.REDIS_URL);
kvRedis.on('error', (err) => console.error('[api] redis (kv) error:', err.message));
const geo = await openGeo({ cityPath: cfg.GEOIP_CITY_PATH, asnPath: cfg.GEOIP_ASN_PATH });

const store = new RedisStore({ client: redis, prefix: 'trk:sess:', ttl: 7 * 24 * 60 * 60 });

// Hourly summaries are bucketed in the reporting time zone of .env.
await settings.set(pool, 'report_timezone', cfg.REPORT_TZ);

const alert = createAlerter({ pool, appKey: cfg.APP_KEY });
const watchWorker = createWorkerWatch({ kv: createRedisKv(kvRedis), alert });
setInterval(() => watchWorker().catch((err) => console.error('[api] worker watch:', err.message)), 30_000).unref();

const panelDir = path.join(ROOT_DIR, 'apps/panel/dist');
const app = createApiApp({
  alert,
  pool,
  cfg,
  store,
  queue,
  kv: createRedisKv(kvRedis),
  bus: createRedisBus({ publisher: kvRedis }),
  clickQueue: { clicks: createRedisList(kvRedis, 'q:clicks'), lp: createRedisList(kvRedis, 'q:lp') },
  geo,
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
    await kvRedis.quit().catch(() => {});
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
