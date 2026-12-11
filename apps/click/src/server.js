import { openGeo, setCapCounter } from '@tracker/core';
import { loadConfig } from '@tracker/config';
import { createPool, offers } from '@tracker/db';
import {
  createFastRedis, createOutQueue, createRedis, createRedisBus, createRedisClickCache, createRedisKv,
  createRedisList, failSafeKv,
} from '@tracker/queue';
import { createClickApp } from './app.js';

const FULL_RELOAD_MS = 5 * 60_000;

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL);
const queue = createOutQueue(cfg.REDIS_URL);
queue.on('error', (err) => console.error('[click] queue error:', err.message));

const redis = createFastRedis(cfg.REDIS_URL);
const subscriber = createRedis(cfg.REDIS_URL);
for (const r of [redis, subscriber]) r.on('error', (err) => console.error('[click] redis error:', err.message));
await new Promise((resolve) => {
  redis.once('ready', resolve);
  setTimeout(resolve, 3000).unref(); // start anyway: clicks are then written straight to Postgres
});

const kv = failSafeKv(createRedisKv(redis));
const geo = await openGeo({ cityPath: cfg.GEOIP_CITY_PATH, asnPath: cfg.GEOIP_ASN_PATH });
if (!geo.loaded.city) console.warn('[click] no GeoLite2-City file: country, region and city stay empty');
const app = createClickApp({
  pool,
  pagesDir: cfg.PAGES_DIR,
  queue,
  kv,
  geo,
  secret: cfg.SESSION_SECRET,
  bus: createRedisBus({ publisher: redis, subscriber }),
  clickQueue: {
    clicks: createRedisList(redis, 'q:clicks'),
    lp: createRedisList(redis, 'q:lp'),
    cache: createRedisClickCache(redis),
  },
});

// Load the configuration and today's cap counters before taking traffic.
await app.locals.config.reload().catch((err) => console.error('[click] configuration not loaded yet:', err.message));
for (const offer of await offers.capUsage(pool).catch(() => [])) await setCapCounter(kv, offer);
setInterval(() => app.locals.config.reload().catch((err) => console.error('[click] reload:', err.message)), FULL_RELOAD_MS).unref();

const server = app.listen(cfg.CLICK_PORT, '127.0.0.1', () => {
  console.log(`[click] listening on 127.0.0.1:${cfg.CLICK_PORT} (pages: ${cfg.PAGES_DIR})`);
});
server.keepAliveTimeout = 65_000;

function shutdown(signal) {
  console.log(`[click] ${signal}: closing`);
  server.close(() => Promise.allSettled([queue.close(), redis.quit(), subscriber.quit(), pool.end()]).finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
