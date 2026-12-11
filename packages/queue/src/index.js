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
