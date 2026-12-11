// Release v1.1: a conversion's outgoing postback survives Redis being away.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { outbox } from '@tracker/db';
import { enqueueJobs } from '@tracker/queue';
import { createClickApp } from '../../apps/click/src/app.js';
import { sendOutbox } from '../../apps/worker/src/jobs.js';
import request from 'supertest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const quiet = { log() {}, warn() {}, error() {} };

describe('v1.1 outbox', () => {
  let env;
  let admin;

  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());

  beforeEach(async () => {
    await env.reset();
    admin = await env.loggedInAgent();
    const source = (
      await admin.post('/api/sources').send({ name: 'Aff', mapping: [], postback_url: 'https://aff.example.com/pb?s={status}', postback_statuses: ['lead'] }).expect(201)
    ).body;
    await seedCampaign(env, admin, { alias: 'out', sourceId: source.id });
  });

  const click = async () => {
    const res = await env.click().get('/out').set('Host', TRACK_HOST).set('User-Agent', UA).expect(302);
    return new URL(res.headers.location).searchParams.get('s');
  };
  const left = async () => (await env.pool.query('SELECT count(*)::int AS n FROM postback_outbox')).rows[0].n;

  it('nothing stays behind when the queue takes the job', async () => {
    await env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid: await click(), status: 'lead' }).expect(200);
    expect(env.queue.jobs).toHaveLength(1);
    expect(await left()).toBe(0);
  });

  it('with Redis away the postback still answers OK, and the worker queues the job later, once', async () => {
    const subid = await click();
    const down = { add: () => new Promise((_, reject) => reject(new Error('Connection is closed'))) };
    const app = createClickApp({ pool: env.pool, pagesDir: env.pagesDir, cacheTtlMs: 0, queue: down, kv: env.kv, secret: 's' });
    await request(app).get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status: 'lead' }).expect(200);
    expect(await left()).toBe(1);

    expect(await sendOutbox(env.pool, down, { seconds: 0, log: quiet })).toBe(0); // still away
    expect(await left()).toBe(1);
    expect(await sendOutbox(env.pool, env.queue)).toBe(0); // too fresh: its request may still be at it

    expect(await sendOutbox(env.pool, env.queue, { seconds: 0 })).toBe(1);
    expect(env.queue.jobs).toHaveLength(1);
    expect(env.queue.jobs[0].data).toMatchObject({ targetType: 'source', url: 'https://aff.example.com/pb?s=lead' });
    expect(await left()).toBe(0);
    expect(await outbox.waiting(env.pool, { seconds: 0 })).toEqual([]);
  });

  it('does not wait for a queue that never answers', async () => {
    const stuck = { add: () => new Promise(() => {}) };
    const started = Date.now();
    expect(await enqueueJobs(stuck, [{ jobId: 'a', data: {} }, { jobId: 'b', data: {} }], quiet, { timeoutMs: 100 })).toEqual([]);
    expect(Date.now() - started < 1000).toBe(true);
  });
});
