// Bugs found in review after v0.3.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

describe('regressions', () => {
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

  const get = (path) => env.click().get(path).set('Host', TRACK_HOST).set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/130');
  const postbackFor = async (subid) =>
    env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status: 'lead' }).expect(200);
  const lastSubid = async () => (await env.pool.query('SELECT subid FROM clicks ORDER BY created_at DESC LIMIT 1')).rows[0].subid;
  const addPostback = (campaignId) =>
    agent
      .post(`/api/campaigns/${campaignId}/postbacks`)
      .send({ url: 'https://hook.example.com/?c={campaign_name}&o={offer_name}&id={offer_id}', method: 'GET', statuses: ['lead'] })
      .expect(201);

  it('a cookie with a stray "%" does not break the click', async () => {
    await seedCampaign(env, agent);
    const res = await get('/abc').set('Cookie', 'promo=50%; _v=%E0%A4%A');
    expect(res.status).toBe(302);
  });

  it('a non-hex signature on the landing link is a 404, not a server error', async () => {
    const res = await get(`/_lp?s=abcdefabcdef&h=${encodeURIComponent('éééééééé')}`);
    expect(res.status).toBe(404);
  });

  it('{offer_name} is the offer the flow chose, not the campaign\'s first offer', async () => {
    const { campaign } = await seedCampaign(env, agent);
    const other = (await agent.post('/api/offers').send({ name: 'Second', type: 'redirect', url: 'https://b.example.com/' }).expect(201)).body;
    await agent
      .post(`/api/campaigns/${campaign.id}/flows`)
      .send({ name: 'All to second', type: 'forced', filters: [], schema: 'targets', targets: [{ offer_id: other.id, weight: 100 }] })
      .expect(201);
    await addPostback(campaign.id);
    await get('/abc').expect(302);
    await postbackFor(await lastSubid());
    expect(env.queue.jobs.map((j) => j.data.url)).toEqual([`https://hook.example.com/?c=Campaign%20abc&o=Second&id=${other.id}`]);
  });

  it('names are filled for a campaign created without a first offer', async () => {
    const { domainId, offer } = await seedCampaign(env, agent);
    const bare = (await agent.post('/api/campaigns').send({ name: 'Bare', domain_id: domainId, alias: 'bare' }).expect(201)).body;
    await agent
      .post(`/api/campaigns/${bare.id}/flows`)
      .send({ name: 'Default', type: 'default', schema: 'targets', targets: [{ offer_id: offer.id, weight: 100 }] })
      .expect(201);
    await addPostback(bare.id);
    await get('/bare').expect(302);
    await postbackFor(await lastSubid());
    expect(env.queue.jobs.map((j) => j.data.url)).toEqual([`https://hook.example.com/?c=Bare&o=Offer%20abc&id=${offer.id}`]);
  });
});
