// Release v0.5, "Team": roles and scoping, affiliate portal, users, audit log, alerts, page monitoring.
import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { isPrivateAddress, publicFetch, sendOnce } from '@tracker/core';
import { SYSTEM, createAlerter, monitors, reportBuilder } from '@tracker/db';
import { createApiApp } from '../../apps/api/src/app.js';
import { createWorkerWatch } from '../../apps/api/src/workerWatch.js';
import { runHealthAlerts, runMonitors } from '../../apps/worker/src/monitoring.js';
import { processOutJob } from '../../apps/worker/src/process.js';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const PASSWORD = 'a-much-better-password';
const APP_KEY = 'k'.repeat(40);
const quiet = { log() {}, warn() {}, error() {} };

// Timestamps and the random test emails can contain "900" or "555" by chance: not what a leak scan is after.
const scannable = (text) =>
  text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/[a-z]+-[a-z0-9]+@example\.com/g, 'EMAIL');

describe('v0.5 team', () => {
  let env;
  let admin;
  let rahul; // affiliate source
  let other; // another affiliate source
  let mine; // seeded campaign of Rahul
  let theirs; // seeded campaign of the other affiliate

  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());

  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

  const source = async (name, extra = {}) =>
    (await admin.post('/api/sources').send({ name, mapping: [{ param: 'click_id', field: 'external_id' }, { param: 'sub1', field: 'sub_id_1' }], ...extra }).expect(201)).body;

  async function visitAndConvert(alias, clickId, { status = 'sale', payout = 900 } = {}) {
    const res = await env.click().get(`/${alias}?click_id=${clickId}&sub1=s1`).set('Host', TRACK_HOST).set('User-Agent', UA).expect(302);
    const subid = new URL(res.headers.location).searchParams.get('s');
    await env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status, payout }).expect(200);
    return subid;
  }

  /** Creates a login through the API and signs it in; by default with the forced password change done. */
  async function login(role, extra = {}, { change = true } = {}) {
    const email = `${role}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const created = (await admin.post('/api/users').send({ email, role, ...extra }).expect(201)).body;
    const agent = request.agent(env.apiApp);
    await agent.post('/api/auth/login').send({ email, password: created.temporary_password }).expect(200);
    if (change) await agent.post('/api/me/password').send({ current_password: created.temporary_password, new_password: PASSWORD }).expect(200);
    return { agent, user: created.user, email, temporary: created.temporary_password };
  }

  beforeEach(async () => {
    await env.reset();
    admin = await env.loggedInAgent();
    rahul = await source('Rahul', { postback_url: 'https://rahul.example.com/pb?c={external_id}&s={status}&p={payout}&r={revenue}', postback_statuses: ['lead', 'sale'] });
    other = await source('Secret Other Affiliate', { postback_url: 'https://other.example.com/pb?token=other-secret', postback_statuses: ['sale'] });
    mine = await seedCampaign(env, admin, { alias: 'go-rahul', sourceId: rahul.id, mapping: [] });
    theirs = await seedCampaign(env, admin, { alias: 'go-other', sourceId: other.id });
    await admin.post('/api/payout-rules').send({ source_id: rahul.id, model: 'CPA', amount: 200, currency: 'INR' }).expect(201);
    await admin.post('/api/payout-rules').send({ source_id: other.id, model: 'CPA', amount: 555, currency: 'INR' }).expect(201);
    await visitAndConvert('go-rahul', 'RAHUL-1');
    await visitAndConvert('go-other', 'OTHER-1');
  });

  // ── Roles and scope ──────────────────────────────────────────

  it('T-0501: an affiliate calling any admin endpoint gets 403', async () => {
    const { agent } = await login('affiliate', { source_id: rahul.id });
    for (const path of [
      '/api/campaigns', `/api/campaigns/${mine.campaign.id}`, '/api/offers', '/api/landings', '/api/sources', '/api/payout-rules',
      '/api/clicks', '/api/conversions', '/api/postbacks/in', '/api/postbacks/out', '/api/reports/daily', '/api/reports/saved',
      '/api/settings', '/api/domains', '/api/bots/ips', '/api/users', '/api/audit', '/api/alerts/settings', '/api/monitors',
      '/api/dashboard', '/api/health', '/api/currency-rates', '/api/meta/countries', '/api/conversion-types',
    ]) {
      await agent.get(path).expect(403);
    }
    await agent.post('/api/reports/query').send({ from: today(), to: today() }).expect(403);
    await agent.post('/api/campaigns').send({}).expect(403);
    // And staff have no portal.
    await admin.get('/api/portal/overview').expect(403);
  });

  it('T-0502: asking for another source changes nothing', async () => {
    const { agent } = await login('affiliate', { source_id: rahul.id });
    const res = await agent.get(`/api/portal/conversions?source_id=${other.id}`).expect(200);
    expect(res.body.items.map((c) => c.click_id)).toEqual(['RAHUL-1']);
    expect((await agent.get('/api/portal/conversions?click_id=OTHER-1').expect(200)).body.items).toHaveLength(0);
    const report = await agent.post('/api/portal/reports/query').send({ from: today(), to: today(), group_by: ['campaign_id'], source_id: other.id }).expect(200);
    expect(report.body.items.map((i) => i.names[0])).toEqual(['go-rahul']);
    await agent.post('/api/portal/reports/query').send({ from: today(), to: today(), group_by: ['source_id'] }).expect(400);
    await agent.post('/api/portal/reports/query').send({ from: today(), to: today(), filters: [{ field: 'campaign_id', values: [theirs.campaign.id] }] })
      .expect(200)
      .expect((r) => expect(r.body.totals.clicks).toBe(0));
  });

  it('T-0503: no portal response holds revenue, profit or another affiliate’s data', async () => {
    const { agent } = await login('affiliate', { source_id: rahul.id });
    await agent.post('/api/portal/postback/test').send({ status: 'sale' }).expect(200);
    const range = { from: today(), to: today() };
    const responses = [
      await agent.get('/api/me'),
      await agent.get('/api/portal/overview'),
      await agent.post('/api/portal/reports/query').send(range),
      await agent.post('/api/portal/reports/query').send({ ...range, group_by: ['day', 'campaign_id', 'offer_id'] }),
      await agent.post('/api/portal/reports/query').send({ ...range, group_by: ['country', 'device_type', 'sub_id_2'] }),
      await agent.post('/api/portal/reports/export').send({ ...range, group_by: ['offer_id'] }),
      await agent.get('/api/portal/conversions'),
      await agent.get('/api/portal/links'),
      await agent.get('/api/portal/rates'),
      await agent.get('/api/portal/postback'),
      await agent.get('/api/portal/postback/log'),
    ];
    for (const res of responses) {
      expect(res.status).toBe(200);
      // The sale brought 900 of revenue; none of it, nor anything of the other affiliate, may appear.
      // The one exception is the {revenue} in their saved URL template, which stays empty when sent.
      const text = scannable(res.text).replaceAll('r={revenue}', '');
      expect(text).not.toMatch(/revenue|profit|"epc"|"roi"|"cost|900|Secret Other|other\.example|other-secret|OTHER-1|go-other|555/i);
    }
  });

  it('shows an affiliate their numbers, links and a postback without revenue', async () => {
    const { agent } = await login('affiliate', { source_id: rahul.id });
    const overview = (await agent.get('/api/portal/overview').expect(200)).body;
    expect(overview.today).toMatchObject({ clicks: 1, unique_clicks: 1, sales: 1, leads: 0, cr: 1, payout: { INR: 200 }, payout_per_click: { INR: 200 } });
    expect(overview.yesterday.clicks).toBe(0);
    expect(overview.month.payout).toEqual({ INR: 200 });
    expect((await agent.get('/api/portal/links')).body.items).toEqual([
      { link: 'go-rahul', template: 'https://track.test/go-rahul?click_id={YOUR_CLICK_MACRO}&sub1=' },
    ]);
    const job = env.queue.jobs.find((j) => j.data.targetType === 'source' && j.data.url.includes('RAHUL-1'));
    expect(job.data.url).toBe('https://rahul.example.com/pb?c=RAHUL-1&s=sale&p=200&r=');
  });

  it('shows an affiliate only their own rates that count now or start later', async () => {
    const rule = (extra) => admin.post('/api/payout-rules').send({ source_id: rahul.id, model: 'CPA', currency: 'INR', ...extra }).expect(201);
    await rule({ amount: 111, country: 'IN', valid_from: '2020-01-01' }); // replaced by the next one
    await rule({ amount: 222, country: 'IN', valid_from: '2021-01-01' });
    await rule({ amount: 333, country: 'IN', valid_from: '2099-01-01' });
    await rule({ amount: 444, offer_id: mine.offer.id, model: 'CPL', active: false });
    const { agent } = await login('affiliate', { source_id: rahul.id });
    const items = (await agent.get(`/api/portal/rates?source_id=${other.id}`).expect(200)).body.items;
    expect(items.map((r) => [r.country, r.amount, r.upcoming])).toEqual([[null, 200, false], ['IN', 222, false], ['IN', 333, true]]);
    expect(Object.keys(items[0]).sort()).toEqual(['amount', 'country', 'currency', 'model', 'offer_name', 'upcoming', 'valid_from']);
    await admin.get('/api/portal/rates').expect(403);
  });

  it('T-0507: an affiliate changes their postback; the next conversion uses it and the change is logged', async () => {
    const { agent, email } = await login('affiliate', { source_id: rahul.id });
    await agent.put('/api/portal/postback').send({ postback_url: 'https://new.example.com/cb?c={external_id}&r={revenue}', postback_statuses: ['sale'] }).expect(400);
    await agent.put('/api/portal/postback').send({ postback_url: 'https://new.example.com/cb?c={external_id}', postback_statuses: ['sale'] }).expect(200);

    const test = (await agent.post('/api/portal/postback/test').send({ status: 'sale' }).expect(200)).body;
    expect(test).toMatchObject({ url: 'https://new.example.com/cb?c=TEST123', ok: true, httpStatus: 200, response: 'ok' });
    const log = (await agent.get('/api/portal/postback/log').expect(200)).body.items;
    expect(log[0]).toMatchObject({ target_type: 'test', http_status: 200 });

    await visitAndConvert('go-rahul', 'RAHUL-2');
    expect(env.queue.jobs.at(-1).data.url).toBe('https://new.example.com/cb?c=RAHUL-2');

    const audit = (await admin.get('/api/audit?entity=source').expect(200)).body.items;
    expect(audit[0]).toMatchObject({ user_email: email, action: 'update' });
    expect(audit[0].diff.postback_url[1]).toBe('https://new.example.com/cb?c={external_id}');
  });

  it('T-0504: a buyer without the revenue switch exports a report with no revenue or profit', async () => {
    const { agent, user } = await login('buyer');
    await admin.put(`/api/campaigns/${mine.campaign.id}`).send({ name: 'Mine', domain_id: mine.domainId, alias: 'go-rahul', source_id: rahul.id, owner_user_id: user.id }).expect(200);
    const range = { from: today(), to: today() };
    const csv = await agent.post('/api/reports/export').send({ ...range, group_by: ['campaign_id'] }).expect(200);
    const header = csv.text.split('\n')[0];
    expect(header).toBe('campaign_id,clicks,unique_clicks,bots,lp_clicks,leads,sales,rejected,trash,conversions,payout_inr,cost_inr,cr,cpa,cpl');
    expect(scannable(csv.text)).not.toMatch(/900|go-other|Campaign go-other/);

    // Every screen the buyer has, scanned the same way.
    const subid = (await env.pool.query(`SELECT subid FROM conversions WHERE external_id = 'RAHUL-1'`)).rows[0].subid;
    const conversionId = (await agent.get('/api/conversions').expect(200)).body.items[0].id;
    for (const res of [
      await agent.get('/api/me'),
      await agent.get('/api/dashboard'),
      await agent.post('/api/reports/query').send({ ...range, group_by: ['day'] }),
      await agent.get('/api/reports/daily'),
      await agent.get('/api/conversions'),
      await agent.get(`/api/conversions/${conversionId}`),
      await agent.get('/api/postbacks/in'),
      await agent.get('/api/postbacks/out'),
      await agent.get('/api/campaigns'),
      await agent.get('/api/clicks'),
    ]) {
      expect(res.status).toBe(200);
      const text = scannable(res.text).replace('"can_see_revenue":false', '');
      expect(text).not.toMatch(/revenue|profit|"epc"|"roi"|900|go-other|OTHER-1/i);
    }
    // Offers are shared by all buyers (names, not addresses or revenue).
    const offers = await agent.get('/api/offers').expect(200);
    expect(offers.text).not.toMatch(/revenue|offer\.example\.com/i);
    expect((await agent.get('/api/postbacks/in')).body.items[0].query.subid).toBe(subid);
    expect((await agent.get('/api/dashboard')).body.health).toBeNull();

    // With the switch on, revenue appears (the next request already: the user is read each time).
    await admin.put(`/api/users/${user.id}`).send({ email: user.email, role: 'buyer', can_see_revenue: true }).expect(200);
    const report = (await agent.post('/api/reports/query').send(range).expect(200)).body;
    expect(report.totals).toMatchObject({ revenue_confirmed_inr: 900, profit_inr: 700, payout_inr: 200 });
  });

  it('T-0505: a buyer cannot open or edit another buyer’s campaign, and only their own things', async () => {
    const a = await login('buyer');
    const b = await login('buyer');
    const campaign = (await a.agent.post('/api/campaigns').send({ name: 'A only', domain_id: mine.domainId, alias: 'a-only', offer_id: mine.offer.id }).expect(201)).body;
    expect(campaign.owner_user_id).toBe(a.user.id);
    const flow = (await a.agent.get(`/api/campaigns/${campaign.id}/flows`).expect(200)).body.items[0];
    expect(flow.targets[0].offer.url).toBeNull();

    await b.agent.get(`/api/campaigns/${campaign.id}`).expect(404);
    await b.agent.put(`/api/campaigns/${campaign.id}`).send({ name: 'x', domain_id: mine.domainId, alias: 'a-only' }).expect(404);
    await b.agent.get(`/api/campaigns/${campaign.id}/flows`).expect(404);
    await b.agent.delete(`/api/flows/${flow.id}`).expect(404);
    await b.agent.get(`/api/campaigns/${campaign.id}/postbacks`).expect(404);
    await b.agent.post(`/api/campaigns/${campaign.id}/simulate`).send({}).expect(404);
    expect((await b.agent.get('/api/campaigns').expect(200)).body.items).toHaveLength(0);
    expect((await a.agent.get('/api/campaigns').expect(200)).body.items.map((c) => c.alias)).toEqual(['a-only']);
    expect((await b.agent.post('/api/reports/query').send({ from: today(), to: today() }).expect(200)).body.totals.clicks).toBe(0);
    // A buyer cannot give a campaign away, or send traffic into someone else's.
    await a.agent.put(`/api/campaigns/${campaign.id}`).send({ name: 'A only', domain_id: mine.domainId, alias: 'a-only', owner_user_id: b.user.id }).expect(200);
    await b.agent.get(`/api/campaigns/${campaign.id}`).expect(404);
    await b.agent
      .post(`/api/campaigns/${(await b.agent.post('/api/campaigns').send({ name: 'B', domain_id: mine.domainId, alias: 'b-only' }).expect(201)).body.id}/flows`)
      .send({ name: 'steal', type: 'default', schema: 'action', action: { type: 'campaign', campaign_id: campaign.id } })
      .expect(400);

    // Offers: use all, change only their own; admin-only areas are closed.
    await a.agent.put(`/api/offers/${mine.offer.id}`).send({ name: 'taken', type: 'redirect', url: 'https://evil.example.com/' }).expect(403);
    await a.agent.delete(`/api/offers/${mine.offer.id}`).expect(403);
    await a.agent.get(`/api/offers/${mine.offer.id}/preview`).expect(403);
    const own = (await a.agent.post('/api/offers').send({ name: 'Mine', type: 'redirect', url: 'https://a.example.com/' }).expect(201)).body;
    await b.agent.put(`/api/offers/${own.id}`).send({ name: 'taken', type: 'redirect', url: 'https://b.example.com/' }).expect(403);
    await a.agent.put(`/api/offers/${own.id}`).send({ name: 'Mine 2', type: 'redirect', url: 'https://a.example.com/' }).expect(200);
    expect((await a.agent.get('/api/sources').expect(200)).body.items.every((s) => s.postback_url === null)).toBe(true);
    for (const path of ['/api/users', '/api/settings', '/api/bots/ips', '/api/audit', '/api/alerts/settings', '/api/health']) {
      await a.agent.get(path).expect(403);
    }
    await a.agent.post('/api/sources').send({ name: 'x' }).expect(403);
    await a.agent.post('/api/payout-rules').send({}).expect(403);
    await a.agent.post('/api/domains').send({ host: 'x.example.com' }).expect(403);
    await a.agent.post('/api/conversions/import').set('Content-Type', 'text/csv').send('subid,status').expect(403);
    // Without the switch a campaign postback may not carry revenue.
    await a.agent.post(`/api/campaigns/${campaign.id}/postbacks`).send({ url: 'https://t.example.com/?r={revenue}', statuses: ['sale'] }).expect(400);
  });

  it('every list query refuses to run without a scope', async () => {
    await expect(reportBuilder.query(env.pool, undefined, { from: today(), to: today() })).rejects.toThrow('a scope is required');
    await expect(monitors.list(env.pool, {})).rejects.toThrow('a scope is required');
  });

  // ── Users and passwords ──────────────────────────────────────

  it('T-0506: a temporary password opens nothing until a new one is set', async () => {
    const { agent, temporary } = await login('buyer', {}, { change: false });
    expect((await agent.get('/api/me').expect(200)).body.user.must_change_password).toBe(true);
    await agent.get('/api/campaigns').expect(403);
    await agent.post('/api/me/password').send({ current_password: 'wrong-password', new_password: PASSWORD }).expect(403);
    await agent.post('/api/me/password').send({ current_password: temporary, new_password: 'short' }).expect(400);
    await agent.post('/api/me/password').send({ current_password: temporary, new_password: temporary }).expect(400);
    await agent.post('/api/me/password').send({ current_password: temporary, new_password: PASSWORD }).expect(200);
    await agent.get('/api/campaigns').expect(200);
  });

  it('deactivating a user or resetting a password logs them out at once', async () => {
    const { agent, user, email } = await login('buyer');
    await agent.get('/api/campaigns').expect(200);
    await admin.put(`/api/users/${user.id}`).send({ email, role: 'buyer', active: false }).expect(200);
    await agent.get('/api/campaigns').expect(401);
    await request(env.apiApp).post('/api/auth/login').send({ email, password: PASSWORD }).expect(401);

    await admin.put(`/api/users/${user.id}`).send({ email, role: 'buyer', active: true }).expect(200);
    const again = request.agent(env.apiApp);
    await again.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
    const reset = (await admin.post(`/api/users/${user.id}/reset-password`).expect(200)).body;
    await again.get('/api/me').expect(401);
    expect(reset.temporary_password).toHaveLength(14);
    const me = (await admin.get('/api/me')).body.user;
    await admin.put(`/api/users/${me.id}`).send({ email: me.email, role: 'admin', active: false }).expect(400);
    expect(JSON.stringify((await admin.get('/api/users').expect(200)).body)).not.toMatch(/password_hash|\$2b\$/);
    await admin.post('/api/users').send({ email: 'x@example.com', role: 'affiliate' }).expect(400);
  });

  it('T-0508: changing a payout rule shows the old and new amount in the audit log, without secrets', async () => {
    const rule = (await admin.get(`/api/payout-rules?source_id=${rahul.id}`)).body.items[0];
    await admin.put(`/api/payout-rules/${rule.id}`).send({ source_id: rahul.id, model: 'CPA', amount: 250, currency: 'INR' }).expect(200);
    const entry = (await admin.get('/api/audit?entity=payout_rule').expect(200)).body.items[0];
    expect(entry).toMatchObject({ action: 'update', entity_id: String(rule.id), user_email: 'admin@example.com' });
    expect(entry.diff.amount).toEqual([200, 250]);

    await login('buyer');
    await admin.put('/api/settings').send({ regenerate_postback_key: true }).expect(200);
    await admin.delete(`/api/flows/${(await admin.get(`/api/campaigns/${mine.campaign.id}/flows`)).body.items[0].id}`).expect(204);
    const all = (await admin.get('/api/audit').expect(200)).body.items;
    expect(JSON.stringify(all)).not.toMatch(/\$2b\$/);
    expect(all.find((e) => e.entity === 'settings').diff.postback_key).toEqual(['***', '***']);
    expect(all.find((e) => e.entity === 'user' && e.action === 'create').diff.password_hash).toEqual([null, '***']);
    expect(all.find((e) => e.entity === 'flow' && e.action === 'delete').diff.name).toEqual(['Default', null]);
  });

  // ── Alerts ───────────────────────────────────────────────────

  function alerting() {
    const messages = [];
    const telegram = async ({ chatId, text, token }) => {
      messages.push({ chatId, text, token });
      return { ok: true, error: null };
    };
    return { messages, telegram, alert: createAlerter({ pool: env.pool, appKey: APP_KEY, send: telegram, log: quiet }) };
  }

  async function saveTelegram(telegram) {
    const app = createApiApp({ pool: env.pool, cfg: { ...env.cfg, APP_KEY }, store: new session.MemoryStore(), telegram });
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'admin@example.com', password: 'correct-horse-battery' }).expect(200);
    await agent.put('/api/alerts/settings').send({ telegram_bot_token: '12345:abcdefghijklmnopqrstuvwxyz', chat_ids: ['-100200300'] }).expect(200);
    return agent;
  }

  it('stores the bot token encrypted, never returns it, and sends a test of every alert type', async () => {
    const { messages, telegram } = alerting();
    const agent = await saveTelegram(telegram);
    const view = (await agent.get('/api/alerts/settings').expect(200)).body;
    expect(view).toMatchObject({ has_token: true, chat_ids: ['-100200300'] });
    expect(JSON.stringify(view)).not.toMatch(/abcdefghij/);
    const stored = (await env.pool.query('SELECT telegram_bot_token AS t FROM alert_settings')).rows[0].t;
    expect(stored).not.toMatch(/abcdefghij/);
    expect(JSON.stringify((await agent.get('/api/audit?entity=alert_settings')).body)).not.toMatch(/abcdefghij|v1\./);
    for (const type of view.types) await agent.post('/api/alerts/test').send({ type }).expect(200);
    expect(messages).toHaveLength(view.types.length);
    expect(messages[0].token).toBe('12345:abcdefghijklmnopqrstuvwxyz');
  });

  it('T-0509: a silent worker raises "worker down" once in 15 minutes', async () => {
    const { messages, telegram, alert } = alerting();
    await saveTelegram(telegram);
    const watch = createWorkerWatch({ kv: env.kv, alert, startedAt: Date.now() });
    await env.kv.set('worker:heartbeat', new Date().toISOString(), 3600);
    expect(await watch()).toBeNull();
    const later = Date.now() + 3 * 60_000;
    expect(await watch(later)).toBe('sent');
    expect(await watch(later + 30_000)).toBe('repeat');
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toMatch('worker is down');
  });

  it('raises postback, incoming-error, backlog and disk alerts, and respects the switches', async () => {
    const { messages, telegram, alert } = alerting();
    const agent = await saveTelegram(telegram);
    const failing = async () => ({ ok: false, httpStatus: 500, response: '', error: 'HTTP 500' });
    const data = { conversionId: null, status: 'sale', targetType: 'source', targetId: rahul.id, url: 'https://rahul.example.com/pb?token=hidden', method: 'GET' };
    await expect(processOutJob({ pool: env.pool, data, attemptsMade: 0, maxAttempts: 2, send: failing, alert })).rejects.toThrow();
    expect(messages).toHaveLength(0);
    await expect(processOutJob({ pool: env.pool, data, attemptsMade: 1, maxAttempts: 2, send: failing, alert })).rejects.toThrow();
    expect(messages[0].text).toMatch('Postback failed');
    expect(messages[0].text).not.toMatch('hidden');

    await env.pool.query(`INSERT INTO postback_in_log (method, query, body, outcome, error) SELECT 'GET', '{}', '{}', 'error', 'x' FROM generate_series(1, 21)`);
    const clickQueue = { clicks: { length: async () => 50_001 } };
    const statfs = async () => ({ bavail: 10, blocks: 100 });
    await runHealthAlerts({ pool: env.pool, alert, clickQueue, diskPath: '.', statfs });
    await runHealthAlerts({ pool: env.pool, alert, clickQueue, diskPath: '.', statfs });
    expect(messages.map((m) => m.text.slice(0, 3))).toHaveLength(4);

    await agent.put('/api/alerts/settings').send({ chat_ids: ['-100200300'], enabled: { domain: false } }).expect(200);
    expect(await alert('domain', 1, 'x')).toBe('off');
    expect((await agent.get('/api/alerts/settings')).body.has_token).toBe(true);
  });

  // ── Page monitoring ──────────────────────────────────────────

  it('T-0510 / T-0511: two failures turn the flow off and alert; recovery alerts but leaves it off', async () => {
    let status = 200;
    const server = http.createServer((req, res) => res.writeHead(status).end('Welcome'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/`;
    try {
      const { messages, telegram, alert } = alerting();
      await saveTelegram(telegram);
      const flow = (await admin.get(`/api/campaigns/${mine.campaign.id}/flows`)).body.items[0];
      const monitor = (await admin.post('/api/monitors').send({ flow_id: flow.id, url, check_type: 'status_200', action: 'flow_off' }).expect(201)).body;
      const published = [];
      let clock = Date.now();
      const run = () => runMonitors({ pool: env.pool, alert, publish: (m) => published.push(m), now: new Date((clock += 6 * 60_000)), log: quiet });
      const flowActive = async () => (await env.pool.query('SELECT active FROM flows WHERE id = $1', [flow.id])).rows[0].active;

      await run();
      status = 500;
      await run();
      expect(await flowActive()).toBe(true);
      await run();
      expect(await flowActive()).toBe(false);
      expect(published).toEqual([{ entity: 'flow', id: null }]);
      expect(messages).toHaveLength(1);
      expect(messages[0].text).toMatch('Page down');
      await run();
      expect(messages).toHaveLength(1);

      status = 200;
      await run();
      expect(messages).toHaveLength(2);
      expect(messages[1].text).toMatch('Page recovered');
      expect(await flowActive()).toBe(false);
      const results = (await admin.get(`/api/monitors/${monitor.id}/results`).expect(200)).body.items;
      expect(results.map((r) => r.http_status)).toEqual([200, 500, 500, 500, 200]);
      expect((await admin.get('/api/monitors')).body.items[0]).toMatchObject({ last_status: 'up', flow_active: false });
    } finally {
      server.close();
    }
  });

  it('switches a broken offer to its alternative, for text checks too', async () => {
    const server = http.createServer((req, res) => res.end('Out of stock'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/`;
    try {
      const backup = (await admin.post('/api/offers').send({ name: 'Backup', type: 'redirect', url: 'https://backup.example.com/?s={subid}' }).expect(201)).body;
      const body = { offer_id: mine.offer.id, url, check_type: 'not_contains', check_value: 'Out of stock', action: 'switch_offer' };
      await admin.post('/api/monitors').send(body).expect(400); // no alternative yet
      await admin.put(`/api/offers/${mine.offer.id}`).send({ name: 'Main', type: 'redirect', url: 'https://offer.example.com/?s={subid}', alt_offer_id: backup.id }).expect(200);
      await admin.post('/api/monitors').send(body).expect(201);
      const alert = async () => 'sent';
      await runMonitors({ pool: env.pool, alert, now: new Date(), log: quiet });
      await runMonitors({ pool: env.pool, alert, now: new Date(Date.now() + 6 * 60_000), log: quiet });

      const visit = () => env.click().get('/go-rahul').set('Host', TRACK_HOST).set('User-Agent', UA).expect(302);
      expect((await visit()).headers.location).toMatch('backup.example.com');
      await admin.post(`/api/offers/${mine.offer.id}/restore`).expect(200);
      expect((await visit()).headers.location).toMatch('offer.example.com');
    } finally {
      server.close();
    }
  });

  it('postbacks and page checks cannot reach private addresses', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    for (const url of ['http://127.0.0.1:3002/internal/domain-allowed', 'http://[::1]:80/', 'http://localhost:5432/', 'http://169.254.169.254/latest']) {
      expect(await sendOnce({ url, fetchImpl: publicFetch }), url).toMatchObject({ ok: false, httpStatus: null, error: 'this address is not public' });
    }
    expect(SYSTEM.role).toBe('system');
  });
});
