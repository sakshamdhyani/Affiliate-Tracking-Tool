// Release v1.4 — Facebook at scale: connect many accounts from one token, saved pixels, CPL (T-14xx).
// Facebook is replaced by a stand-in that answers like the Graph API.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { sendCapiEvents } from '@tracker/core';
import { importAll } from '@tracker/db';
import { createApiApp } from '../../apps/api/src/app.js';
import { processCapiJob } from '../../apps/worker/src/capi.js';
import { ADMIN, createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const APP_KEY = 'k'.repeat(40);
const TOKEN = 'EAAtesttoken0123456789abcdef';
const TOKEN2 = 'EAAsecondtoken9876543210zyxwv';
const dayIn = (ago = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - ago * 86_400_000));
const json = (status, body) => new Response(JSON.stringify(body), { status });

describe('v1.4 Facebook at scale', () => {
  let env;
  let admin;
  let cfg;
  let fb;
  beforeAll(async () => {
    env = await createTestEnv();
    cfg = { ...env.cfg, APP_KEY };
  });
  afterAll(() => env.close());

  // 120 accounts, served 50 per page.
  const ACCOUNTS = Array.from({ length: 120 }, (_, i) => ({
    account_id: String(1000000 + i), name: `Account ${i}`, currency: i % 2 ? 'USD' : 'INR', timezone_name: 'Asia/Kolkata', account_status: 1,
  }));

  async function build(appCfg = cfg) {
    const app = createApiApp({ pool: env.pool, cfg: appCfg, store: new session.MemoryStore(), queue: env.queue, kv: env.kv, fbFetch: (...a) => fb.fetch(...a), alert: async () => {} });
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send(ADMIN).expect(200);
    return { app, agent };
  }

  beforeEach(async () => {
    await env.reset();
    await env.createAdmin();
    fb = {
      requests: [],
      events: [],
      readable: ACCOUNTS,
      insightRows: [],
      async fetch(url, init) {
        const u = new URL(url);
        fb.requests.push({ url: String(url), auth: init.headers.Authorization });
        if (u.pathname.endsWith('/me/adaccounts')) {
          const from = Number(u.searchParams.get('after') ?? 0);
          const data = fb.readable.slice(from, from + 50);
          const more = from + 50 < fb.readable.length;
          if (more) u.searchParams.set('after', String(from + 50));
          return json(200, { data, ...(more && { paging: { next: u.toString() } }) });
        }
        if (u.pathname.endsWith('/events')) {
          fb.events.push({ path: u.pathname, auth: init.headers.Authorization, body: JSON.parse(init.body) });
          return json(200, { events_received: 1 });
        }
        if (u.pathname.endsWith('/insights')) return json(200, { data: fb.insightRows });
        return json(200, { name: 'x', currency: 'INR', timezone_name: 'Asia/Kolkata' });
      },
    };
    ({ agent: admin } = await build());
  });

  const stored = async (sql, params = []) => (await env.pool.query(sql, params)).rows;
  const ids = (list) => list.map((a) => a.account_id);

  it('T-1401: discover lists the accounts a token can read (several pages), marks connected ones, stores nothing and returns no token', async () => {
    await admin.post('/api/fb/accounts').send({ ad_account_id: '1000003', token: TOKEN }).expect(201);
    const res = await admin.post('/api/fb/discover').send({ token: TOKEN }).expect(200);
    expect(res.body.items).toHaveLength(120);
    expect(res.body.items.filter((a) => a.connected).map((a) => a.ad_account_id)).toEqual(['1000003']);
    expect(res.body.items[1]).toMatchObject({ ad_account_id: '1000001', name: 'Account 1', currency: 'USD', timezone: 'Asia/Kolkata', account_status: 1 });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    // Nothing was added by looking.
    expect(await stored('SELECT count(*)::int AS n FROM fb_accounts')).toEqual([{ n: 1 }]);
    // Facebook got the token in a header, and the list was followed on Facebook's own host only.
    expect(fb.requests.filter((r) => r.url.includes('/me/adaccounts')).every((r) => r.auth === `Bearer ${TOKEN}` && r.url.startsWith('https://graph.facebook.com/'))).toBe(true);
    // A bad token shows Facebook's message.
    fb.fetch = async () => json(400, { error: { message: 'Invalid OAuth access token', code: 190 } });
    expect((await admin.post('/api/fb/discover').send({ token: TOKEN }).expect(400)).body.error).toMatch(/Invalid OAuth access token/);
  });

  it('T-1402: bulk connect adds the ticked accounts with one encrypted token and the chosen owner; skips connected ones and ones the token cannot read; needs APP_KEY', async () => {
    const buyer = (await admin.post('/api/users').send({ email: 'buyer-fb@example.com', role: 'buyer' }).expect(201)).body.user;
    await admin.post('/api/fb/accounts').send({ ad_account_id: '1000001', token: TOKEN }).expect(201);
    const wanted = Array.from({ length: 60 }, (_, i) => String(1000000 + i)).concat('act_9999999999', '1000000');
    const res = await admin.post('/api/fb/accounts/bulk').send({ token: TOKEN2, ad_account_ids: wanted, owner_user_id: buyer.id }).expect(201);
    expect(res.body.applied).toBe(59); // 60 real ones, minus the one already connected
    expect(res.body.total).toBe(61);
    expect(res.body.skipped).toEqual(expect.arrayContaining([
      { ad_account_id: '9999999999', reason: 'this token cannot read the account' },
      { ad_account_id: '1000001', reason: 'already connected' },
    ]));
    const rows = await stored('SELECT ad_account_id, name, currency, owner_user_id, token_encrypted FROM fb_accounts ORDER BY id');
    expect(rows).toHaveLength(60);
    const added = rows.find((r) => r.ad_account_id === '1000005');
    expect(added).toMatchObject({ name: 'Account 5', currency: 'USD', owner_user_id: buyer.id });
    expect(added.token_encrypted.includes(TOKEN2)).toBe(false);
    expect(JSON.stringify((await admin.get('/api/fb/accounts').expect(200)).body)).not.toContain('token_encrypted');

    // Without APP_KEY nothing is added.
    const noKey = await build({ ...cfg, APP_KEY: '' });
    expect((await noKey.agent.post('/api/fb/accounts/bulk').send({ token: TOKEN2, ad_account_ids: ['1000100'] }).expect(400)).body.error).toMatch(/APP_KEY/);
    // An invalid owner is refused.
    await admin.post('/api/fb/accounts/bulk').send({ token: TOKEN2, ad_account_ids: ['1000100'], owner_user_id: 999999 }).expect(400);
  });

  it('T-1403: a never-imported account is imported with the long window by the scheduled run; later runs use the short one', async () => {
    await admin.post('/api/fb/accounts/bulk').send({ token: TOKEN, ad_account_ids: ['1000000'] }).expect(201);
    expect((await stored('SELECT last_import_at FROM fb_accounts'))[0].last_import_at).toBeNull();
    const windowOf = () => {
      const call = [...fb.requests].reverse().find((r) => r.url.includes('/insights'));
      return JSON.parse(new URL(call.url).searchParams.get('time_range'));
    };
    const span = ({ since, until }) => Math.round((Date.parse(until) - Date.parse(since)) / 86_400_000) + 1;

    const first = await importAll(env.pool, { appKey: APP_KEY, fetchImpl: (...a) => fb.fetch(...a), log: { warn() {} } });
    expect(first[0].ok).toBe(true);
    expect(span(windowOf())).toBe(7);
    await importAll(env.pool, { appKey: APP_KEY, fetchImpl: (...a) => fb.fetch(...a), log: { warn() {} } });
    expect(span(windowOf())).toBe(3);
  });

  it('T-1404: saved pixels — create, list (no token, campaigns-using count), update, delete refused while a campaign uses it', async () => {
    const made = (await admin.post('/api/fb/pixels').send({ name: 'Pixel A', pixel_id: '555000111222', token: TOKEN }).expect(201)).body;
    expect(made).toMatchObject({ name: 'Pixel A', pixel_id: '555000111222', campaigns: 0 });
    await admin.post('/api/fb/pixels').send({ name: 'Again', pixel_id: '555000111222', token: TOKEN }).expect(409);
    await admin.post('/api/fb/pixels').send({ name: 'No token', pixel_id: '555000111333' }).expect(400);

    const { campaign } = await seedCampaign(env, admin, { alias: 'p1' });
    await admin.put(`/api/campaigns/${campaign.id}/capi`).send({ saved_pixel_id: made.id }).expect(200);
    const list = (await admin.get('/api/fb/pixels').expect(200)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0].campaigns).toBe(1);
    expect(JSON.stringify(list)).not.toMatch(/token/i);
    expect((await stored('SELECT token_encrypted FROM fb_pixels'))[0].token_encrypted.includes(TOKEN)).toBe(false);

    const renamed = (await admin.put(`/api/fb/pixels/${made.id}`).send({ name: 'Pixel A2' }).expect(200)).body;
    expect(renamed.name).toBe('Pixel A2');
    await admin.delete(`/api/fb/pixels/${made.id}`).expect(409);
    await admin.put(`/api/campaigns/${campaign.id}/capi`).send({ pixel_id: '777888999000', token: TOKEN }).expect(200);
    await admin.delete(`/api/fb/pixels/${made.id}`).expect(204);
    await admin.get(`/api/fb/pixels`).expect(200);
    await admin.put(`/api/campaigns/${campaign.id}/capi`).send({ saved_pixel_id: 99999 }).expect(400);
  });

  it('T-1405: two campaigns on one saved pixel send with its pixel and token; replacing the saved token changes both; an own pixel still works', async () => {
    const pixel = (await admin.post('/api/fb/pixels').send({ name: 'Shared', pixel_id: '555000111222', token: TOKEN }).expect(201)).body;
    const a = (await seedCampaign(env, admin, { alias: 'ca' })).campaign;
    const b = (await seedCampaign(env, admin, { alias: 'cb' })).campaign;
    const own = (await seedCampaign(env, admin, { alias: 'co' })).campaign;
    await admin.put(`/api/campaigns/${a.id}/capi`).send({ saved_pixel_id: pixel.id }).expect(200);
    const view = (await admin.put(`/api/campaigns/${b.id}/capi`).send({ saved_pixel_id: pixel.id, test_code: 'T1' }).expect(200)).body;
    expect(view).toMatchObject({ pixel_id: '555000111222', has_token: true, saved_pixel_id: pixel.id, saved_pixel_name: 'Shared', test_code: 'T1' });
    await admin.put(`/api/campaigns/${own.id}/capi`).send({ pixel_id: '999888777666', token: TOKEN2 }).expect(200);
    expect((await admin.get('/api/campaigns').expect(200)).body.items.filter((c) => c.capi_on)).toHaveLength(3);

    const visit = async (alias) => new URL((await env.click().get(`/${alias}`).query({ fbclid: 'AbC' }).set('Host', TRACK_HOST).set('User-Agent', UA).expect(302)).headers.location).searchParams.get('s');
    const lead = (subid) => env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status: 'lead' }).expect(200);
    const send = (data) => processCapiJob({ pool: env.pool, data, appKey: APP_KEY, send: (x) => sendCapiEvents({ ...x, fetchImpl: (...r) => fb.fetch(...r) }) });
    const jobs = () => env.queue.jobs.filter((j) => j.data.targetType === 'capi');

    await lead(await visit('ca'));
    await lead(await visit('cb'));
    await lead(await visit('co'));
    expect(jobs()).toHaveLength(3); // the saved pixel counts as "sends events"
    for (const j of jobs()) await send(j.data);
    const forPixel = (id) => fb.events.filter((e) => e.path.includes(`/${id}/events`));
    expect(forPixel('555000111222')).toHaveLength(2);
    expect(forPixel('555000111222').every((e) => e.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(forPixel('999888777666')).toHaveLength(1);
    expect(forPixel('999888777666')[0].auth).toBe(`Bearer ${TOKEN2}`);

    // Replace the saved token once: both campaigns use the new one, nothing edited on them.
    await admin.put(`/api/fb/pixels/${pixel.id}`).send({ name: 'Shared', token: TOKEN2 }).expect(200);
    fb.events.length = 0;
    await lead(await visit('ca'));
    await lead(await visit('cb'));
    for (const j of jobs().slice(3)) await send(j.data);
    expect(forPixel('555000111222')).toHaveLength(2);
    expect(forPixel('555000111222').every((e) => e.auth === `Bearer ${TOKEN2}`)).toBe(true);

    // Turning the saved pixel off for a campaign stops its events.
    await admin.put(`/api/campaigns/${a.id}/capi`).send({ pixel_id: null, token: null, saved_pixel_id: null }).expect(200);
    const before = jobs().length;
    await lead(await visit('ca'));
    expect(jobs()).toHaveLength(before);
  });

  it('T-1406: CPL = cost ÷ (leads + sales + rejected); null with no leads; in the CSV', async () => {
    const { campaign } = await seedCampaign(env, admin, { alias: 'cpl' });
    await admin.put(`/api/campaigns/${campaign.id}`).send({
      name: campaign.name, domain_id: campaign.domain_id, alias: 'cpl', cost_mode: 'manual', manual_cpc: 10, manual_cpc_currency: 'INR',
    }).expect(200);
    const visit = async () => new URL((await env.click().get('/cpl').set('Host', TRACK_HOST).set('User-Agent', UA).expect(302)).headers.location).searchParams.get('s');
    const pb = (subid, status) => env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status }).expect(200);
    const report = async (extra = {}) => (await admin.post('/api/reports/query').send({ from: dayIn(1), to: dayIn(), filters: [{ field: 'campaign_id', values: [String(campaign.id)] }], ...extra }).expect(200)).body;

    // 10 clicks → cost 100, no lead yet.
    const subids = [];
    for (let i = 0; i < 10; i++) subids.push(await visit());
    expect((await report()).totals.cpl).toBeNull();
    await pb(subids[0], 'lead');
    await pb(subids[1], 'lead');
    await pb(subids[2], 'sale');
    await pb(subids[3], 'rejected');
    await pb(subids[4], 'lead');
    await pb(subids[4], 'trash'); // trash is not a lead
    const t = (await report()).totals;
    expect(t.cost_inr).toBe(100);
    expect(t.leads + t.sales + t.rejected).toBe(4);
    expect(t.cpl).toBe(25);
    expect(t.cpa).toBe(Math.round((100 / 3) * 10_000) / 10_000); // CPA is unchanged: leads + sales

    const csv = (await admin.post('/api/reports/export').send({ from: dayIn(1), to: dayIn(), group_by: ['campaign_id'], metrics: ['cost_inr', 'cpl'] }).expect(200)).text;
    expect(csv.split('\n')[0]).toContain('cpl');
  });

  it('T-1407: a media buyer gets 403 on discover, bulk connect and pixels', async () => {
    const created = (await admin.post('/api/users').send({ email: 'b2-fb@example.com', role: 'buyer' }).expect(201)).body;
    const buyer = request.agent(createApiApp({ pool: env.pool, cfg, store: new session.MemoryStore(), queue: env.queue, kv: env.kv, fbFetch: (...a) => fb.fetch(...a), alert: async () => {} }));
    await buyer.post('/api/auth/login').send({ email: 'b2-fb@example.com', password: created.temporary_password }).expect(200);
    await buyer.post('/api/me/password').send({ current_password: created.temporary_password, new_password: 'a-much-better-password' }).expect(200);
    await buyer.post('/api/fb/discover').send({ token: TOKEN }).expect(403);
    await buyer.post('/api/fb/accounts/bulk').send({ token: TOKEN, ad_account_ids: ['1000000'] }).expect(403);
    await buyer.get('/api/fb/pixels').expect(403);
    await buyer.post('/api/fb/pixels').send({ name: 'x', pixel_id: '555000111222', token: TOKEN }).expect(403);
    await buyer.delete('/api/fb/pixels/1').expect(403);
  });

  it('T-1408: bulk connect and pixel changes are in the audit log, without any token', async () => {
    await admin.post('/api/fb/accounts/bulk').send({ token: TOKEN, ad_account_ids: ['1000000', '1000001'] }).expect(201);
    const pixel = (await admin.post('/api/fb/pixels').send({ name: 'P', pixel_id: '555000111222', token: TOKEN }).expect(201)).body;
    await admin.put(`/api/fb/pixels/${pixel.id}`).send({ name: 'P', token: TOKEN2 }).expect(200);
    await admin.delete(`/api/fb/pixels/${pixel.id}`).expect(204);
    const accounts = (await admin.get('/api/audit?entity=fb_account').expect(200)).body.items;
    expect(accounts[0]).toMatchObject({ action: 'import', diff: { total: [null, 2], applied: [null, 2] } });
    const pixels = (await admin.get('/api/audit?entity=fb_pixel').expect(200)).body.items;
    expect(pixels.map((i) => i.action).sort()).toEqual(['create', 'delete', 'update']);
    const all = JSON.stringify([accounts, pixels]);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(TOKEN2);
  });
});
