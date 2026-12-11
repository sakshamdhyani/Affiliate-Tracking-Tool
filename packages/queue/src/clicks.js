// The click write path (release plan v0.4):
//   click server → q:clicks (and c:<subid> for 48 h) → writer → Postgres in batches
//   landing → offer → q:lp → writer
// If Redis cannot be reached the click server writes straight to Postgres.
import { clicks, stats } from '@tracker/db';

export const CLICK_CACHE_SECONDS = 48 * 3600;
export const BATCH_SIZE = 500;
export const QUEUE_ALERT_LENGTH = 50_000;

/** A queue the writer empties in batches; a batch stays "in progress" until it is acknowledged. */
export function createMemoryList() {
  let waiting = [];
  let processing = [];
  const dead = [];
  return {
    dead,
    async push(item) {
      waiting.push(item);
    },
    async take(n) {
      if (!processing.length) processing = waiting.splice(0, n);
      return [...processing];
    },
    async ack() {
      processing = [];
    },
    async bury(item) {
      dead.push(item);
    },
    async length() {
      return waiting.length + processing.length;
    },
    clear() {
      waiting = [];
      processing = [];
      dead.length = 0;
    },
  };
}

// Moves up to ARGV[1] items to the processing list in one step.
const TAKE = `
for i = 1, tonumber(ARGV[1]) do
  if not redis.call('LMOVE', KEYS[1], KEYS[2], 'RIGHT', 'LEFT') then break end
end
return redis.call('LRANGE', KEYS[2], 0, -1)`;

export function createRedisList(redis, key) {
  const processing = `${key}:processing`;
  return {
    push: (item) => redis.lpush(key, JSON.stringify(item)),
    async take(n) {
      let raw = await redis.lrange(processing, 0, -1); // left over from a failed write
      if (!raw.length) raw = await redis.eval(TAKE, 2, key, processing, n);
      return raw.map((r) => JSON.parse(r)).reverse();
    },
    ack: () => redis.del(processing),
    bury: (item) => redis.lpush(`${key}:dead`, JSON.stringify(item)),
    async length() {
      return (await redis.llen(key)) + (await redis.llen(processing));
    },
  };
}

export function createMemoryClickCache() {
  const map = new Map();
  return {
    async get(subid) {
      return map.get(subid) ?? null;
    },
    async set(subid, row) {
      map.set(subid, row);
    },
    clear: () => map.clear(),
  };
}

export function createRedisClickCache(redis) {
  return {
    async get(subid) {
      const raw = await redis.get(`c:${subid}`);
      return raw ? JSON.parse(raw) : null;
    },
    set: (subid, row) => redis.set(`c:${subid}`, JSON.stringify(row), 'EX', CLICK_CACHE_SECONDS),
  };
}

/**
 * What the click server uses. Without `queue` every click is written at once (tests, no Redis).
 *
 * @param {object} p
 * @param {import('pg').Pool} p.pool
 * @param {{clicks:object, lp:object, cache:object}} [p.queue]
 */
export function createClickPipeline({ pool, queue = null, log = console }) {
  return {
    async record(row) {
      if (queue) {
        try {
          await queue.cache.set(row.subid, row);
          await queue.clicks.push(row);
          return;
        } catch (err) {
          log.error(`[click] queue unavailable, writing directly: ${err.message}`);
        }
      }
      await clicks.insertRows(pool, [row]);
    },

    /** From the cache first, so it works before the writer has stored the click. */
    async find(subid) {
      if (!queue) return null;
      try {
        return await queue.cache.get(subid);
      } catch (err) {
        log.error(`[click] click cache unavailable: ${err.message}`);
        return null;
      }
    },

    async landingClick(click, offerId, at = new Date()) {
      const event = { subid: click.subid, offerId, at: at.toISOString() };
      if (queue) {
        try {
          await queue.cache.set(click.subid, { ...click, offer_id: offerId, lp_clicked_at: click.lp_clicked_at ?? event.at });
          await queue.lp.push(event);
          return;
        } catch (err) {
          log.error(`[click] queue unavailable, writing directly: ${err.message}`);
        }
      }
      await stats.applyLandingClick(pool, event);
    },
  };
}

// Class 22 = bad value, 23 = constraint: this row will never go in. Anything else (database down) is retried.
const isBadRow = (err) => /^(22|23)/.test(err.code ?? '');

async function writeBatch(pool, list, batch, log) {
  try {
    await clicks.insertRows(pool, batch);
  } catch (err) {
    if (!isBadRow(err)) throw err;
    for (const row of batch) {
      try {
        await clicks.insertRows(pool, [row]);
      } catch (rowErr) {
        if (!isBadRow(rowErr)) throw rowErr;
        log.error(`[writer] click ${row.subid} set aside: ${rowErr.message}`);
        await list.bury(row);
      }
    }
  }
}

/**
 * One pass of the writer: all waiting clicks, then the landing clicks.
 * Throws when the database is unavailable; nothing is lost and the next pass retries.
 */
export async function drainClicks({ pool, queue, batchSize = BATCH_SIZE, now = Date.now(), log = console }) {
  let written = 0;
  for (;;) {
    const batch = await queue.clicks.take(batchSize);
    if (!batch.length) break;
    await writeBatch(pool, queue.clicks, batch, log);
    await queue.clicks.ack();
    written += batch.length;
    if (batch.length < batchSize) break;
  }

  const events = await queue.lp.take(batchSize);
  const later = [];
  for (const event of events) {
    // The click may still be waiting in the queue: try again, for as long as the click cache lives.
    if (!(await stats.applyLandingClick(pool, event)) && now - Date.parse(event.at) < CLICK_CACHE_SECONDS * 1000) later.push(event);
  }
  if (events.length) await queue.lp.ack();
  for (const event of later) await queue.lp.push(event);
  return { clicks: written, landingClicks: events.length - later.length };
}
