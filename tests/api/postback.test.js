import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

describe('incoming postback', () => {
  let env;
  let agent;
  let subid;
  let campaign;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    agent = await env.loggedInAgent();
    ({ campaign } = await seedCampaign(env, agent, { alias: 'abc' }));
    await env.click().get('/abc').set('Host', TRACK_HOST);
    const { rows } = await env.pool.query('SELECT subid FROM clicks');
    subid = rows[0].subid;
  });

  const send = (query, { key = POSTBACK_KEY } = {}) =>
    env.click().get(`/${key}/postback`).set('Host', TRACK_HOST).query(query);
  const conversions = async () =>
    (await env.pool.query('SELECT subid, tid, status, revenue::float AS revenue, revenue_currency AS currency, campaign_id FROM conversions ORDER BY id')).rows;
  const logRows = async () =>
    (await env.pool.query('SELECT outcome, error, method FROM postback_in_log ORDER BY id')).rows;

  it('T-0105: status=lead creates one lead linked to the click campaign, and is logged', async () => {
    const res = await send({ subid, status: 'lead' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('OK');
    expect(await conversions()).toEqual([
      { subid, tid: '', status: 'lead', revenue: null, currency: null, campaign_id: campaign.id },
    ]);
    expect(await logRows()).toEqual([{ outcome: 'created', error: null, method: 'GET' }]);
  });

  it('T-0106: the same postback twice still leaves one conversion', async () => {
    await send({ subid, status: 'lead' }).expect(200);
    const again = await send({ subid, status: 'lead' });
    expect(again.status).toBe(200);
    expect(await conversions()).toHaveLength(1);
    expect((await logRows()).map((r) => r.outcome)).toEqual(['created', 'duplicate']);
  });

  it('T-0107: lead then sale with payout=700 turns the conversion into a sale', async () => {
    await send({ subid, status: 'lead' });
    await send({ subid, status: 'sale', payout: '700', currency: 'inr' }).expect(200);
    expect(await conversions()).toMatchObject([{ status: 'sale', revenue: 700, currency: 'INR' }]);
  });

  it('T-0108: a lead after a sale is refused, logged, and the sale stays', async () => {
    await send({ subid, status: 'sale', payout: '700' });
    const res = await send({ subid, status: 'lead' });
    expect(res.status).toBe(409);
    expect(await conversions()).toMatchObject([{ status: 'sale', revenue: 700 }]);
    const last = (await logRows()).at(-1);
    expect(last.outcome).toBe('error');
    expect(last.error).toMatch(/status change not allowed/);
  });

  it('T-0109: unknown subid is logged as "click not found"', async () => {
    const res = await send({ subid: 'doesnotexist', status: 'lead' });
    expect(res.status).toBe(404);
    expect((await logRows()).at(-1)).toMatchObject({ outcome: 'error', error: 'click not found' });
    expect(await conversions()).toHaveLength(0);
  });

  it('T-0110: wrong key is logged as "incorrect postback key" and creates nothing', async () => {
    const res = await send({ subid, status: 'lead' }, { key: 'wrongkey' });
    expect(res.status).toBe(403);
    expect(res.text).toBe('Incorrect postback key');
    expect((await logRows()).at(-1)).toMatchObject({ outcome: 'error', error: 'incorrect postback key' });
    expect(await conversions()).toHaveLength(0);
  });

  it('T-0111: a missing status is logged as "status missing"', async () => {
    const res = await send({ subid });
    expect(res.status).toBe(400);
    expect((await logRows()).at(-1)).toMatchObject({ outcome: 'error', error: 'status missing' });
  });

  it('logs a missing subid, an unknown status and a bad payout', async () => {
    await send({ status: 'lead' });
    await send({ subid, status: 'bogus' });
    await send({ subid, status: 'lead', payout: 'abc' });
    expect((await logRows()).map((r) => r.error)).toEqual([
      'subid missing',
      'unknown status "bogus"',
      'payout is not a valid number',
    ]);
  });

  it('POST works with a form body and a JSON body', async () => {
    await env.click().post(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).type('form').send({ subid, status: 'lead' }).expect(200);
    await env.click().post(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).send({ subid, status: 'sale', payout: 5 }).expect(200);
    expect(await conversions()).toMatchObject([{ status: 'sale', revenue: 5 }]);
    expect((await logRows()).map((r) => r.method)).toEqual(['POST', 'POST']);
  });

  it('a new tid is a new conversion (repeat order); the same (subid, tid) stays one', async () => {
    await send({ subid, status: 'sale', tid: 'order-1', payout: '100' });
    await send({ subid, status: 'sale', tid: 'order-2', payout: '200' });
    await send({ subid, status: 'sale', tid: 'order-2', payout: '200' });
    expect((await conversions()).map((c) => c.tid)).toEqual(['order-1', 'order-2']);
  });

  it('concurrent identical postbacks never create two conversions', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => send({ subid, status: 'lead' })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await conversions()).toHaveLength(1);
  });

  it('shows conversions and postback logs through the API', async () => {
    await send({ subid, status: 'lead' });
    await send({ subid, status: 'sale', payout: '700' });
    await send({ subid: 'nope', status: 'lead' });

    const conv = (await agent.get('/api/conversions').expect(200)).body;
    expect(conv.items).toHaveLength(1);
    expect(conv.items[0]).toMatchObject({ subid, status: 'sale', campaign_id: campaign.id, campaign_name: campaign.name });
    expect((await agent.get('/api/conversions?status=lead').expect(200)).body.items).toHaveLength(0);
    expect((await agent.get(`/api/conversions?campaign_id=${campaign.id}&status=sale`).expect(200)).body.items).toHaveLength(1);
    await agent.get('/api/conversions?status=bogus').expect(400);

    const all = (await agent.get('/api/postbacks/in').expect(200)).body;
    expect(all.items).toHaveLength(3);
    expect(all.items[0].query).toMatchObject({ subid: 'nope' });
    const errors = (await agent.get('/api/postbacks/in?outcome=error').expect(200)).body;
    expect(errors.items.map((i) => i.error)).toEqual(['click not found']);
    const ok = (await agent.get('/api/postbacks/in?outcome=ok').expect(200)).body;
    expect(ok.items).toHaveLength(2);
  });
});
