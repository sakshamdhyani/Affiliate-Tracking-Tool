// Release v0.4, "ready for full traffic": queued click writes, config cache, summaries, reports,
// caps, currency, domains and retention. T-0401 is tests/load/k6.js; T-0407 needs a real server.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { resolveCap, createMemoryKv } from '@tracker/core';
import { SYSTEM, reportBuilder, stats } from '@tracker/db';
import { createClickPipeline, createMemoryBus, createMemoryClickCache, createMemoryList, drainClicks } from '@tracker/queue';
import { createApiApp } from '../../apps/api/src/app.js';
import { createClickApp } from '../../apps/click/src/app.js';
import { checkSummaries, rebuildCapCounters } from '../../apps/worker/src/jobs.js';
import { ADMIN, createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const quiet = { log() {}, error() {}, warn() {} };

describe('v0.4 full traffic', () => {
  let env;
  let agent;
  let seeded;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    agent = await env.loggedInAgent();
    seeded = await seedCampaign(env, agent);
  });

  const visit = (app, path = '/abc', ip = '203.0.113.1') =>
    request(app).get(path).set('Host', TRACK_HOST).set('User-Agent', UA).set('X-Forwarded-For', ip);
  const click = (path, ip) => visit(env.clickApp, path, ip);
  const postback = (app, query) => request(app).get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query(query);
  const subidOf = (res) => new URL(res.headers.location).searchParams.get('s');
  const count = async (table) => (await env.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const daysAgo = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - n * 86_400_000));
  const report = async (body) => (await agent.post('/api/reports/query').send({ from: daysAgo(6), to: today(), ...body }).expect(200)).body;
  const offer = async (body) => (await agent.post('/api/offers').send({ type: 'redirect', url: 'https://x.example.com/?s={subid}', ...body }).expect(201)).body;

  function queuedClickApp(pool = env.pool, extra = {}) {
    const queue = { clicks: createMemoryList(), lp: createMemoryList(), cache: createMemoryClickCache() };
    const app = createClickApp({ pool, pagesDir: env.pagesDir, queue: env.queue, kv: env.kv, clickQueue: queue, cacheTtlMs: 0, ...extra });
    return { app, queue };
  }

  it('T-0402: clicks wait in the queue while the database is down and none are lost', async () => {
    const { app, queue } = queuedClickApp(env.pool, { cacheTtlMs: Infinity });
    await app.locals.config.reload();
    for (let i = 0; i < 12; i++) await visit(app).expect(302);
    expect(await count('clicks')).toBe(0);

    const down = {
      query: async () => {
        throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
      },
    };
    let failed = false;
    await drainClicks({ pool: down, queue, log: quiet }).catch(() => (failed = true));
    expect(failed).toBe(true);
    expect(await queue.clicks.length()).toBe(12);

    await drainClicks({ pool: env.pool, queue, batchSize: 5, log: quiet });
    await drainClicks({ pool: env.pool, queue, batchSize: 5, log: quiet });
    await drainClicks({ pool: env.pool, queue, batchSize: 5, log: quiet });
    expect(await count('clicks')).toBe(12);
    expect(await queue.clicks.length()).toBe(0);
    expect((await report({ group_by: ['campaign_id'] })).items[0]).toMatchObject({ clicks: 12, names: ['Campaign abc'] });
  });

  it('T-0402: writing the same batch twice counts it once; a broken row is set aside', async () => {
    const { app, queue } = queuedClickApp();
    await visit(app).expect(302);
    const [row] = await queue.clicks.take(10);
    await queue.clicks.ack();
    await queue.clicks.push(row);
    await queue.clicks.push(row);
    await queue.clicks.push({ ...row, subid: 'brokenrow000', campaign_id: 'not-a-number' });
    await drainClicks({ pool: env.pool, queue, log: quiet });
    expect(await count('clicks')).toBe(1);
    expect(queue.clicks.dead).toHaveLength(1);
    expect((await report({ group_by: [] })).totals.clicks).toBe(1);
  });

  it('T-0402: with Redis unreachable the click is written straight to Postgres', async () => {
    const broken = async () => {
      throw new Error('Redis is away');
    };
    const pipeline = createClickPipeline({
      pool: env.pool, queue: { clicks: { push: broken }, lp: { push: broken }, cache: { get: broken, set: broken } }, log: quiet,
    });
    const app = createClickApp({ pool: env.pool, pagesDir: env.pagesDir, cacheTtlMs: 0 });
    await visit(app).expect(302);
    const { rows } = await env.pool.query('SELECT * FROM clicks');
    await pipeline.record({ ...rows[0], subid: 'direct000000', created_at: new Date().toISOString() });
    expect(await count('clicks')).toBe(2);
    expect(await pipeline.find('direct000000')).toBeNull();
  });

  it('T-0403: a postback for a click that is still queued creates the conversion', async () => {
    const { app, queue } = queuedClickApp();
    const subid = subidOf(await visit(app).expect(302));
    expect(await count('clicks')).toBe(0);
    await postback(app, { subid, status: 'lead', payout: '100' }).expect(200);
    expect(await count('conversions')).toBe(1);
    await drainClicks({ pool: env.pool, queue, log: quiet });
    const totals = (await report({ group_by: ['campaign_id'] })).items[0];
    expect(totals).toMatchObject({ clicks: 1, leads: 1, revenue_hold_inr: 100 });
  });

  it('T-0404: saving a change in the panel takes effect on the next click, without a reload timer', async () => {
    const bus = createMemoryBus();
    const api = createApiApp({ pool: env.pool, cfg: env.cfg, store: new session.MemoryStore(), kv: env.kv, bus });
    const admin = request.agent(api);
    await admin.post('/api/auth/login').send(ADMIN).expect(200);
    const app = createClickApp({ pool: env.pool, pagesDir: env.pagesDir, bus }); // never reloads on its own
    expect((await visit(app).expect(302)).headers.location).toContain('offer.example.com');

    const other = (await admin.post('/api/offers').send({ name: 'New', type: 'redirect', url: 'https://new.example.com/' }).expect(201)).body;
    const [flow] = (await admin.get(`/api/campaigns/${seeded.campaign.id}/flows`).expect(200)).body.items;
    await admin
      .put(`/api/flows/${flow.id}`)
      .send({ name: flow.name, type: 'default', schema: 'targets', targets: [{ offer_id: other.id, weight: 100 }] })
      .expect(200);
    expect((await visit(app).expect(302)).headers.location).toBe('https://new.example.com/');

    await admin.put(`/api/campaigns/${seeded.campaign.id}`).send({ ...seeded.campaign, source_id: null, mapping: [], status: 'paused' }).expect(200);
    await visit(app).expect(404);
  });

  /** Clicks on two offers, a landing-style offer change, leads, a sale, a rejection and a bot. */
  async function someTraffic() {
    const second = await offer({ name: 'Second' });
    await agent
      .post(`/api/campaigns/${seeded.campaign.id}/flows`)
      .send({
        name: 'From one IP', type: 'forced', filters: [{ type: 'ip', mode: 'is', values: ['198.51.100.7'] }],
        schema: 'targets', targets: [{ offer_id: second.id, weight: 100 }],
      })
      .expect(201);
    const a = subidOf(await click('/abc?sub_id_1=ad1', '203.0.113.1').expect(302));
    const b = subidOf(await click('/abc?sub_id_1=ad2', '203.0.113.2').expect(302));
    await click('/abc?sub_id_1=ad1', '203.0.113.1').expect(302); // not unique
    const c = subidOf(await click('/abc', '198.51.100.7').expect(302));
    await env.click().get('/abc').set('Host', TRACK_HOST).set('User-Agent', 'Googlebot/2.1').expect(302);
    await postback(env.clickApp, { subid: a, status: 'lead', payout: '100' }).expect(200);
    await postback(env.clickApp, { subid: a, status: 'sale', payout: '150' }).expect(200);
    await postback(env.clickApp, { subid: b, status: 'lead', payout: '40' }).expect(200);
    await postback(env.clickApp, { subid: b, status: 'rejected' }).expect(200);
    await postback(env.clickApp, { subid: c, status: 'lead', payout: '60' }).expect(200);
    await stats.applyLandingClick(env.pool, { subid: c, offerId: seeded.offer.id, at: new Date().toISOString() });
    return { a, b, c, second };
  }

  it('T-0405: the summary report and the raw report give identical numbers', async () => {
    await someTraffic();
    const group_by = ['day', 'offer_id', 'sub_id_1'];
    const summary = await report({ group_by });
    const raw = await report({ group_by, source: 'raw' });
    expect(summary.source).toBe('summary');
    expect(raw.source).toBe('raw');
    expect(raw.items).toEqual(summary.items);
    expect(raw.totals).toEqual(summary.totals);
    expect(summary.totals).toMatchObject({
      clicks: 4, unique_clicks: 3, bots: 1, lp_clicks: 1, leads: 1, sales: 1, rejected: 1, conversions: 2,
      revenue_confirmed_inr: 150, revenue_hold_inr: 60, revenue_rejected_inr: 40, profit_inr: 150,
    });
    expect(await stats.differences(env.pool, { from: today(), to: today() })).toEqual([]);

    // The rebuild command arrives at the same numbers, and the nightly check sees a wrong summary.
    await env.pool.query('UPDATE stats_hourly SET clicks = clicks + 5');
    const check = await checkSummaries(env.pool, { now: new Date(Date.now() + 86_400_000), log: quiet });
    expect(check.differences).toBeGreaterThan(0);
    await stats.rebuild(env.pool, { from: today(), to: today() });
    expect((await report({ group_by })).items).toEqual(summary.items);
  });

  it('report: filters, raw-only fields, conversion date and refusing unknown fields', async () => {
    await someTraffic();
    const ad1 = await report({ group_by: ['campaign_id'], filters: [{ field: 'sub_id_1', values: ['ad1'] }] });
    expect(ad1.items[0]).toMatchObject({ clicks: 2, sales: 1 });
    const byBrowser = await report({ group_by: ['browser'] });
    expect(byBrowser.source).toBe('raw');
    expect(byBrowser.totals).toMatchObject({ clicks: 4, sales: 1, revenue_confirmed_inr: 150 });
    const byConversionDate = await report({ group_by: ['offer_id'], date_basis: 'conversion' });
    expect(byConversionDate.source).toBe('conversions');
    expect(byConversionDate.totals).toMatchObject({ clicks: 0, sales: 1, leads: 1 });
    await agent.post('/api/reports/query').send({ from: today(), to: today(), group_by: ['1; DROP TABLE clicks'] }).expect(400);
    await agent.post('/api/reports/query').send({ from: today(), to: today(), group_by: ['day', 'hour', 'country', 'os'] }).expect(400);
  });

  it('T-0406: leads at 23:50 and 00:10 IST are counted on two different days', async () => {
    const day = daysAgo(2);
    const next = daysAgo(1);
    for (const [at, ip] of [[`${day}T23:50:00+05:30`, '203.0.113.1'], [`${next}T00:10:00+05:30`, '203.0.113.2']]) {
      const subid = subidOf(await click('/abc', ip).expect(302));
      await env.pool.query('UPDATE clicks SET created_at = $2 WHERE subid = $1', [subid, at]);
      await postback(env.clickApp, { subid, status: 'lead' }).expect(200);
    }
    await stats.rebuild(env.pool, { from: day, to: today() });
    const items = (await report({ group_by: ['day'] })).items;
    expect(items.map((i) => [i.keys[0], i.leads, i.clicks])).toEqual([[day, 1, 1], [next, 1, 1]]);
  });

  it('T-0408: after 2 conversions the capped offer sends the next visitor to its alternative', async () => {
    const alt = await offer({ name: 'Alt', url: 'https://alt.example.com/?s={subid}' });
    await agent
      .put(`/api/offers/${seeded.offer.id}`)
      .send({ name: seeded.offer.name, type: 'redirect', url: seeded.offer.url, cap_daily: 2, alt_offer_id: alt.id })
      .expect(200);
    for (const ip of ['203.0.113.1', '203.0.113.2']) {
      const res = await click('/abc', ip).expect(302);
      expect(res.headers.location).toContain('offer.example.com');
      await postback(env.clickApp, { subid: subidOf(res), status: 'lead' }).expect(200);
    }
    const third = await click('/abc', '203.0.113.3').expect(302);
    expect(third.headers.location).toContain('alt.example.com');
    const listed = (await agent.get('/api/offers').expect(200)).body.items.find((o) => o.id === seeded.offer.id);
    expect(listed).toMatchObject({ cap_daily: 2, cap_today: 2 });

    // After a restart the counters come back from the database.
    env.kv.clear();
    await rebuildCapCounters(env.pool, env.kv);
    expect((await click('/abc', '203.0.113.4').expect(302)).headers.location).toContain('alt.example.com');

    // No alternative left: the capped offer gets nothing.
    await agent.put(`/api/offers/${seeded.offer.id}`).send({ name: 'Offer abc', type: 'redirect', url: seeded.offer.url, cap_daily: 2 }).expect(200);
    await click('/abc', '203.0.113.5').expect(404);
  });

  it('cap chains stop at a loop and after 5 hops', async () => {
    const kv = createMemoryKv();
    const offers = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((id) => [id, { id, cap_daily: 1, alt_offer_id: id + 1 }]));
    const full = async (id) => kv.set(`cap:${id}:${today()}`, '1');
    const resolve = () => resolveCap(offers[1], { getOffer: (id) => offers[id], kv });
    for (const id of [1, 2, 3, 4, 5]) await full(id);
    expect((await resolve()).id).toBe(6);
    await full(6);
    expect(await resolve()).toBeNull();
    offers[2].alt_offer_id = 1;
    expect(await resolve()).toBeNull();
  });

  it('T-0409: a USD payout and revenue show in INR with that day’s rate', async () => {
    await agent.put('/api/currency-rates').send({ date: daysAgo(10), currency: 'USD', rate_to_inr: 80 }).expect(200);
    await agent.put('/api/currency-rates').send({ date: daysAgo(1), currency: 'usd', rate_to_inr: 85 }).expect(200);
    const source = (await agent.post('/api/sources').send({ name: 'Aff', type: 'affiliate', mapping: [] }).expect(201)).body;
    await agent.post('/api/payout-rules').send({ source_id: source.id, model: 'CPL', amount: 2, currency: 'USD', valid_from: '2020-01-01' }).expect(201);
    await agent.put(`/api/campaigns/${seeded.campaign.id}`).send({ ...seeded.campaign, source_id: source.id, mapping: [] }).expect(200);
    const subid = subidOf(await click().expect(302));
    await postback(env.clickApp, { subid, status: 'lead', payout: '10', currency: 'usd' }).expect(200);

    const conv = (await agent.get('/api/conversions').expect(200)).body.items[0];
    expect(conv).toMatchObject({ payout: 2, payout_inr: 170, revenue_inr: 850, fx_rate: 85 });
    expect((await report({ group_by: ['source_id'] })).items[0]).toMatchObject({ payout_inr: 170, revenue_hold_inr: 850 });

    // Correcting the rate converts that day again, in the conversion and the summaries.
    await agent.put('/api/currency-rates').send({ date: daysAgo(1), currency: 'USD', rate_to_inr: 90 }).expect(200);
    expect((await report({ group_by: ['source_id'] })).items[0]).toMatchObject({ payout_inr: 180, revenue_hold_inr: 900 });
    await agent.put('/api/currency-rates').send({ date: today(), currency: 'INR', rate_to_inr: 1 }).expect(400);
  });

  it('a currency with no rate is listed as missing until one is entered', async () => {
    const subid = subidOf(await click().expect(302));
    await postback(env.clickApp, { subid, status: 'sale', payout: '10', currency: 'EUR' }).expect(200);
    const before = (await agent.get('/api/currency-rates').expect(200)).body;
    expect(before.missing).toEqual([{ currency: 'EUR', conversions: 1, since: today() }]);
    expect((await report({})).totals.revenue_confirmed_inr).toBe(0);
    const after = (await agent.put('/api/currency-rates').send({ date: daysAgo(3), currency: 'EUR', rate_to_inr: 100 }).expect(200)).body;
    expect(after).toMatchObject({ conversions_updated: 1, missing: [] });
    expect((await report({})).totals.revenue_confirmed_inr).toBe(1000);
  });

  it('the offer’s default revenue is used when the CRM sends none', async () => {
    await agent
      .put(`/api/offers/${seeded.offer.id}`)
      .send({ name: 'Offer abc', type: 'redirect', url: seeded.offer.url, default_revenue: 250 })
      .expect(200);
    const a = subidOf(await click('/abc', '203.0.113.1').expect(302));
    const b = subidOf(await click('/abc', '203.0.113.2').expect(302));
    await postback(env.clickApp, { subid: a, status: 'sale' }).expect(200);
    await postback(env.clickApp, { subid: b, status: 'sale', payout: '90' }).expect(200);
    const { rows } = await env.pool.query('SELECT subid, revenue::float AS revenue, revenue_currency FROM conversions ORDER BY id');
    expect(rows).toEqual([{ subid: a, revenue: 250, revenue_currency: 'INR' }, { subid: b, revenue: 90, revenue_currency: null }]);
  });

  it('T-0410: three months on, the old partition is dropped and its conversions stay in reports', async () => {
    const subid = subidOf(await click().expect(302));
    await postback(env.clickApp, { subid, status: 'sale', payout: '70' }).expect(200);
    const month = new Date().toISOString().slice(0, 7).replace('-', '_');
    const later = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 3, 5));
    try {
      const changes = await stats.maintainPartitions(env.pool, { now: later });
      expect(changes).toContainEqual({ action: 'dropped', partition: `clicks_${month}` });
      expect(await count('clicks')).toBe(0);
      const summary = await report({ group_by: ['campaign_id'] });
      expect(summary.items[0]).toMatchObject({ clicks: 1, sales: 1, revenue_confirmed_inr: 70 });
      const raw = await report({ group_by: ['browser'] });
      expect(raw.limited_from > today()).toBe(true);
    } finally {
      await stats.maintainPartitions(env.pool); // put this month's partition back for the other tests
    }
  });

  it('T-0411: a CSV export is read in batches and written row by row', async () => {
    await env.pool.query(
      `INSERT INTO clicks (subid, created_at, campaign_id, sub_id_2, is_bot)
       SELECT 'x' || lpad(i::text, 11, '0'), now(), $1, '=cmd' || i, false FROM generate_series(1, 4500) i`,
      [seeded.campaign.id],
    );
    const batches = [];
    await reportBuilder.stream(env.pool, SYSTEM, { from: today(), to: today(), group_by: ['subid'] }, async (items) => batches.push(items.length), { batch: 1000 });
    expect(batches).toEqual([1000, 1000, 1000, 1000, 500]);

    const res = await agent.post('/api/reports/export').send({ from: today(), to: today(), group_by: ['sub_id_2'] }).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.text.trim().split('\n');
    expect(lines).toHaveLength(4501);
    expect(lines[0].startsWith('sub_id_2,clicks,')).toBe(true);
    expect(lines[1].startsWith("'=cmd")).toBe(true); // not run as a spreadsheet formula
  });

  it('saved reports are stored, changed and removed', async () => {
    const definition = { from: daysAgo(6), to: today(), group_by: ['day'] };
    const saved = (await agent.post('/api/reports/saved').send({ name: 'Daily', definition }).expect(201)).body;
    await agent.put(`/api/reports/saved/${saved.id}`).send({ name: 'Daily 2', definition }).expect(200);
    expect((await agent.get('/api/reports/saved').expect(200)).body.items.map((r) => r.name)).toEqual(['Daily 2']);
    await agent.delete(`/api/reports/saved/${saved.id}`).expect(204);
    await agent.delete(`/api/reports/saved/${saved.id}`).expect(404);
  });

  it('dashboard shows today, the top campaigns and health', async () => {
    await someTraffic();
    const body = (await agent.get('/api/dashboard').expect(200)).body;
    expect(body.today).toMatchObject({ clicks: 4, conversions: 2, profit_inr: 150 });
    expect(body.yesterday.clicks).toBe(0);
    expect(body.top_campaigns[0]).toMatchObject({ name: 'Campaign abc', clicks: 4 });
    expect(body.health.worker_alive).toBe(false);
    await env.kv.set('worker:heartbeat', new Date().toISOString(), 60);
    expect((await agent.get('/api/health').expect(200)).body.worker_alive).toBe(true);
  });

  it('domains: add, index campaign, catch-404, SSL permission and DNS check', async () => {
    const domain = (await agent.post('/api/domains').send({ host: 'New.Example.com' }).expect(201)).body;
    expect(domain).toMatchObject({ host: 'new.example.com', dns_status: 'waiting', ssl_status: 'pending' });
    await agent.post('/api/domains').send({ host: 'https://bad' }).expect(400);
    await request(env.apiApp).get('/internal/domain-allowed?domain=new.example.com').expect(200);
    await request(env.apiApp).get('/internal/domain-allowed?domain=other.example.com').expect(404);

    const on = (path) => request(env.clickApp).get(path).set('Host', 'new.example.com').set('User-Agent', UA);
    await on('/').expect(404);
    await agent.put(`/api/domains/${domain.id}`).send({ host: 'new.example.com', index_campaign_id: seeded.campaign.id }).expect(200);
    await on('/').expect(302);
    await on('/nothing-here').expect(404);
    await agent.put(`/api/domains/${domain.id}`).send({ host: 'new.example.com', index_campaign_id: seeded.campaign.id, catch_404: true }).expect(200);
    await on('/nothing-here').expect(302);
    await on('/deeper/path').expect(302);
    await on('/favicon.ico').expect(404);

    const api = createApiApp({
      pool: env.pool, cfg: { ...env.cfg, SERVER_IP: '192.0.2.10' }, store: new session.MemoryStore(),
      inspect: async (host, { serverIp }) => ({ dnsStatus: serverIp === '192.0.2.10' ? 'ok' : 'waiting', sslStatus: 'active' }),
    });
    const admin = request.agent(api);
    await admin.post('/api/auth/login').send(ADMIN).expect(200);
    const checked = (await admin.post(`/api/domains/${domain.id}/check`).expect(200)).body;
    expect(checked).toMatchObject({ dns_status: 'ok', ssl_status: 'active' });

    await agent.delete(`/api/domains/${seeded.domainId}`).expect(409);
    await agent.delete(`/api/domains/${domain.id}`).expect(204);
  });
});
