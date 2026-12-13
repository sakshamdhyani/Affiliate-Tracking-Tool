// Release v1.3 — campaign housekeeping: archive, restore, clone, delete (T-13xx).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';

describe('v1.3 campaign housekeeping', () => {
  let env;
  let admin;
  let campaign;
  let offer;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    admin = await env.loggedInAgent();
    ({ campaign, offer } = await seedCampaign(env, admin, { alias: 'abc' }));
  });

  const visit = (alias = 'abc') => env.click().get(`/${alias}`).set('Host', TRACK_HOST).set('User-Agent', UA);
  const list = async (q = '') => (await admin.get(`/api/campaigns${q}`).expect(200)).body.items;
  const flowsOf = async (id) => (await admin.get(`/api/campaigns/${id}/flows`).expect(200)).body.items;

  it('T-1301: archive hides the campaign and its link answers 404; restore brings it back as paused', async () => {
    await visit().expect(302);
    const archived = (await admin.post(`/api/campaigns/${campaign.id}/archive`).expect(200)).body;
    expect(archived.status).toBe('archived');
    expect(await list()).toHaveLength(0);
    expect((await list('?archived=1')).map((c) => c.id)).toEqual([campaign.id]);
    await visit().expect(404);
    // The traffic is still there.
    const n = (await env.pool.query('SELECT count(*)::int AS n FROM clicks WHERE campaign_id = $1', [campaign.id])).rows[0].n;
    expect(n).toBe(1);
    // An edit cannot smuggle the status back or in.
    await admin.put(`/api/campaigns/${campaign.id}`).send({ name: 'x', domain_id: campaign.domain_id, alias: 'abc', status: 'archived' }).expect(400);

    const back = (await admin.post(`/api/campaigns/${campaign.id}/restore`).expect(200)).body;
    expect(back.status).toBe('paused');
    await visit().expect(404);
    await admin.put(`/api/campaigns/${campaign.id}`).send({ name: back.name, domain_id: back.domain_id, alias: 'abc', status: 'active' }).expect(200);
    await visit().expect(302);
  });

  it('T-1302: clone copies settings, flows with targets and filters and extra postbacks; paused; alias -copy, -copy2', async () => {
    const offerB = (await admin.post('/api/offers').send({ name: 'B', type: 'redirect', url: 'https://b.example.com/?s={subid}' }).expect(201)).body;
    await admin.put(`/api/campaigns/${campaign.id}`).send({
      name: 'Main', domain_id: campaign.domain_id, alias: 'abc', rotation: 'weight', sticky: true, uniqueness_hours: 48,
      mapping: [{ param: 'k', field: 'keyword' }],
    }).expect(200);
    await admin.post(`/api/campaigns/${campaign.id}/flows`).send({
      name: 'Mobile', type: 'regular', filters: [{ type: 'device_type', mode: 'is', values: ['mobile'] }],
      targets: [{ offer_id: offerB.id, weight: 100 }],
    }).expect(201);
    await admin.post(`/api/campaigns/${campaign.id}/postbacks`).send({ url: 'https://hook.example.com/?s={subid}', method: 'GET', statuses: ['sale'] }).expect(201);

    const copy = (await admin.post(`/api/campaigns/${campaign.id}/clone`).expect(201)).body;
    expect(copy).toMatchObject({ name: 'Main (copy)', alias: 'abc-copy', status: 'paused', rotation: 'weight', sticky: true, uniqueness_hours: 48 });
    expect(copy.mapping).toEqual([{ param: 'k', field: 'keyword' }]);
    expect(copy.tracking_url).toContain('/abc-copy');
    const [orig, cloned] = [await flowsOf(campaign.id), await flowsOf(copy.id)];
    const shape = (fs) => fs.map((f) => ({ name: f.name, type: f.type, filters: f.filters, offers: f.targets.map((t) => t.offer.id) }));
    expect(shape(cloned)).toEqual(shape(orig));
    expect(cloned.map((f) => f.id)).not.toEqual(orig.map((f) => f.id));
    expect((await admin.get(`/api/campaigns/${copy.id}/postbacks`).expect(200)).body.items).toHaveLength(1);

    expect((await admin.post(`/api/campaigns/${campaign.id}/clone`).expect(201)).body.alias).toBe('abc-copy2');
    expect(offer.id).toBeGreaterThan(0);
  });

  it('T-1303: changing the clone leaves the original unchanged', async () => {
    const copy = (await admin.post(`/api/campaigns/${campaign.id}/clone`).expect(201)).body;
    const [f] = await flowsOf(copy.id);
    await admin.put(`/api/flows/${f.id}`).send({ name: 'Renamed', type: f.type, schema: 'targets', targets: [{ offer_id: offer.id, weight: 100 }] }).expect(200);
    await admin.put(`/api/campaigns/${copy.id}`).send({ name: 'Changed', domain_id: copy.domain_id, alias: 'abc-copy', mapping: [{ param: 'z', field: 'keyword' }] }).expect(200);
    const orig = (await admin.get(`/api/campaigns/${campaign.id}`).expect(200)).body;
    expect(orig).toMatchObject({ name: campaign.name, mapping: campaign.mapping });
    expect((await flowsOf(campaign.id)).map((x) => x.name)).toEqual(['Default']);
    expect((await flowsOf(copy.id)).map((x) => x.name)).toEqual(['Renamed']);
    await visit().expect(302);
  });

  it('T-1304: delete removes an empty campaign with its flows and postbacks', async () => {
    await admin.post(`/api/campaigns/${campaign.id}/postbacks`).send({ url: 'https://hook.example.com/', method: 'GET', statuses: ['sale'] }).expect(201);
    await admin.delete(`/api/campaigns/${campaign.id}`).expect(200);
    await admin.get(`/api/campaigns/${campaign.id}`).expect(404);
    const left = await env.pool.query(
      `SELECT (SELECT count(*) FROM flows WHERE campaign_id = $1)::int AS f, (SELECT count(*) FROM campaign_postbacks WHERE campaign_id = $1)::int AS p`,
      [campaign.id],
    );
    expect(left.rows[0]).toEqual({ f: 0, p: 0 });
    await visit().expect(404);
    await admin.delete(`/api/campaigns/${campaign.id}`).expect(404);
  });

  it('T-1305: delete is refused once the campaign has a click or a conversion', async () => {
    const res = await visit().expect(302);
    const refusal = (await admin.delete(`/api/campaigns/${campaign.id}`).expect(409)).body;
    expect(JSON.stringify(refusal)).toMatch(/archive/i);
    await admin.get(`/api/campaigns/${campaign.id}`).expect(200);

    // A conversion alone also blocks it (here on another campaign whose click rows are removed).
    const other = (await seedCampaign(env, admin, { alias: 'two' })).campaign;
    const r2 = await visit('two').expect(302);
    const subid = new URL(r2.headers.location).searchParams.get('s');
    await env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status: 'lead' }).expect(200);
    await env.pool.query('DELETE FROM clicks WHERE campaign_id = $1', [other.id]);
    await env.pool.query('DELETE FROM stats_hourly WHERE campaign_id = $1', [other.id]);
    await admin.delete(`/api/campaigns/${other.id}`).expect(409);
    expect(res.status).toBe(302);
  });

  it('T-1306: a media buyer gets 404 for another buyer’s campaign on all four routes', async () => {
    const make = async (email) => {
      const created = (await admin.post('/api/users').send({ email, role: 'buyer' }).expect(201)).body;
      const agent = request.agent(env.apiApp);
      await agent.post('/api/auth/login').send({ email, password: created.temporary_password }).expect(200);
      await agent.post('/api/me/password').send({ current_password: created.temporary_password, new_password: 'a-much-better-password' }).expect(200);
      return agent;
    };
    const a = await make('a-hk@example.com');
    const b = await make('b-hk@example.com');
    const mine = (await a.post('/api/campaigns').send({ name: 'A', domain_id: campaign.domain_id, alias: 'a-hk', offer_id: offer.id }).expect(201)).body;

    for (const [method, path] of [['post', 'archive'], ['post', 'restore'], ['post', 'clone'], ['delete', '']]) {
      await b[method](`/api/campaigns/${mine.id}${path ? `/${path}` : ''}`).expect(404);
    }
    expect((await b.get('/api/campaigns?archived=1').expect(200)).body.items).toHaveLength(0);
    // The owner can do all of it, and the clone is theirs.
    const copy = (await a.post(`/api/campaigns/${mine.id}/clone`).expect(201)).body;
    expect(copy.owner_user_id).toBe(mine.owner_user_id);
    await a.post(`/api/campaigns/${mine.id}/archive`).expect(200);
    await a.delete(`/api/campaigns/${copy.id}`).expect(200);
    // An admin cloning a buyer's campaign keeps the buyer as the owner.
    const byAdmin = (await admin.post(`/api/campaigns/${mine.id}/clone`).expect(201)).body;
    expect(byAdmin.owner_user_id).toBe(mine.owner_user_id);
  });

  it('T-1307: archive, restore, clone and delete are written to the audit log', async () => {
    await admin.post(`/api/campaigns/${campaign.id}/archive`).expect(200);
    await admin.post(`/api/campaigns/${campaign.id}/restore`).expect(200);
    const copy = (await admin.post(`/api/campaigns/${campaign.id}/clone`).expect(201)).body;
    await admin.delete(`/api/campaigns/${copy.id}`).expect(200);
    const items = (await admin.get('/api/audit?entity=campaign').expect(200)).body.items;
    const actions = items.map((i) => i.action);
    for (const a of ['archive', 'restore', 'clone', 'delete']) expect(actions).toContain(a);
    const archive = items.find((i) => i.action === 'archive');
    expect(archive.diff.status).toEqual(['active', 'archived']);
  });
});
