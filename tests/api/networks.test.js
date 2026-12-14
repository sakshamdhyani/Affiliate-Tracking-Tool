// Release v1.7 — affiliate networks, offer fields, redirect types, groups (T-1703 … T-1708).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { createApiApp } from '../../apps/api/src/app.js';
import { ADMIN, createTestEnv, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';

describe('v1.7 networks and groups', () => {
  let env;
  let admin;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    admin = await env.loggedInAgent();
  });

  const buyer = async () => {
    const email = `b${Math.random().toString(36).slice(2, 8)}@example.com`;
    const created = (await admin.post('/api/users').send({ email, role: 'buyer' }).expect(201)).body;
    const agent = request.agent(env.apiApp);
    await agent.post('/api/auth/login').send({ email, password: created.temporary_password }).expect(200);
    await agent.post('/api/me/password').send({ current_password: created.temporary_password, new_password: 'a-long-new-password-1' }).expect(200);
    return agent;
  };
  const network = async (extra = {}) => (await admin.post('/api/networks').send({ name: 'Net A', offer_parameters: 'sid={subid}&cmp={campaign_id}', ...extra }).expect(201)).body;
  const visit = (alias) => request(env.clickApp).get(`/${alias}`).set('Host', TRACK_HOST).set('User-Agent', UA).set('X-Forwarded-For', '203.0.113.9');

  it('T-1703: admin manages networks, a buyer reads only, deleting keeps the offers', async () => {
    const net = await network();
    expect((await admin.put(`/api/networks/${net.id}`).send({ name: 'Net B', offer_parameters: '', notes: 'x' }).expect(200)).body).toMatchObject({ name: 'Net B', notes: 'x' });
    await admin.post('/api/networks').send({ name: 'Net B' }).expect(409);
    await admin.post('/api/networks').send({ name: 'Bad', offer_parameters: 'a b' }).expect(400);
    const b = await buyer();
    expect((await b.get('/api/networks').expect(200)).body.items).toHaveLength(1);
    await b.post('/api/networks').send({ name: 'Mine' }).expect(403);
    await b.put(`/api/networks/${net.id}`).send({ name: 'Hacked' }).expect(403);
    await b.delete(`/api/networks/${net.id}`).expect(403);

    const offer = (await admin.post('/api/offers').send({ name: 'O', type: 'redirect', url: 'https://x.example/', network_id: net.id }).expect(201)).body;
    expect((await admin.get('/api/networks')).body.items[0].offer_count).toBe(1);
    await admin.delete(`/api/networks/${net.id}`).expect(200);
    expect((await admin.get(`/api/offers/${offer.id}`).expect(200)).body.network_id).toBeNull();
    await admin.delete(`/api/networks/${net.id}`).expect(404);
  });

  it('T-1704: creating, editing and deleting a network is announced to the click servers', async () => {
    const published = [];
    const app = createApiApp({
      pool: env.pool, cfg: env.cfg, store: new session.MemoryStore(), queue: env.queue, kv: env.kv,
      bus: { publish: (m) => published.push(m) },
    });
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: ADMIN.email, password: ADMIN.password }).expect(200);
    const net = (await agent.post('/api/networks').send({ name: 'Net A', offer_parameters: 'sid={subid}' }).expect(201)).body;
    await agent.put(`/api/networks/${net.id}`).send({ name: 'Net A', offer_parameters: 'clickid={subid}' }).expect(200);
    await agent.delete(`/api/networks/${net.id}`).expect(200);
    expect(published.map((m) => m.entity)).toEqual(['network', 'network', 'network']);
  });

  it('T-1704: an offer of a network is sent to its URL plus the network parameters, subid filled in', async () => {
    const net = await network();
    const { campaign, offer } = await seedCampaign(env, admin, { alias: 'net', url: 'https://offer.example.com/go?x=1' });
    await admin.put(`/api/offers/${offer.id}`).send({ name: offer.name, type: 'redirect', url: 'https://offer.example.com/go?x=1', network_id: net.id }).expect(200);
    const res = await visit('net').expect(302);
    const url = new URL(res.headers.location);
    expect(url.origin + url.pathname).toBe('https://offer.example.com/go');
    expect(url.searchParams.get('x')).toBe('1');
    expect(url.searchParams.get('sid')).toMatch(/^[a-z0-9]{12}$/);
    expect(url.searchParams.get('cmp')).toBe(String(campaign.id));
    // Without a network the URL is unchanged.
    await admin.put(`/api/offers/${offer.id}`).send({ name: offer.name, type: 'redirect', url: 'https://offer.example.com/go?x=1', network_id: null }).expect(200);
    expect(new URL((await visit('net').expect(302)).headers.location).search).toBe('?x=1');
  });

  it('T-1705: each redirect type answers as chosen on a real click', async () => {
    const { offer } = await seedCampaign(env, admin, { alias: 'rt', url: 'https://offer.example.com/?s={subid}' });
    const set = (redirect_type) => admin.put(`/api/offers/${offer.id}`).send({ name: offer.name, type: 'redirect', url: 'https://offer.example.com/?s={subid}', redirect_type }).expect(200);
    for (const [type, status] of [['301', 301], ['302', 302]]) {
      await set(type);
      const res = await visit('rt').expect(status);
      expect(res.headers.location).toMatch(/^https:\/\/offer\.example\.com\/\?s=[a-z0-9]{12}$/);
    }
    await set('meta');
    let res = await visit('rt').expect(200);
    expect(res.text).toMatch(/http-equiv="refresh" content="0;url=https:\/\/offer\.example\.com\/\?s=[a-z0-9]{12}"/);
    await set('js');
    res = await visit('rt').expect(200);
    expect(res.text).toMatch(/location\.replace\("https:\/\/offer\.example\.com\/\?s=[a-z0-9]{12}"\)/);
  });

  it('T-1706: offer fields are validated', async () => {
    const base = { name: 'O', type: 'redirect', url: 'https://x.example/' };
    await admin.post('/api/offers').send({ ...base, redirect_type: '307' }).expect(400);
    await admin.post('/api/offers').send({ ...base, countries: ['IN', 'USA'] }).expect(400);
    await admin.post('/api/offers').send({ ...base, network_id: 999 }).expect(400);
    const ok = (await admin.post('/api/offers').send({ ...base, countries: ['in', 'us'], redirect_type: 'meta' }).expect(201)).body;
    expect(ok).toMatchObject({ countries: ['IN', 'US'], redirect_type: 'meta', network_id: null });
  });

  it('T-1707: only an admin sets groups; an empty name removes; a deleted record is ignored', async () => {
    const { campaign, offer } = await seedCampaign(env, admin, { alias: 'g' });
    await admin.put(`/api/groups/campaign/${campaign.id}`).send({ name: 'Facebook IN' }).expect(200);
    await admin.put(`/api/groups/offer/${offer.id}`).send({ name: 'Loans' }).expect(200);
    await admin.put(`/api/groups/offer/${offer.id}`).send({ name: 'Cards' }).expect(200);
    const b = await buyer();
    expect((await b.get('/api/groups').expect(200)).body.items).toEqual([
      { entity: 'campaign', entity_id: campaign.id, name: 'Facebook IN' },
      { entity: 'offer', entity_id: offer.id, name: 'Cards' },
    ]);
    await b.put(`/api/groups/campaign/${campaign.id}`).send({ name: 'x' }).expect(403);
    await admin.put('/api/groups/user/1').send({ name: 'x' }).expect(404);
    await admin.put('/api/groups/campaign/99999').send({ name: 'x' }).expect(404);
    await admin.put(`/api/groups/campaign/${campaign.id}`).send({ name: '' }).expect(200);
    expect((await admin.get('/api/groups')).body.items).toHaveLength(1);
    await env.pool.query('DELETE FROM campaigns WHERE id = $1', [campaign.id]);
    await admin.get('/api/campaigns').expect(200);
  });

  it('T-1708: network and group changes are audited', async () => {
    const net = await network({ name: 'Audited' });
    const { offer } = await seedCampaign(env, admin, { alias: 'au' });
    await admin.put(`/api/groups/offer/${offer.id}`).send({ name: 'G1' }).expect(200);
    await admin.delete(`/api/networks/${net.id}`).expect(200);
    const items = (await admin.get('/api/audit').expect(200)).body.items;
    expect(items.filter((i) => i.entity === 'network').map((i) => i.action).sort()).toEqual(['create', 'delete']);
    expect(items.some((i) => i.entity === 'group' && i.action === 'update')).toBe(true);
  });
});
