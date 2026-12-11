// Shared by the smoke scripts. Since v0.4 the click server keeps its configuration in memory and
// the worker writes the clicks, so a script that edits the database must say so and then wait.
import { createRedis, createRedisBus } from '@tracker/queue';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tells running click servers that the database was changed directly. */
export async function announceChange(cfg) {
  const redis = createRedis(cfg.REDIS_URL);
  try {
    createRedisBus({ publisher: redis }).publish({ entity: 'all' });
    await sleep(700);
  } finally {
    await redis.quit();
  }
}

/** Rows of a query once there are at least `min` of them (the writer runs every second). */
export async function rowsWhenWritten(pool, sql, params, min = 1, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const { rows } = await pool.query(sql, params);
    if (rows.length >= min || Date.now() > end) return rows;
    await sleep(150);
  }
}
