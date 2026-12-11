import { openGeo } from '@tracker/core';
import { loadConfig } from '@tracker/config';
import { createPool } from '@tracker/db';
import { createOutQueue, createRedis, createRedisKv } from '@tracker/queue';
import { createClickApp } from './app.js';

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL);
const queue = createOutQueue(cfg.REDIS_URL);
queue.on('error', (err) => console.error('[click] queue error:', err.message));
const redis = createRedis(cfg.REDIS_URL);
redis.on('error', (err) => console.error('[click] redis error:', err.message));
const geo = await openGeo({ cityPath: cfg.GEOIP_CITY_PATH, asnPath: cfg.GEOIP_ASN_PATH });
if (!geo.loaded.city) console.warn('[click] no GeoLite2-City file: country, region and city stay empty');
const app = createClickApp({
  pool, pagesDir: cfg.PAGES_DIR, queue, kv: createRedisKv(redis), geo, secret: cfg.SESSION_SECRET,
});

const server = app.listen(cfg.CLICK_PORT, '127.0.0.1', () => {
  console.log(`[click] listening on 127.0.0.1:${cfg.CLICK_PORT} (pages: ${cfg.PAGES_DIR})`);
});
server.keepAliveTimeout = 65_000;

function shutdown(signal) {
  console.log(`[click] ${signal}: closing`);
  server.close(() => Promise.allSettled([queue.close(), redis.quit(), pool.end()]).finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
