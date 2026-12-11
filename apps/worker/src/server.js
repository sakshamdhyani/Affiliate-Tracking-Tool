import { Worker } from 'bullmq';
import { loadConfig } from '@tracker/config';
import { outboundFetch, sendOnce } from '@tracker/core';
import { createAlerter, createPool, settings } from '@tracker/db';
import {
  OUT_QUEUE, QUEUE_ALERT_LENGTH, backoffStrategy, createRedis, createRedisBus, createRedisClickCache, createRedisKv,
  createRedisList, drainClicks,
} from '@tracker/queue';
import { checkDomains, checkSummaries, maintain, rebuildCapCounters } from './jobs.js';
import { every, oncePerDay } from './schedule.js';
import { processOutJob } from './process.js';
import { alertDomainErrors, runHealthAlerts, runMonitors } from './monitoring.js';

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL, { max: 5 });
const connection = createRedis(cfg.REDIS_URL);
const alert = createAlerter({ pool, appKey: cfg.APP_KEY });
// Postback and monitor URLs are typed in by buyers and affiliates.
const fetchImpl = outboundFetch(cfg);
const send = (req) => sendOnce({ ...req, fetchImpl });

const worker = new Worker(
  OUT_QUEUE,
  (job) => processOutJob({ pool, data: job.data, attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts, send, alert }),
  { connection, concurrency: 10, settings: { backoffStrategy } },
);
worker.on('failed', (job, err) =>
  console.warn(`[worker] ${job?.id} attempt ${job?.attemptsMade} failed: ${err.message}`),
);
worker.on('error', (err) => console.error('[worker]', err.message));

const redis = createRedis(cfg.REDIS_URL);
redis.on('error', (err) => console.error('[worker] redis error:', err.message));
const kv = createRedisKv(redis);
const bus = createRedisBus({ publisher: redis });
const clickQueue = {
  clicks: createRedisList(redis, 'q:clicks'),
  lp: createRedisList(redis, 'q:lp'),
  cache: createRedisClickCache(redis),
};

await settings.set(pool, 'report_timezone', cfg.REPORT_TZ).catch((err) => console.error('[worker]', err.message));
await rebuildCapCounters(pool, kv).catch((err) => console.error('[worker] cap counters:', err.message));

let alerted = false;
const stop = [
  // The click writer: up to 500 rows per insert, at least once a second.
  every(1000, 'writer', async () => {
    const waiting = await clickQueue.clicks.length();
    if (waiting > QUEUE_ALERT_LENGTH && !alerted) console.error(`[writer] ALERT: ${waiting} clicks are waiting`);
    alerted = waiting > QUEUE_ALERT_LENGTH;
    await drainClicks({ pool, queue: clickQueue });
  }),
  every(10_000, 'heartbeat', () => kv.set('worker:heartbeat', new Date().toISOString(), 86_400)),
  every(3_600_000, 'maintenance', oncePerDay(async () => {
    await maintain(pool);
    await checkSummaries(pool, { tz: cfg.REPORT_TZ });
  }, cfg.REPORT_TZ)),
  every(10 * 60_000, 'domains', async () => {
    await checkDomains(pool, { serverIp: cfg.SERVER_IP });
    await alertDomainErrors({ pool, alert });
  }),
  every(30_000, 'monitors', () => runMonitors({ pool, alert, publish: (m) => bus.publish(m), fetchImpl })),
  every(60_000, 'health', () => runHealthAlerts({ pool, alert, clickQueue, diskPath: cfg.PAGES_DIR })),
];
console.log('[worker] running: postback-out, click writer, maintenance, domain checks, page monitors, alerts');

async function shutdown(signal) {
  console.log(`[worker] ${signal}: closing`);
  await Promise.allSettled(stop.map((s) => s()));
  await worker.close().catch(() => {});
  await connection.quit().catch(() => {});
  await redis.quit().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
