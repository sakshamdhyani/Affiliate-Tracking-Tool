// Release v1.0, "Facebook": ad accounts, spend import and allocation, cost modes, Conversions API,
// alerts and backups. Facebook itself is replaced by a stand-in that answers like the Graph API.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { hashEmail, hashPhone, sendCapiEvents } from '@tracker/core';
import { SYSTEM, importAll, stats } from '@tracker/db';
import { createApiApp } from '../../apps/api/src/app.js';
import { processCapiJob } from '../../apps/worker/src/capi.js';
import { backupTick, checkRestore, createStorage, runBackup } from '../../apps/worker/src/backup.js';
import { ADMIN, createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const APP_KEY = 'k'.repeat(40);
const TOKEN = 'EAAtesttoken0123456789abcdef';
const quiet = { log() {}, warn() {}, error() {} };
const dayIn = (ago = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - ago * 86_400_000));

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });

describe('v1.0 Facebook', () => {
  let env;
  let admin;
  let app;
  let cfg;
  let fb; // the stand-in
  let alerts;
  const alert = async (type, key, message) => alerts.push({ type, key: String(key), message });

  beforeAll(async () => {
    env = await createTestEnv();
    cfg = { ...env.cfg, APP_KEY };
  });
  afterAll(() => env.close());

  beforeEach(async () => {
    await env.reset();
    await env.createAdmin();
    alerts = [];
    fb = {
      revoked: false,
      rows: [], // insight rows
      events: [],
      requests: [],
      eventStatus: 200,
      async fetch(url, init) {
        const u = new URL(url);
        fb.requests.push({ url: String(url), headers: init.headers });
        if (fb.revoked) return json(400, { error: { message: 'Error validating access token: the session has been invalidated', code: 190 } });
        if (u.pathname.endsWith('/events')) {
          if (fb.eventStatus !== 200) return json(fb.eventStatus, { error: { message: 'Invalid parameter', code: 100 } });
          fb.events.push(JSON.parse(init.body));
          return json(200, { events_received: 1 });
        }
        if (u.pathname.endsWith('/insights')) {
          const { since, until } = JSON.parse(u.searchParams.get('time_range') ?? '{"since":"0000","until":"9999"}');
          const rows = fb.rows.filter((r) => r.date_start >= since && r.date_start <= until);
          // Two pages, to check that paging is followed.
          if (u.searchParams.get('after') === '2') return json(200, { data: rows.slice(1) });
          u.searchParams.set('after', '2');
          return json(200, { data: rows.slice(0, 1), ...(rows.length > 1 && { paging: { next: u.toString() } }) });
        }
        return json(200, { name: 'Main ad account', currency: 'INR', timezone_name: 'Asia/Kolkata' });
      },
    };
    app = createApiApp({ pool: env.pool, cfg, store: new session.MemoryStore(), queue: env.queue, kv: env.kv, fbFetch: (...a) => fb.fetch(...a), alert });
    admin = request.agent(app);
    await admin.post('/api/auth/login').send(ADMIN).expect(200);
  });

  const insight = (adset, spend, { date = dayIn(), name = `Ad set ${adset}` } = {}) => ({
    adset_id: adset, adset_name: name, campaign_id: '900100', campaign_name: 'FB campaign', spend: String(spend),
    impressions: '1000', clicks: '50', date_start: date, date_stop: date,
  });

  const connect = async (extra = {}) =>
    (await admin.post('/api/fb/accounts').send({ ad_account_id: 'act_1234567890', token: TOKEN, ...extra }).expect(201)).body;

  async function fbCampaign(account, { alias = 'fb' } = {}) {
    const source = (
      await admin.post('/api/sources').send({
        name: `Facebook ${alias}`, type: 'facebook',
        mapping: [{ param: 'adset_id', field: 'adset_id' }, { param: 'placement', field: 'sub_id_10' }],
      }).expect(201)
    ).body;
    const seeded = await seedCampaign(env, admin, { alias, sourceId: source.id });
    await admin.put(`/api/campaigns/${seeded.campaign.id}`).send(campaignBody(seeded, { source_id: source.id, cost_mode: 'facebook', fb_account_id: account.id })).expect(200);
    return { ...seeded, source };
  }

  const campaignBody = ({ campaign, domainId }, extra = {}) => ({
    name: campaign.name, domain_id: domainId, alias: campaign.alias, source_id: campaign.source_id, ...extra,
  });

  async function visit(alias, query = {}) {
    const res = await env.click().get(`/${alias}`).query(query).set('Host', TRACK_HOST).set('User-Agent', UA).expect(302);
    return new URL(res.headers.location).searchParams.get('s');
  }

  const postback = (query) => env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query(query).expect(200);

  const totals = async (campaignId) =>
    (await admin.post('/api/reports/query').send({ from: dayIn(8), to: dayIn(), filters: [{ field: 'campaign_id', values: [String(campaignId)] }] }).expect(200)).body.totals;

  const capiJobs = () => env.queue.jobs.filter((j) => j.data.targetType === 'capi');
  const sendCapi = (data, extra = {}) =>
    processCapiJob({ pool: env.pool, data, appKey: APP_KEY, send: (a) => sendCapiEvents({ ...a, fetchImpl: fb.fetch }), ...extra });

  async function capiCampaign() {
    const seeded = await seedCampaign(env, admin, { alias: 'capi' });
    await admin.put(`/api/campaigns/${seeded.campaign.id}/capi`).send({ pixel_id: '555666777888', token: TOKEN }).expect(200);
    return seeded;
  }

  // ── Accounts and import ──────────────────────────────────────

  it('T-1001: connecting an account shows its details and imports the last 7 days; a bad token shows Facebook\'s error', async () => {
    fb.revoked = true;
    const bad = await admin.post('/api/fb/accounts').send({ ad_account_id: '1234567890', token: TOKEN }).expect(400);
    expect(bad.body.error).toMatch(/Error validating access token/);
    expect((await admin.get('/api/fb/accounts').expect(200)).body.items).toHaveLength(0);

    fb.revoked = false;
    fb.rows = [insight('111', 100, { date: dayIn(6) }), insight('111', 200), insight('222', 50, { date: dayIn(9) })];
    const account = await connect();
    expect(account).toMatchObject({ name: 'Main ad account', currency: 'INR', timezone: 'Asia/Kolkata', ad_account_id: '1234567890' });
    expect(account.import).toMatchObject({ ok: true, rows: 2 }); // 9 days ago is outside the first import
    expect((await admin.get(`/api/fb/costs?account=${account.id}`).expect(200)).body.items).toHaveLength(2);

    // The token is stored encrypted, sent only in a header, and never comes back.
    const stored = (await env.pool.query('SELECT token_encrypted FROM fb_accounts')).rows[0].token_encrypted;
    expect(stored.includes(TOKEN)).toBe(false);
    expect(fb.requests.some((r) => r.url.includes(TOKEN))).toBe(false);
    expect(fb.requests.at(-1).headers.Authorization).toBe(`Bearer ${TOKEN}`);
    const list = (await admin.get('/api/fb/accounts').expect(200)).text;
    const audit = (await admin.get('/api/audit').expect(200)).text;
    expect(list.includes(TOKEN) || list.includes(stored)).toBe(false);
    expect(audit.includes(TOKEN) || audit.includes(stored)).toBe(false);
  });

  it('T-1003: an ad set whose clicks carry no adset_id shows its ₹500 as unattributed, with the ad set name', async () => {
    const account = await connect();
    const { campaign } = await fbCampaign(account);
    await visit('fb', { adset_id: '111' });
    await visit('fb'); // the other ad has no adset_id in its URL
    fb.rows = [insight('111', 100), insight('222', 500, { name: 'Broken ad set' })];
    await admin.post(`/api/fb/accounts/${account.id}/import`).send({}).expect(200);

    const lost = (await admin.get('/api/fb/unattributed').expect(200)).body.items;
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ adset_id: '222', adset_name: 'Broken ad set', spend_inr: 500 });
    // Campaign cost = imported spend − unattributed.
    expect((await totals(campaign.id)).cost_inr).toBe(100);
  });

  it('T-1004: importing twice changes nothing; changed spend moves by the difference', async () => {
    const account = await connect();
    const { campaign } = await fbCampaign(account);
    for (let i = 0; i < 3; i++) await visit('fb', { adset_id: '111', placement: i ? 'feed' : 'story' });
    fb.rows = [insight('111', 100)];
    const importNow = () => admin.post(`/api/fb/accounts/${account.id}/import`).send({}).expect(200);

    await importNow();
    const first = (await env.pool.query('SELECT cost_inr::float AS c FROM clicks ORDER BY created_at, subid')).rows.map((r) => r.c);
    expect(first).toEqual([33.3334, 33.3333, 33.3333]); // adds up exactly
    await importNow();
    expect((await totals(campaign.id)).cost_inr).toBe(100);
    expect((await env.pool.query('SELECT sum(cost_inr)::float AS c FROM cost_allocations')).rows[0].c).toBe(100);

    fb.rows = [insight('111', 130)];
    await importNow();
    expect((await totals(campaign.id)).cost_inr).toBe(130);
    // The summaries equal a recount from the raw rows.
    expect(await stats.differences(env.pool, { from: dayIn(1), to: dayIn() })).toEqual([]);

    fb.rows = []; // Facebook no longer lists the ad set for the day
    await importNow();
    expect((await totals(campaign.id)).cost_inr).toBe(0);
  });

  it('T-1004: spend in another currency is converted with that day\'s rate, also when the rate comes later', async () => {
    const account = await connect();
    await env.pool.query("UPDATE fb_accounts SET currency = 'USD'");
    const { campaign } = await fbCampaign(account);
    await visit('fb', { adset_id: '111' });
    fb.rows = [insight('111', 10)];
    await admin.post(`/api/fb/accounts/${account.id}/import`).send({}).expect(200);
    expect((await admin.get('/api/fb/unattributed').expect(200)).body.items[0].reason).toMatch(/exchange rate/);

    await admin.put('/api/currency-rates').send({ date: dayIn(), currency: 'USD', rate_to_inr: 85 }).expect(200);
    expect((await totals(campaign.id)).cost_inr).toBe(850);
    expect((await admin.get('/api/fb/unattributed').expect(200)).body.items).toHaveLength(0);
  });

  it('T-1009: with a revoked token the import fails, and an alert follows the second failure', async () => {
    const account = await connect();
    fb.revoked = true;
    const run = () => importAll(env.pool, { appKey: APP_KEY, fetchImpl: fb.fetch, alert, log: quiet });
    expect((await run())[0].ok).toBe(false);
    expect(alerts).toHaveLength(0);
    await run();
    expect(alerts[0]).toMatchObject({ type: 'fb_token', key: String(account.id) });
    const shown = (await admin.get('/api/fb/accounts').expect(200)).body.items[0];
    expect(shown.last_error).toMatch(/access token/);

    fb.revoked = false;
    await run();
    expect((await admin.get('/api/fb/accounts').expect(200)).body.items[0].last_error).toBe(null);
  });

  it('alerts once when more than 10% of yesterday\'s spend matched no clicks', async () => {
    await connect();
    fb.rows = [insight('999', 400, { date: dayIn(1) })];
    const run = () => importAll(env.pool, { appKey: APP_KEY, fetchImpl: fb.fetch, alert, log: quiet });
    await run();
    await run();
    expect(alerts.filter((a) => a.type === 'fb_unattributed')).toHaveLength(1);
  });

  it('a buyer sees only their own ad accounts and cannot change them', async () => {
    const created = (await admin.post('/api/users').send({ email: 'buyer@example.com', role: 'buyer' }).expect(201)).body;
    const buyer = request.agent(app);
    await buyer.post('/api/auth/login').send({ email: 'buyer@example.com', password: created.temporary_password }).expect(200);
    await buyer.post('/api/me/password').send({ current_password: created.temporary_password, new_password: 'a-much-better-password' }).expect(200);

    fb.rows = [insight('111', 100)];
    const account = await connect();
    expect((await buyer.get('/api/fb/accounts').expect(200)).body.items).toHaveLength(0);
    expect((await buyer.get('/api/fb/costs').expect(200)).body.items).toHaveLength(0);
    await buyer.post('/api/fb/accounts').send({ ad_account_id: '55555', token: TOKEN }).expect(403);
    await buyer.delete(`/api/fb/accounts/${account.id}`).expect(403);
    await buyer.get('/api/backups').expect(403);

    await admin.put(`/api/fb/accounts/${account.id}`).send({ owner_user_id: created.user.id }).expect(200);
    expect((await buyer.get('/api/fb/accounts').expect(200)).body.items).toHaveLength(1);
    expect((await buyer.get('/api/fb/costs').expect(200)).body.items).toHaveLength(1);
  });

  // ── Cost modes ───────────────────────────────────────────────

  it('T-1005: manual cost of ₹2 per click: 100 clicks cost ₹200; cost= in the link wins', async () => {
    const seeded = await seedCampaign(env, admin, { alias: 'manual' });
    await admin.put(`/api/campaigns/${seeded.campaign.id}`).send(campaignBody(seeded, { cost_mode: 'manual', manual_cpc: 2, manual_cpc_currency: 'INR' })).expect(200);
    for (let i = 0; i < 100; i++) await visit('manual');
    const t = await totals(seeded.campaign.id);
    expect(t.clicks).toBe(100);
    expect(t.cost_inr).toBe(200);
    expect(t.profit_inr).toBe(-200);

    await visit('manual', { cost: '7.5' });
    await visit('manual', { cost: 'abc' }); // not a number: the fixed CPC
    await env.click().get('/manual').set('Host', TRACK_HOST).set('User-Agent', 'Googlebot/2.1').expect(302); // bots cost nothing
    expect((await totals(seeded.campaign.id)).cost_inr).toBe(209.5);
    expect(await stats.differences(env.pool, { from: dayIn(1), to: dayIn() })).toEqual([]);
  });

  it('payout mode: cost is the payable payout, as before; changing the mode keeps old data', async () => {
    const source = (await admin.post('/api/sources').send({ name: 'Aff', mapping: [] }).expect(201)).body;
    const seeded = await seedCampaign(env, admin, { alias: 'pay', sourceId: source.id });
    await admin.post('/api/payout-rules').send({ source_id: source.id, model: 'CPA', amount: 200, currency: 'INR' }).expect(201);
    const subid = await visit('pay');
    await postback({ subid, status: 'sale', payout: 900 });
    expect(await totals(seeded.campaign.id)).toMatchObject({ cost_inr: 200, payout_inr: 200, profit_inr: 700 });

    await admin.put(`/api/campaigns/${seeded.campaign.id}`).send(campaignBody(seeded, { cost_mode: 'manual', manual_cpc: 1, manual_cpc_currency: 'INR' })).expect(200);
    await visit('pay');
    expect((await totals(seeded.campaign.id)).cost_inr).toBe(201);

    await postback({ subid, status: 'rejected' }); // no longer payable: its cost goes
    expect((await totals(seeded.campaign.id)).cost_inr).toBe(1);
    expect(await stats.differences(env.pool, { from: dayIn(1), to: dayIn() })).toEqual([]);
  });

  it('a facebook campaign needs an ad account and a parameter for the ad set ID', async () => {
    const account = await connect();
    const seeded = await seedCampaign(env, admin, { alias: 'plain' });
    const put = (extra) => admin.put(`/api/campaigns/${seeded.campaign.id}`).send(campaignBody(seeded, extra));
    expect((await put({ cost_mode: 'facebook' }).expect(400)).body.error).toMatch(/ad account/);
    expect((await put({ cost_mode: 'facebook', fb_account_id: account.id }).expect(400)).body.error).toMatch(/adset_id/);
    await put({ cost_mode: 'facebook', fb_account_id: account.id, mapping: [{ param: 'ad', field: 'adset_id' }] }).expect(200);
    await admin.delete(`/api/fb/accounts/${account.id}`).expect(400); // still used
  });

  // ── Conversions API ──────────────────────────────────────────

  it('T-1006: a lead from a Facebook click is sent once, with hashed phone and e-mail only', async () => {
    const { campaign } = await capiCampaign();
    await admin.put(`/api/campaigns/${campaign.id}/capi`).send({ pixel_id: '555666777888', test_code: 'TEST123' }).expect(200);
    const subid = await visit('capi', { fbclid: 'AbC123' });
    await postback({ subid, status: 'lead', ph: '09876543210', em: ' Person@Example.com ' });

    expect(capiJobs()).toHaveLength(1);
    const { data } = capiJobs()[0];
    expect(data).toMatchObject({ eventName: 'Lead', ph: hashPhone('919876543210'), em: hashEmail('person@example.com') });
    await sendCapi(data);

    expect(fb.events).toHaveLength(1);
    expect(fb.events[0].test_event_code).toBe('TEST123');
    const event = fb.events[0].data[0];
    expect(event).toMatchObject({ event_name: 'Lead', event_id: `${subid}:lead`, action_source: 'website', event_source_url: 'https://offer.example.com/' });
    expect(event.user_data.fbc).toMatch(/^fb\.1\.\d{13}\.AbC123$/);
    expect(event.user_data.client_user_agent).toBe(UA);
    expect(event.user_data.ph).toEqual([hashPhone('9876543210')]);
    expect(event.custom_data).toBeUndefined(); // value is only for Purchase

    // Nothing anywhere holds the phone or e-mail in plain text.
    for (const table of ['postback_in_log', 'capi_log', 'conversions']) {
      const text = (await env.pool.query(`SELECT json_agg(t)::text AS j FROM ${table} t`)).rows[0].j ?? '';
      expect(/9876543210|person@example/i.test(text)).toBe(false);
    }
    expect((await admin.get('/api/capi/log').expect(200)).body.items[0]).toMatchObject({ ok: true, http_status: 200, event_name: 'Lead' });
  });

  it('T-1007: the same postback again sends no second event', async () => {
    await capiCampaign();
    const subid = await visit('capi', { fbclid: 'x1' });
    await postback({ subid, status: 'lead' });
    await postback({ subid, status: 'lead' });
    expect(capiJobs()).toHaveLength(1);

    await postback({ subid, status: 'sale', payout: 1500 });
    expect(capiJobs()).toHaveLength(2);
    await sendCapi(capiJobs()[1].data);
    expect(fb.events[0].data[0]).toMatchObject({ event_name: 'Purchase', custom_data: { value: 1500, currency: 'INR' } });
  });

  it('sends nothing without fbclid, for unmapped statuses, or without pixel settings', async () => {
    await capiCampaign();
    await postback({ subid: await visit('capi'), status: 'lead' });
    await postback({ subid: await visit('capi', { fbclid: 'x' }), status: 'rejected' });
    await seedCampaign(env, admin, { alias: 'nopixel' });
    await postback({ subid: await visit('nopixel', { fbclid: 'x' }), status: 'lead' });
    expect(capiJobs()).toHaveLength(0);
  });

  it('T-1008: a sale 8 days after the click is skipped and logged', async () => {
    await capiCampaign();
    const subid = await visit('capi', { fbclid: 'x1' });
    await postback({ subid, status: 'sale', payout: 10 });
    const result = await sendCapi(capiJobs()[0].data, { now: new Date(Date.now() + 8 * 86_400_000) });
    expect(result.skipped).toBe('older than 7 days');
    expect(fb.events).toHaveLength(0);
    expect((await admin.get('/api/capi/log').expect(200)).body.items[0]).toMatchObject({ ok: false, skipped: 'older than 7 days' });
  });

  it('a refused event is logged and retried; the test button needs a test code', async () => {
    const { campaign } = await capiCampaign();
    await admin.post(`/api/campaigns/${campaign.id}/capi/test`).expect(400);
    await admin.put(`/api/campaigns/${campaign.id}/capi`).send({ pixel_id: '555666777888', test_code: 'TEST9' }).expect(200);
    expect((await admin.post(`/api/campaigns/${campaign.id}/capi/test`).expect(200)).body.ok).toBe(true);

    fb.eventStatus = 400;
    await postback({ subid: await visit('capi', { fbclid: 'x1' }), status: 'lead' });
    await expect(sendCapi(capiJobs()[0].data)).rejects.toThrow('Invalid parameter');
    expect((await admin.get('/api/capi/log').expect(200)).body.items[0]).toMatchObject({ ok: false, error: 'Invalid parameter' });

    const settings = (await admin.get(`/api/campaigns/${campaign.id}/capi`).expect(200)).body;
    expect(settings).toMatchObject({ has_token: true, pixel_id: '555666777888' });
    expect(settings.token).toBeUndefined();
    const audit = (await admin.get('/api/audit').expect(200)).text;
    expect(audit.includes(TOKEN)).toBe(false);
  });

  // ── Backups ──────────────────────────────────────────────────

  async function backupSetup() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tracker-backups-'));
    const scratch = new URL(env.cfg.DATABASE_URL);
    scratch.pathname = '/tracker_test_restore';
    const config = { ...cfg, BACKUP_DIR: dir, BACKUP_CHECK_DATABASE_URL: scratch.toString(), PG_BIN_DIR: process.env.PG_BIN_DIR };
    return { dir, config, storage: createStorage(config) };
  }

  it('T-1010: a backup is stored, and restoring it into a deleted scratch database matches the row counts', async () => {
    const { dir, config, storage } = await backupSetup();
    await seedCampaign(env, admin, { alias: 'kept' });
    await visit('kept');
    await env.pool.query('DROP DATABASE IF EXISTS tracker_test_restore WITH (FORCE)');

    const backup = await runBackup({ pool: env.pool, cfg: config, storage });
    expect(backup.error).toBeUndefined();
    expect(backup.size).toBeGreaterThan(1000);
    expect(await storage.list('daily/')).toHaveLength(1);

    const check = await checkRestore({ pool: env.pool, cfg: config, storage });
    expect(check.error).toBe(null);
    const row = (await admin.get('/api/backups').expect(200)).body.items[0];
    expect(row.ok).toBe(true);
    expect(row.restore_checked_at).toBeTruthy();

    // The counts are really compared.
    await env.pool.query('UPDATE backups SET row_counts = jsonb_set(row_counts, \'{campaigns}\', \'7\')');
    expect((await checkRestore({ pool: env.pool, cfg: config, storage })).error).toMatch(/campaigns 1 of 7/);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('backs up once a day after 03:00 and alerts when backups are missing', async () => {
    const { dir, config, storage } = await backupSetup();
    delete config.BACKUP_CHECK_DATABASE_URL;
    const at = (time) => new Date(`2026-03-02T${time}:00+05:30`);
    const tick = (time) => backupTick({ pool: env.pool, cfg: config, storage, alert, now: at(time) });
    await tick('02:50');
    expect(await storage.list('daily/')).toHaveLength(0);
    await tick('03:10');
    await tick('03:20');
    expect((await env.pool.query('SELECT count(*)::int AS n FROM backups WHERE ok')).rows[0].n).toBe(1);
    expect(alerts).toHaveLength(0);

    const broken = { ...config, PG_BIN_DIR: path.join(dir, 'nowhere') };
    await backupTick({ pool: env.pool, cfg: broken, storage, alert, now: new Date('2026-03-03T05:30:00+05:30') });
    expect(alerts.map((a) => a.key)).toEqual(['failed', 'missing']);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('does nothing without backup storage', async () => {
    expect(await backupTick({ pool: env.pool, cfg, storage: createStorage(cfg), alert })).toBe(null);
    expect(SYSTEM).toBeDefined();
  });
});
