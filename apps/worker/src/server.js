import { Worker } from 'bullmq';
import { loadConfig } from '@tracker/config';
import { createPool } from '@tracker/db';
import { OUT_QUEUE, backoffStrategy, createRedis } from '@tracker/queue';
import { processOutJob } from './process.js';

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL, { max: 5 });
const connection = createRedis(cfg.REDIS_URL);

const worker = new Worker(
  OUT_QUEUE,
  (job) => processOutJob({ pool, data: job.data, attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts }),
  { connection, concurrency: 10, settings: { backoffStrategy } },
);
worker.on('failed', (job, err) =>
  console.warn(`[worker] ${job?.id} attempt ${job?.attemptsMade} failed: ${err.message}`),
);
worker.on('error', (err) => console.error('[worker]', err.message));
console.log('[worker] waiting for postback-out jobs');

async function shutdown(signal) {
  console.log(`[worker] ${signal}: closing`);
  await worker.close().catch(() => {});
  await connection.quit().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
