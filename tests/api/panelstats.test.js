// Release v1.5 — the numbers behind the dashboard and stats lists (T-1507).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestEnv, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';

describe('v1.5 panel numbers', () => {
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

  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const visit = (alias, ip) => request(env.clickApp).get(`/${alias}`).set('Host', TRACK_HOST).set('User-Agent', UA).set('X-Forwarded-For', ip);

  it('T-1507: every grouping of the dashboard adds up to the ungrouped totals; a buyer without the switch gets no money fields', async () => {
    const one = await seedCampaign(env, admin, { alias: 'one' });
    const two = await seedCampaign(env, admin, { alias: 'two' });
    for (const [alias, ip] of [['one', '203.0.113.1'], ['one', '203.0.113.2'], ['two', '203.0.113.3']]) await visit(alias, ip).expect(302);
    expect([one.campaign.id, two.campaign.id].every(Boolean)).toBe(true);

    const range = { from: today(), to: today() };
    const query = async (agent, group_by = []) => (await agent.post('/api/reports/query').send({ ...range, group_by }).expect(200)).body;
    const whole = await query(admin);
    expect(whole.totals.clicks).toBe(3);
    for (const g of ['campaign_id', 'offer_id', 'source_id', 'landing_id', 'hour']) {
      const grouped = await query(admin, [g]);
      expect(grouped.items.reduce((s, r) => s + r.clicks, 0), g).toBe(whole.totals.clicks);
      expect(grouped.totals.clicks, g).toBe(whole.totals.clicks);
    }

    const email = 'buyer-v15@example.com';
    const created = (await admin.post('/api/users').send({ email, role: 'buyer' }).expect(201)).body;
    const buyer = request.agent(env.apiApp);
    await buyer.post('/api/auth/login').send({ email, password: created.temporary_password }).expect(200);
    await buyer.post('/api/me/password').send({ current_password: created.temporary_password, new_password: 'a-long-new-password-1' }).expect(200);
    for (const g of [[], ['campaign_id'], ['offer_id'], ['landing_id'], ['source_id'], ['hour']]) {
      const res = await buyer.post('/api/reports/query').send({ ...range, group_by: g }).expect(200);
      expect(res.text, g.join()).not.toMatch(/revenue|profit|"epc"|"roi"/i);
    }
  });
});
