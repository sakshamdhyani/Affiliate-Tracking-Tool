import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isValidSubid } from '@tracker/core';
import { createTestEnv, seedCampaign, TRACK_HOST } from './helpers.js';
import { viteDistZip } from './zip-builder.js';

describe('campaigns', () => {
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

  it('US-0103: creates a campaign and returns the full tracking link', async () => {
    const { campaign } = await seedCampaign(env, agent, { alias: 'promo1' });
    expect(campaign.tracking_url).toBe(`https://${TRACK_HOST}/promo1`);
    expect(campaign.status).toBe('active');
    const list = (await agent.get('/api/campaigns').expect(200)).body;
    expect(list.items).toHaveLength(1);
  });

  it('rejects a duplicate alias on the same domain, reserved aliases and bad references', async () => {
    const { domainId, offer } = await seedCampaign(env, agent, { alias: 'dup' });
    const base = { name: 'x', domain_id: domainId, offer_id: offer.id };
    await agent.post('/api/campaigns').send({ ...base, alias: 'dup' }).expect(409);
    await agent.post('/api/campaigns').send({ ...base, alias: 'api' }).expect(400);
    await agent.post('/api/campaigns').send({ ...base, alias: 'bad alias!' }).expect(400);
    await agent.post('/api/campaigns').send({ ...base, alias: 'ok1', domain_id: 9999 }).expect(400);
    await agent.post('/api/campaigns').send({ ...base, alias: 'ok2', offer_id: 9999 }).expect(400);
  });

  it('updates a campaign', async () => {
    const { campaign, domainId, offer } = await seedCampaign(env, agent);
    const body = { name: 'Renamed', domain_id: domainId, alias: 'abc', offer_id: offer.id, status: 'paused' };
    const res = await agent.put(`/api/campaigns/${campaign.id}`).send(body).expect(200);
    expect(res.body).toMatchObject({ name: 'Renamed', status: 'paused' });
    await agent.put('/api/campaigns/9999').send({ ...body, alias: 'zz' }).expect(404);
  });
});

