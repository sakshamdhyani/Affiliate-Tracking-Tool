import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { ADMIN, createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

describe('settings and domains', () => {
  let env;
  let agent;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    agent = await env.loggedInAgent();
  });

  it('shows the postback key and the full postback URL for the CRM', async () => {
    await seedCampaign(env, agent);
    const res = (await agent.get('/api/settings').expect(200)).body;
    expect(res.postback_key).toBe(POSTBACK_KEY);
    expect(res.postback_url).toBe(
      `https://${TRACK_HOST}/${POSTBACK_KEY}/postback?subid={subid}&status={status}&payout={payout}&currency={currency}&tid={tid}`,
    );
    expect(res.admin.email).toBe(ADMIN.email);
    expect(JSON.stringify(res)).not.toMatch(/password/i);
  });

  it('regenerating the key changes it, and the old key stops working', async () => {
    const before = (await agent.get('/api/settings').expect(200)).body.postback_key;
    const after = (await agent.put('/api/settings').send({ regenerate_postback_key: true }).expect(200)).body.postback_key;
    expect(after).toMatch(/^[0-9A-Za-z]{16}$/);
    expect(after).not.toBe(before);
    const res = await env.click().get(`/${before}/postback`).set('Host', TRACK_HOST).query({ subid: 'x', status: 'lead' });
    expect(res.status).toBe(403);
  });

  it('changes the password only with the current password, then the new one logs in', async () => {
    await agent.put('/api/settings').send({ new_password: 'a-brand-new-password' }).expect(400);
    await agent.put('/api/settings').send({ current_password: 'wrong-password!', new_password: 'a-brand-new-password' }).expect(403);
    await agent.put('/api/settings').send({ current_password: ADMIN.password, new_password: 'a-brand-new-password' }).expect(200);
    await request(env.apiApp).post('/api/auth/login').send(ADMIN).expect(401);
    await request(env.apiApp).post('/api/auth/login').send({ email: ADMIN.email, password: 'a-brand-new-password' }).expect(200);
  });

  it('changing the email needs the current password', async () => {
    await agent.put('/api/settings').send({ email: 'new@example.com' }).expect(403);
    const res = await agent.put('/api/settings').send({ email: 'new@example.com', current_password: ADMIN.password }).expect(200);
    expect(res.body.admin.email).toBe('new@example.com');
  });

  it('lists domains', async () => {
    await seedCampaign(env, agent);
    const res = (await agent.get('/api/domains').expect(200)).body;
    expect(res.items.map((d) => d.host)).toEqual([TRACK_HOST]);
  });
});
