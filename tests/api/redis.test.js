// The Redis side of v0.4 against a real Redis. Runs only when TEST_REDIS_URL is set (CI sets it).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFastRedis, createRedis, createRedisBus, createRedisClickCache, createRedisList } from '@tracker/queue';

const url = process.env.TEST_REDIS_URL;

describe.skipIf(!url)('v0.4 Redis click queue', () => {
  let redis;
  let subscriber;
  const key = `test:q:${process.pid}:${Date.now()}`;

  beforeAll(async () => {
    redis = createFastRedis(url);
    subscriber = createRedis(url);
    await new Promise((resolve) => redis.once('ready', resolve));
  });
  afterAll(async () => {
    await redis.del(key, `${key}:processing`, `${key}:dead`);
    await redis.quit();
    await subscriber.quit();
  });

  it('T-0402: a batch stays in the queue until acknowledged, oldest first', async () => {
    const list = createRedisList(redis, key);
    for (const n of [1, 2, 3]) await list.push({ n });
    expect(await list.take(2)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(await list.take(2)).toEqual([{ n: 1 }, { n: 2 }]); // the write failed: same batch again
    expect(await list.length()).toBe(3);
    await list.ack();
    expect(await list.take(2)).toEqual([{ n: 3 }]);
    await list.ack();
    expect(await list.take(2)).toEqual([]);
  });

  it('T-0403: a cached click can be read back, and expires', async () => {
    const cache = createRedisClickCache(redis);
    const subid = `t${Date.now().toString(36)}`;
    await cache.set(subid, { subid, params: { a: '1' } });
    expect(await cache.get(subid)).toEqual({ subid, params: { a: '1' } });
    expect(await redis.ttl(`c:${subid}`)).toBeGreaterThan(47 * 3600);
    await redis.del(`c:${subid}`);
  });

  it('T-0404: a published change reaches the subscriber', async () => {
    const bus = createRedisBus({ publisher: redis, subscriber });
    const seen = [];
    let arrived;
    const message = new Promise((resolve) => (arrived = resolve));
    let subscribed;
    const ready = new Promise((resolve) => (subscribed = resolve));
    bus.subscribe((m) => {
      seen.push(m);
      if (m.entity === 'all') subscribed();
      else arrived();
    });
    await ready; // the full reload asked for on (re)connect
    await new Promise((resolve) => setTimeout(resolve, 200));
    bus.publish({ entity: 'campaign', id: 7 });
    await message;
    expect(seen.at(-1)).toEqual({ entity: 'campaign', id: 7 });
  });
});