describe('click handling', () => {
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

  const hit = (path, headers = {}) => env.click().get(path).set('Host', TRACK_HOST).set(headers);

  it('T-0101 / US-0104: a click answers immediately and stores one row with the real IP', async () => {
    await seedCampaign(env, agent, { alias: 'abc', url: 'https://offer.example.com/' });
    const res = await hit('/abc?click_id=ZZ9&utm_source=fb', {
      'X-Forwarded-For': '203.0.113.7',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Phone',
      Referer: 'https://facebook.com/',
    });
    expect(res.status).toBe(302);

    const { rows } = await env.pool.query(
      'SELECT subid, host(ip) AS ip, user_agent, referrer, params, campaign_id, offer_id FROM clicks',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].ip).toBe('203.0.113.7');
    expect(rows[0].user_agent).toMatch(/Android/);
    expect(rows[0].referrer).toBe('https://facebook.com/');
    expect(rows[0].params).toEqual({ click_id: 'ZZ9', utm_source: 'fb' });
    expect(isValidSubid(rows[0].subid)).toBe(true);

    // The same click shows in the click log API.
    const log = (await agent.get('/api/clicks').expect(200)).body;
    expect(log.items).toHaveLength(1);
    expect(log.items[0]).toMatchObject({ subid: rows[0].subid, ip: '203.0.113.7' });
  });

  it('each visit creates exactly one click with its own subid', async () => {
    await seedCampaign(env, agent, { alias: 'abc' });
    await hit('/abc');
    await hit('/abc');
    const { rows } = await env.pool.query('SELECT subid FROM clicks');
    expect(rows).toHaveLength(2);
    expect(rows[0].subid).not.toBe(rows[1].subid);
  });

  it('redirect offer: 302 to the URL with placeholders filled and URL-encoded', async () => {
    await seedCampaign(env, agent, {
      alias: 'abc',
      url: 'https://offer.example.com/?s={subid}&c={campaign_id}&o={offer_id}&x={x}&raw={_x}&none={nothing}',
    });
    const res = await hit('/abc?x=a%20b%26c');
    expect(res.status).toBe(302);
    const { rows } = await env.pool.query('SELECT subid, campaign_id, offer_id FROM clicks');
    const c = rows[0];
    expect(res.headers.location).toBe(
      `https://offer.example.com/?s=${c.subid}&c=${c.campaign_id}&o=${c.offer_id}&x=a%20b%26c&raw=a%20b&c&none=`,
    );
  });

  it('T-0102 / US-0105: local page contains the real subid, no {subid} left, and a <base> tag', async () => {
    const { offer } = await seedCampaign(env, agent, { type: 'local', alias: 'lp' });
    await agent.post(`/api/offers/${offer.id}/upload`).attach('file', viteDistZip(), 'dist.zip').expect(200);

    const res = await hit('/lp');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { rows } = await env.pool.query('SELECT subid, campaign_id FROM clicks');
    const subid = rows[0].subid;
    expect(subid).toMatch(/^[a-z0-9]{12}$/);
    expect(res.text).toContain(`<input type="hidden" name="subid" value="${subid}">`);
    expect(res.text).toContain(`window.KT={subid:"${subid}",campaign:"${rows[0].campaign_id}",offer:"${offer.id}"}`);
    expect(res.text).not.toContain('{subid}');
    expect(res.text).toContain(`<head><base href="/p/${offer.id}/">`);
  });

  it('T-0103: assets load from /p/:offerId/ and index.html is not served raw', async () => {
    const { offer } = await seedCampaign(env, agent, { type: 'local', alias: 'lp' });
    await agent.post(`/api/offers/${offer.id}/upload`).attach('file', viteDistZip(), 'dist.zip').expect(200);
    const css = await hit(`/p/${offer.id}/assets/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers['cache-control']).toMatch(/max-age=604800/);
    expect(css.text).toBe('body{margin:0}');
    expect((await hit(`/p/${offer.id}/assets/app.js`)).status).toBe(200);
    expect((await hit(`/p/${offer.id}/index.html`)).status).toBe(404);
    expect((await hit(`/p/${offer.id}/`)).status).toBe(404);
    expect((await hit(`/p/${offer.id}/..%2f..%2fetc/passwd`)).status).toBe(404);
    expect((await hit('/p/abc/assets/app.js')).status).toBe(404);
  });

  it('a local offer with no ZIP yet answers 503 and records no click', async () => {
    await seedCampaign(env, agent, { type: 'local', alias: 'empty' });
    const res = await hit('/empty');
    expect(res.status).toBe(503);
    const { rows } = await env.pool.query('SELECT count(*)::int AS n FROM clicks');
    expect(rows[0].n).toBe(0);
  });

  it('T-0112: a paused campaign link answers 404 and records no click', async () => {
    const { campaign, domainId, offer } = await seedCampaign(env, agent, { alias: 'abc' });
    expect((await hit('/abc')).status).toBe(302);
    await agent
      .put(`/api/campaigns/${campaign.id}`)
      .send({ name: campaign.name, domain_id: domainId, alias: 'abc', offer_id: offer.id, status: 'paused' })
      .expect(200);
    expect((await hit('/abc')).status).toBe(404);
    const { rows } = await env.pool.query('SELECT count(*)::int AS n FROM clicks');
    expect(rows[0].n).toBe(1);
  });

  it('unknown alias or unknown host → 404', async () => {
    await seedCampaign(env, agent, { alias: 'abc' });
    expect((await hit('/nope')).status).toBe(404);
    expect((await env.click().get('/abc').set('Host', 'other.test')).status).toBe(404);
  });

  it('click log filters by campaign and date, and paginates 50 per page, newest first', async () => {
    const a = await seedCampaign(env, agent, { alias: 'a1' });
    const b = await seedCampaign(env, agent, { alias: 'b1' });
    for (let i = 0; i < 52; i += 1) await hit('/a1');
    await hit('/b1');
    const all = (await agent.get('/api/clicks').expect(200)).body;
    expect(all.items).toHaveLength(50);
    expect(all.hasMore).toBe(true);
    expect(all.items[0].campaign_id).toBe(b.campaign.id);
    const p2 = (await agent.get('/api/clicks?page=2').expect(200)).body;
    expect(p2.items).toHaveLength(3);
    const onlyB = (await agent.get(`/api/clicks?campaign_id=${b.campaign.id}`).expect(200)).body;
    expect(onlyB.items).toHaveLength(1);
    const future = await agent.get(`/api/clicks?campaign_id=${a.campaign.id}&from=2999-01-01`).expect(200);
    expect(future.body.items).toHaveLength(0);
    await agent.get('/api/clicks?from=yesterday').expect(400);
  });
});
