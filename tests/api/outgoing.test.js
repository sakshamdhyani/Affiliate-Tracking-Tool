// T-0208: retries and resend of outgoing postbacks, run against a real local HTTP server.
import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_ATTEMPTS, RETRY_DELAYS_MS, retryDelay, sendOnce } from '@tracker/core';
import { backoffStrategy } from '@tracker/queue';
import { processOutJob } from '../../apps/worker/src/process.js';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

describe('outgoing postbacks: retries, log and resend', () => {
  let env;
  let agent;
  let server;
  let base;
  const hits = [];
  let respondWith = 500;

  beforeAll(async () => {
    env = await createTestEnv();
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        hits.push({ method: req.method, url: req.url, body });
        res.statusCode = respondWith;
        res.end(respondWith === 200 ? 'OK' : 'server broke');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await env.close();
  });
  beforeEach(async () => {
    await env.reset();
    agent = await env.loggedInAgent();
    hits.length = 0;
    respondWith = 500;
  });

  async function conversionJob(method = 'GET') {
    const source = (
      await agent
        .post('/api/sources')
        .send({
          name: 'Aff',
          mapping: [{ param: 'click_id', field: 'external_id' }],
          postback_url: `${base}/cb?clickid={external_id}&status={status}`,
          postback_method: method,
          postback_statuses: ['lead'],
        })
        .expect(201)
    ).body;
    await seedCampaign(env, agent, { sourceId: source.id });
    await env.click().get('/abc').set('Host', TRACK_HOST).query({ click_id: 'TEST123' });
    const { rows } = await env.pool.query('SELECT subid FROM clicks');
    await env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid: rows[0].subid, status: 'lead' }).expect(200);
    expect(env.queue.jobs).toHaveLength(1);
    return env.queue.jobs[0];
  }

  const attempts = async () =>
    (await env.pool.query('SELECT attempt, http_status, ok, will_retry, error, response FROM postback_out_log ORDER BY id')).rows;

  it('T-0208: with a 500 receiver there are 6 logged attempts over about 9 hours; resend succeeds once it is fixed', async () => {
    const job = await conversionJob();
    expect(job.opts.attempts).toBe(MAX_ATTEMPTS);
    expect(MAX_ATTEMPTS).toBe(6);

    // The worker runs one attempt per call; BullMQ waits retryDelay() between them.
    for (let made = 0; made < MAX_ATTEMPTS; made++) {
      await expect(processOutJob({ pool: env.pool, data: job.data, attemptsMade: made })).rejects.toThrow('HTTP 500');
    }
    expect(hits).toHaveLength(6);
    expect(hits[0].url).toBe('/cb?clickid=TEST123&status=lead');
    const log = await attempts();
    expect(log.map((a) => a.attempt)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(log.map((a) => a.will_retry)).toEqual([true, true, true, true, true, false]);
    expect(log.every((a) => a.http_status === 500 && a.ok === false && a.response === 'server broke')).toBe(true);

    // Delays 1 min, 5 min, 30 min, 2 h, 6 h → 8 h 36 min.
    expect(RETRY_DELAYS_MS.map((_, i) => retryDelay(i + 1) / 60000)).toEqual([1, 5, 30, 120, 360]);
    expect(RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) / 3_600_000).toBeCloseTo(8.6, 1);
    expect(backoffStrategy(2)).toBe(300_000);

    // Filters of the outgoing log: all six are failed/pending as marked.
    const failed = (await agent.get('/api/postbacks/out?state=failed').expect(200)).body.items;
    const pending = (await agent.get('/api/postbacks/out?state=pending').expect(200)).body.items;
    expect(failed).toHaveLength(1);
    expect(pending).toHaveLength(5);
    expect((await agent.get('/api/postbacks/out?state=sent').expect(200)).body.items).toHaveLength(0);

    // Fix the receiver, press Resend on the last attempt.
    respondWith = 200;
    env.queue.jobs.length = 0;
    const res = await agent.post(`/api/postbacks/out/${failed[0].id}/resend`).expect(202);
    expect(env.queue.jobs).toHaveLength(1);
    const resend = env.queue.jobs[0];
    expect(resend.opts.jobId).toBe(res.body.job_id);
    expect(resend.opts.jobId).not.toBe(job.opts.jobId);
    expect(resend.data).toEqual(job.data);
    await processOutJob({ pool: env.pool, data: resend.data, attemptsMade: 0 });
    expect((await agent.get('/api/postbacks/out?state=sent').expect(200)).body.items).toHaveLength(1);
    await agent.post('/api/postbacks/out/999999/resend').expect(404);
  });

  it('a successful first attempt is logged once and does not retry', async () => {
    const job = await conversionJob();
    respondWith = 200;
    await processOutJob({ pool: env.pool, data: job.data, attemptsMade: 0 });
    expect(await attempts()).toEqual([{ attempt: 1, http_status: 200, ok: true, will_retry: false, error: null, response: 'OK' }]);
  });

  it('POST postbacks send the query pairs as a form body', async () => {
    const job = await conversionJob('POST');
    respondWith = 200;
    await processOutJob({ pool: env.pool, data: job.data, attemptsMade: 0 });
    expect(hits[0]).toMatchObject({ method: 'POST', body: 'clickid=TEST123&status=lead' });
  });

  it('an unreachable server or a timeout is a failed attempt with a readable error, never an exception', async () => {
    const dead = await sendOnce({ url: 'http://127.0.0.1:1/x' });
    expect(dead).toMatchObject({ ok: false, httpStatus: null });
    expect(dead.error).toBeTruthy();
    const slow = await sendOnce({ url: `${base}/x`, timeoutMs: 1, fetchImpl: () => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('t'), { name: 'TimeoutError' })), 5)) });
    expect(slow.error).toBe('timeout after 10 s');
  });

  it('resend without a queue answers 503', async () => {
    const job = await conversionJob();
    await processOutJob({ pool: env.pool, data: job.data, attemptsMade: 0 }).catch(() => {});
    const id = (await attempts()).length ? (await env.pool.query('SELECT id FROM postback_out_log LIMIT 1')).rows[0].id : 0;
    const { createApiApp } = await import('../../apps/api/src/app.js');
    const session = (await import('express-session')).default;
    const request = (await import('supertest')).default;
    const bare = request.agent(createApiApp({ pool: env.pool, cfg: env.cfg, store: new session.MemoryStore() }));
    await bare.post('/api/auth/login').send({ email: 'admin@example.com', password: 'correct-horse-battery' }).expect(200);
    await bare.post(`/api/postbacks/out/${id}/resend`).expect(503);
  });
});
