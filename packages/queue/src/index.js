// BullMQ queue for outgoing postbacks (release plan v0.2). Shared by the click server,
// the API (resend, import) and the worker, so job options live in one place.
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { MAX_ATTEMPTS, retryDelay } from '@tracker/core';

export const OUT_QUEUE = 'postback-out';
const KEEP_SECONDS = 30 * 24 * 3600; // finished jobs are kept so a job id is not reused

/** BullMQ needs maxRetriesPerRequest: null on its connections. */
export function createRedis(url) {
  return new IORedis(url, { maxRetriesPerRequest: null });
}

export function createOutQueue(redisUrl) {
  const connection = createRedis(redisUrl);
  const queue = new Queue(OUT_QUEUE, { connection });
  const close = queue.close.bind(queue);
  queue.close = async () => {
    await close();
    await connection.quit().catch(() => {});
  };
  return queue;
}

export const jobOptions = {
  attempts: MAX_ATTEMPTS,
  backoff: { type: 'custom' },
  removeOnComplete: { age: KEEP_SECONDS },
  removeOnFail: { age: KEEP_SECONDS },
};

/** Backoff strategy for the worker: 1 min, 5 min, 30 min, 2 h, 6 h. */
export const backoffStrategy = (attemptsMade) => retryDelay(attemptsMade);

/**
 * Adds jobs ({jobId, data}) to the queue. The conversion is already committed, so a queue
 * failure is logged, not thrown: the postback still answers OK and the attempt can be resent.
 * `queue` may be null (tests, or no Redis).
 */
export async function enqueueJobs(queue, jobs, log = console) {
  if (!queue || !jobs?.length) return;
  for (const job of jobs) {
    try {
      await queue.add('postback-out', job.data, { ...jobOptions, jobId: job.jobId });
    } catch (err) {
      log.error(`[queue] could not queue ${job.jobId}: ${err.message}`);
    }
  }
}

/** Key-value store on Redis with the same interface as core's createMemoryKv (uniqueness, sticky, click limits). */
export function createRedisKv(redis) {
  return {
    async exists(key) {
      return (await redis.exists(key)) === 1;
    },
    async setNx(key, ttlSec) {
      return (await redis.set(key, '1', 'EX', ttlSec, 'NX')) === 'OK';
    },
    get: (key) => redis.get(key),
    async set(key, value, ttlSec) {
      if (ttlSec) await redis.set(key, value, 'EX', ttlSec);
      else await redis.set(key, value);
    },
    async incr(key, expireAtMs = null) {
      const n = await redis.incr(key);
      if (n === 1 && expireAtMs) await redis.pexpireat(key, expireAtMs);
      return n;
    },
    async count(key) {
      return Number((await redis.get(key)) ?? 0);
    },
  };
}

/** For the click path: fails at once when Redis is away (so the caller can fall back) instead of waiting. */
export function createFastRedis(url) {
  return new IORedis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 1000 });
}

/** A key-value store that never fails a click: with Redis away, visitors count as new and caps as free. */
export function failSafeKv(kv, log = console) {
  const fallback = { exists: false, setNx: true, get: null, set: undefined, incr: 0, count: 0 };
  return Object.fromEntries(
    Object.entries(fallback).map(([name, value]) => [
      name,
      async (...args) => {
        try {
          return await kv[name](...args);
        } catch (err) {
          log.error(`[kv] ${name} failed: ${err.message}`);
          return value;
        }
      },
    ]),
  );
}

export * from './clicks.js';
export * from './bus.js';
