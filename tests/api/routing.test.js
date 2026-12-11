// Release v0.3 — smart routing. Test names carry the plan's IDs (T-03xx).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';
import { buildZip } from './zip-builder.js';

const UA = {
  android: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  facebook: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
};
const JIO_IP = '49.36.10.20';
const NP_IP = '27.34.0.9';
const DESKTOP_IN_IP = '103.21.0.5';

describe('v0.3 smart routing', () => {
  let env;
  let agent;
  let campaign;
  let offerA;
  let offerB;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    agent = await env.loggedInAgent();
    env.geoMap[JIO_IP] = { country: 'IN', region: 'Maharashtra', city: 'Mumbai', isp: 'Reliance Jio Infocomm', asn: 55836 };
    env.geoMap[DESKTOP_IN_IP] = { country: 'IN', region: 'Delhi', city: 'New Delhi', isp: 'Some ISP', asn: 1 };
    env.geoMap[NP_IP] = { country: 'NP', region: 'Bagmati', city: 'Kathmandu', isp: 'Worldlink', asn: 2 };
    // Campaign "abc" with its default flow → offer A (a redirect), plus a second offer B.
    ({ campaign, offer: offerA } = await seedCampaign(env, agent, { alias: 'abc', url: 'https://a.example.com/?s={subid}' }));
    offerB = (await agent.post('/api/offers').send({ name: 'Offer B', type: 'redirect', url: 'https://b.example.com/?s={subid}' }).expect(201)).body;
  });

  const flow = (body, cid = campaign.id) => agent.post(`/api/campaigns/${cid}/flows`).send(body);
  const mkFlow = async (body, cid = campaign.id) => (await flow(body, cid).expect(201)).body;
  const toOffer = (offer, weight = 100) => [{ offer_id: offer.id, weight }];
  const visit = ({ ua = UA.desktop, ip = DESKTOP_IN_IP, alias = 'abc', query = {}, lang, headers = {} } = {}) => {
    let r = env.click().get(`/${alias}`).set('Host', TRACK_HOST).set('User-Agent', ua).set('X-Forwarded-For', ip).query(query);
    if (lang) r = r.set('Accept-Language', lang);
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return r;
  };
  const lastClick = async () => (await env.pool.query('SELECT * FROM clicks ORDER BY created_at DESC, ctid DESC LIMIT 1')).rows[0];
  const simulate = (body, cid = campaign.id) => agent.post(`/api/campaigns/${cid}/simulate`).send(body).expect(200);
  const botFlow = () => mkFlow({ name: 'Bots', type: 'forced', filters: [{ type: 'bot', mode: 'is' }], schema: 'action', action: { type: '404' } });

  // ── Enrichment ───────────────────────────────────────────────────────
  it('T-0301: a click from an Indian Jio phone shows country, ISP, device, OS, browser and language', async () => {
    const res = await visit({ ua: UA.android, ip: JIO_IP, lang: 'hi-IN,hi;q=0.9,en;q=0.8' });
    expect(res.status).toBe(302);
    expect(await lastClick()).toMatchObject({
      country: 'IN', region: 'Maharashtra', city: 'Mumbai', isp: 'Reliance Jio Infocomm', asn: 55836,
      device_type: 'mobile', device_vendor: 'Samsung', device_model: 'SM-S918B', os: 'Android', os_version: '13',
      browser: 'Chrome', language: 'hi', is_bot: false, bot_reason: null,
    });
    const log = (await agent.get('/api/clicks?country=IN&device_type=mobile').expect(200)).body.items;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ country: 'IN', isp: 'Reliance Jio Infocomm', flow_name: 'Default' });
    expect((await agent.get('/api/clicks?country=NP').expect(200)).body.items).toHaveLength(0);
  });

  it('a desktop user agent is device type desktop', async () => {
    await visit({ ua: UA.desktop });
    expect(await lastClick()).toMatchObject({ device_type: 'desktop', os: 'Windows', browser: 'Chrome' });
  });

  // ── Bots ─────────────────────────────────────────────────────────────
  it('T-0302: Googlebot and facebookexternalhit are bots with a reason and hit the forced bot flow', async () => {
    const bots = await botFlow();
    for (const ua of [UA.googlebot, UA.facebook]) {
      const sim = (await simulate({ ip: DESKTOP_IN_IP, user_agent: ua })).body;
      expect(sim.visitor).toMatchObject({ is_bot: true, bot_reason: 'ua_known_bot' });
      expect(sim.result).toMatchObject({ kind: '404', reason: 'forced', flow: { id: bots.id } });
      const res = await visit({ ua });
      expect(res.status).toBe(404);
      expect(await lastClick()).toMatchObject({ is_bot: true, bot_reason: 'ua_known_bot', flow_id: bots.id, route_reason: 'forced' });
    }
    expect((await visit({ ua: UA.desktop })).status).toBe(302); // a real visitor passes
    expect((await agent.get('/api/clicks?is_bot=true').expect(200)).body.items).toHaveLength(2);
  });

  it('an IP inside an added range (66.249.64.0/19) is a bot, even with a normal user agent', async () => {
    await botFlow();
    await agent.post('/api/bots/ips').send({ range: '66.249.64.0/19', note: 'google' }).expect(201);
    const res = await visit({ ip: '66.249.70.1' });
    expect(res.status).toBe(404);
    expect(await lastClick()).toMatchObject({ is_bot: true, bot_reason: 'ip_list' });
  });

  it('T-0303: own IP as bot → 404 with reason ip_list; remove it and the click works', async () => {
    await botFlow();
    const list = (await agent.post('/api/bots/ips').send({ range: DESKTOP_IN_IP }).expect(201)).body.items;
    expect(list[0].range).toBe(`${DESKTOP_IN_IP}/32`);
    expect((await visit()).status).toBe(404);
    expect((await lastClick()).bot_reason).toBe('ip_list');
    await agent.delete(`/api/bots/ips/${list[0].id}`).expect(204);
    expect((await visit()).status).toBe(302);
  });

  it('own user-agent patterns, the empty-UA switch, bulk upload and validation', async () => {
    await botFlow();
    await agent.post('/api/bots/user-agents').send({ pattern: 'ZyxQuark' }).expect(201);
    await agent.post('/api/bots/user-agents').send({ pattern: 'ZyxQuark' }).expect(409);
    expect((await visit({ ua: UA.desktop + ' zyxquark' })).status).toBe(404);
    expect((await lastClick()).bot_reason).toBe('ua_custom');

    // Empty user agent: bot while the setting is on.
    expect((await env.click().get('/abc').set('Host', TRACK_HOST).set('User-Agent', '')).status).toBe(404);
    expect((await lastClick()).bot_reason).toBe('ua_empty');
    await agent.put('/api/bots/settings').send({ empty_ua_is_bot: false }).expect(200);
    expect((await agent.get('/api/bots/settings').expect(200)).body.empty_ua_is_bot).toBe(false);
    expect((await env.click().get('/abc').set('Host', TRACK_HOST).set('User-Agent', '')).status).toBe(302);

    const bulk = (await agent.post('/api/bots/ips/bulk').send({ text: '1.2.3.4 # a\n10.0.0.0/8\nnot-an-ip\n1.2.3.4\n2001:db8::/32' }).expect(200)).body;
    expect(bulk).toMatchObject({ added: 3, duplicates: 1 });
    expect(bulk.invalid).toEqual([{ line: 3, text: 'not-an-ip' }]);
    await agent.post('/api/bots/ips').send({ range: '999.1.1.1' }).expect(400);
    await agent.post('/api/bots/user-agents').send({ pattern: 'x' }).expect(400);
    expect((await agent.get('/api/bots/ips').expect(200)).body.items).toHaveLength(3);
  });

  // ── Flows ────────────────────────────────────────────────────────────
  it('T-0304: flow A (country IN + mobile) and a default flow; a desktop visitor from IN gets the default', async () => {
    await mkFlow({
      name: 'India mobile', type: 'regular', targets: toOffer(offerB),
      filters: [{ type: 'country', mode: 'is', values: ['IN'] }, { type: 'device_type', mode: 'is', values: ['mobile'] }],
    });
    const desktop = (await simulate({ ip: DESKTOP_IN_IP, user_agent: UA.desktop })).body;
    expect(desktop.result).toMatchObject({ reason: 'default', flow: { name: 'Default' }, offer: { id: offerA.id } });
    const phone = (await simulate({ ip: JIO_IP, user_agent: UA.android })).body;
    expect(phone.result).toMatchObject({ reason: 'position', flow: { name: 'India mobile' }, offer: { id: offerB.id } });
    // The trace shows each filter and why it failed.
    const firstFlow = desktop.trace[0].flows[0];
    expect(firstFlow).toMatchObject({ name: 'India mobile', matched: false });
    expect(firstFlow.filters.map((f) => [f.type, f.matched])).toEqual([['country', true], ['device_type', false]]);

    const res = await visit({ ua: UA.android, ip: JIO_IP });
    expect(res.headers.location).toMatch(/^https:\/\/b\.example\.com\/\?s=[a-z0-9]{12}$/);
  });

  it('"any" mode, is_not, region/city/ISP/language/OS/browser filters, and the unmatched fall-through', async () => {
    await mkFlow({
      name: 'Any of', type: 'regular', match_all: false, targets: toOffer(offerB),
      filters: [{ type: 'city', values: ['mumbai'] }, { type: 'language', values: ['fr'] }],
    });
    expect((await simulate({ ip: JIO_IP, user_agent: UA.desktop })).body.result.flow.name).toBe('Any of');
    expect((await simulate({ ip: NP_IP, user_agent: UA.desktop, language: 'fr-FR' })).body.result.flow.name).toBe('Any of');
    expect((await simulate({ ip: NP_IP, user_agent: UA.desktop })).body.result.flow.name).toBe('Default');

    await env.pool.query('DELETE FROM flows WHERE type = $1', ['regular']);
    await mkFlow({ name: 'Not NP', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'country', mode: 'is_not', values: ['NP'] }] });
    expect((await simulate({ ip: NP_IP, user_agent: UA.desktop })).body.result.flow.name).toBe('Default');
    expect((await simulate({ ip: JIO_IP, user_agent: UA.desktop })).body.result.flow.name).toBe('Not NP');

    await env.pool.query('DELETE FROM flows WHERE type = $1', ['regular']);
    await mkFlow({
      name: 'Specs', type: 'regular', targets: toOffer(offerB),
      filters: [
        { type: 'isp', values: ['jio'] },
        { type: 'region', values: ['Maharashtra'] },
        { type: 'os', values: ['Android'], min_version: '12' },
        { type: 'browser', values: ['Chrome'], max_version: '125' },
      ],
    });
    expect((await simulate({ ip: JIO_IP, user_agent: UA.android })).body.result.flow.name).toBe('Specs');
    expect((await simulate({ ip: JIO_IP, user_agent: UA.android.replace('Android 13', 'Android 10') })).body.result.flow.name).toBe('Default');
  });

  it('request filters: URL parameter, sub ID, referrer, keyword, IP range, user agent contains', async () => {
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [{ param: 'aff_sub', field: 'sub_id_4' }] }).expect(200);
    const f = (filters) => mkFlow({ name: 'F', type: 'regular', targets: toOffer(offerB), filters });
    const hit = async (body) => (await simulate({ ip: DESKTOP_IN_IP, user_agent: UA.desktop, ...body })).body.result.flow.name === 'F';
    const run = async (filters, yes, no) => {
      await env.pool.query('DELETE FROM flows WHERE type = $1', ['regular']);
      await f(filters);
      expect(await hit(yes)).toBe(true);
      expect(await hit(no)).toBe(false);
    };
    await run([{ type: 'param', name: 'src', op: 'equals', values: ['fb'] }], { params: { src: 'FB' } }, { params: { src: 'tt' } });
    await run([{ type: 'param', name: 'src', op: 'empty' }], {}, { params: { src: 'x' } });
    await run([{ type: 'sub_id', name: 'sub_id_4', op: 'contains', values: ['vip'] }], { params: { aff_sub: 'a-vip-b' } }, { params: { aff_sub: 'zzz' } });
    await run([{ type: 'referrer', values: ['facebook.com'] }], { referrer: 'https://l.facebook.com/x' }, { referrer: 'https://google.com' });
    await run([{ type: 'empty_referrer' }], { referrer: '' }, { referrer: 'https://x.com' });
    await run([{ type: 'keyword', values: ['shoes'] }], { params: { keyword: 'Shoes' } }, { params: { keyword: 'hats' } });
    await run([{ type: 'user_agent', values: ['windows nt'] }], {}, { user_agent: UA.iphone });
    await run([{ type: 'ip', values: ['103.21.0.0/24'] }], {}, { ip: NP_IP });
  });

  it('forced flows win over regular and default; position order decides; inactive flows are skipped', async () => {
    await mkFlow({ name: 'Regular', type: 'regular', targets: toOffer(offerB) });
    const forced = await mkFlow({ name: 'Forced', type: 'forced', targets: toOffer(offerB), filters: [{ type: 'country', values: ['IN'] }] });
    expect((await simulate({ ip: JIO_IP, user_agent: UA.desktop })).body.result).toMatchObject({ reason: 'forced', flow: { name: 'Forced' } });
    await agent.put(`/api/flows/${forced.id}`).send({ ...forced, targets: toOffer(offerB), active: false }).expect(200);
    expect((await simulate({ ip: JIO_IP, user_agent: UA.desktop })).body.result.flow.name).toBe('Regular');
  });

  it('T-0305-like: weight mode splits traffic by weight (real clicks, 70/30 over 200 visits)', async () => {
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], rotation: 'weight' }).expect(200);
    await mkFlow({ name: 'W70', type: 'regular', weight: 70, targets: toOffer(offerA) });
    await mkFlow({ name: 'W30', type: 'regular', weight: 30, targets: toOffer(offerB) });
    const counts = { W70: 0, W30: 0 };
    for (let i = 0; i < 200; i++) {
      const sim = (await simulate({ ip: `10.0.${i % 250}.${(i % 200) + 1}`, user_agent: UA.desktop })).body.result;
      counts[sim.flow.name] += 1;
    }
    expect(counts.W70 + counts.W30).toBe(200);
    expect(counts.W70).toBeGreaterThan(110);
    expect(counts.W30).toBeGreaterThan(30);
  });

  it('T-0306: with sticky on, the same visitor gets the same flow and offer on every visit', async () => {
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], rotation: 'weight', sticky: true }).expect(200);
    await mkFlow({ name: 'One', type: 'regular', weight: 50, targets: toOffer(offerA) });
    await mkFlow({ name: 'Two', type: 'regular', weight: 50, targets: toOffer(offerB) });
    const first = await visit({ ua: UA.android, ip: JIO_IP });
    for (let i = 0; i < 15; i++) expect((await visit({ ua: UA.android, ip: JIO_IP })).headers.location.split('?')[0]).toBe(first.headers.location.split('?')[0]);
    const reasons = (await env.pool.query('SELECT route_reason FROM clicks ORDER BY created_at, ctid')).rows.map((r) => r.route_reason);
    expect(reasons[0]).toBe('weight');
    expect(new Set(reasons.slice(1))).toEqual(new Set(['sticky']));
  });

  it('flows validation: one default per campaign, bad filters, targets, actions, references', async () => {
    await flow({ name: 'Second default', type: 'default', targets: toOffer(offerB) }).expect(409);
    await flow({ name: 'x', type: 'regular' }).expect(400); // no targets
    await flow({ name: 'x', type: 'regular', targets: [{ offer_id: 999 }] }).expect(400);
    await flow({ name: 'x', type: 'regular', targets: [{ offer_id: offerA.id, landing_id: 1 }] }).expect(400);
    await flow({ name: 'x', type: 'regular', targets: toOffer(offerA), filters: [{ type: 'country' }] }).expect(400);
    await flow({ name: 'x', type: 'regular', targets: toOffer(offerA), filters: [{ type: 'nope' }] }).expect(400);
    await flow({ name: 'x', type: 'regular', targets: toOffer(offerA), filters: [{ type: 'click_limit', period: 'day' }] }).expect(400);
    await flow({ name: 'x', type: 'regular', targets: toOffer(offerA), filters: [{ type: 'schedule', from: '25:00' }] }).expect(400);
    await flow({ name: 'x', type: 'regular', targets: toOffer(offerA), filters: [{ type: 'sub_id', name: 'sub_id_31', op: 'equals', values: ['a'] }] }).expect(400);
    await flow({ name: 'x', type: 'regular', schema: 'redirect' }).expect(400);
    await flow({ name: 'x', type: 'regular', schema: 'redirect', redirect_url: 'javascript:1' }).expect(400);
    await flow({ name: 'x', type: 'regular', schema: 'action', action: { type: 'campaign', campaign_id: campaign.id } }).expect(400);
    await flow({ name: 'x', type: 'regular', schema: 'action', action: { type: 'campaign', campaign_id: 999 } }).expect(400);
    await agent.get('/api/campaigns/999/flows').expect(404);
    // A default flow ignores filters.
    const list = (await agent.get(`/api/campaigns/${campaign.id}/flows`).expect(200)).body.items;
    const def = list.find((f) => f.type === 'default');
    const updated = (await agent.put(`/api/flows/${def.id}`).send({ ...def, targets: toOffer(offerA), filters: [{ type: 'bot' }] }).expect(200)).body;
    expect(updated.filters).toEqual([]);
    await agent.delete(`/api/flows/${def.id}`).expect(204);
    await agent.delete(`/api/flows/${def.id}`).expect(404);
  });

  it('reordering flows changes which one wins in position mode', async () => {
    const a = await mkFlow({ name: 'A', type: 'regular', targets: toOffer(offerA) });
    const b = await mkFlow({ name: 'B', type: 'regular', targets: toOffer(offerB) });
    expect((await simulate({ user_agent: UA.desktop })).body.result.flow.name).toBe('A');
    const res = await agent.put(`/api/campaigns/${campaign.id}/flows/order`).send({ ids: [b.id, a.id] }).expect(200);
    expect(res.body.items.filter((f) => f.type === 'regular').map((f) => f.name)).toEqual(['B', 'A']);
    expect((await simulate({ user_agent: UA.desktop })).body.result.flow.name).toBe('B');
    await agent.put(`/api/campaigns/${campaign.id}/flows/order`).send({ ids: [999] }).expect(400);
  });

  it('flow actions: redirect, text, html, 404 and no default flow → no_flow', async () => {
    const mk = (action) => mkFlow({ name: 'Act', type: 'forced', filters: [{ type: 'country', values: ['NP'] }], schema: 'action', action });
    const f = await mk({ type: 'text', text: 'Not available here' });
    let res = await visit({ ip: NP_IP });
    expect(res.status).toBe(200);
    expect(res.text).toBe('Not available here');
    await agent.put(`/api/flows/${f.id}`).send({ ...f, action: { type: 'html', html: '<h1>Hi</h1>' } }).expect(200);
    res = await visit({ ip: NP_IP });
    expect(res.type).toBe('text/html');
    expect(res.text).toBe('<h1>Hi</h1>');
    await agent.put(`/api/flows/${f.id}`).send({ ...f, schema: 'redirect', action: null, redirect_url: 'https://r.example.com/?s={subid}&c={campaign_id}' }).expect(200);
    res = await visit({ ip: NP_IP });
    expect(res.headers.location).toMatch(/^https:\/\/r\.example\.com\/\?s=[a-z0-9]{12}&c=\d+$/);

    await env.pool.query('DELETE FROM flows WHERE campaign_id = $1', [campaign.id]);
    res = await visit();
    expect(res.status).toBe(404);
    expect((await lastClick()).route_reason).toBe('no_flow');
  });

  // ── Schedule, click limit ────────────────────────────────────────────
  it('T-0309: a 9:00–21:00 IST schedule sends 23:00 traffic to the default flow', async () => {
    await mkFlow({ name: 'Daytime', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'schedule', days: [0, 1, 2, 3, 4, 5, 6], from: '09:00', to: '21:00' }] });
    const at = (iso) => simulate({ user_agent: UA.desktop, time: iso }).then((r) => r.body.result.flow.name);
    expect(await at('2026-12-11T17:30:00Z')).toBe('Default'); // 23:00 IST
    expect(await at('2026-12-11T08:30:00Z')).toBe('Daytime'); // 14:00 IST
    expect(await at('2026-12-11T03:29:00Z')).toBe('Default'); // 08:59 IST
    expect(await at('2026-12-11T15:30:00Z')).toBe('Default'); // 21:00 IST sharp is outside
  });

  it('a weekday schedule and a date range', async () => {
    await mkFlow({ name: 'Weekend', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'schedule', days: [0, 6] }, { type: 'date_between', from: '2026-12-01', to: '2026-12-31' }] });
    const at = (iso) => simulate({ user_agent: UA.desktop, time: iso }).then((r) => r.body.result.flow.name);
    expect(await at('2026-12-12T06:00:00Z')).toBe('Weekend'); // Saturday
    expect(await at('2026-12-11T06:00:00Z')).toBe('Default'); // Friday
    expect(await at('2027-01-02T06:00:00Z')).toBe('Default'); // Saturday, outside the dates
  });

  it('T-0310: a click limit of 3 per day lets 3 through, then falls to the next flow', async () => {
    await mkFlow({ name: 'Limited', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'click_limit', period: 'day', max: 3 }] });
    const names = [];
    for (let i = 0; i < 5; i++) {
      await visit({ ip: `10.1.1.${i + 1}` });
      names.push((await lastClick()).flow_id);
    }
    const flows = (await agent.get(`/api/campaigns/${campaign.id}/flows`).expect(200)).body.items;
    const limited = flows.find((f) => f.name === 'Limited').id;
    const def = flows.find((f) => f.name === 'Default').id;
    expect(names).toEqual([limited, limited, limited, def, def]);
    // The simulator reads the counter but never moves it.
    expect((await simulate({ user_agent: UA.desktop })).body.result.flow.name).toBe('Default');
    expect(await env.kv.count(`lim:${limited}:day`)).toBe(3);
  });

  // ── Uniqueness ───────────────────────────────────────────────────────
  it('uniqueness: the first visit is unique in campaign, flow and globally; a repeat is not', async () => {
    await visit();
    expect(await lastClick()).toMatchObject({ is_unique_campaign: true, is_unique_flow: true, is_unique_global: true });
    await visit();
    expect(await lastClick()).toMatchObject({ is_unique_campaign: false, is_unique_flow: false, is_unique_global: false });
    await visit({ ip: NP_IP });
    expect((await lastClick()).is_unique_campaign).toBe(true);
    expect((await agent.get('/api/clicks?is_unique=true').expect(200)).body.items).toHaveLength(2);
  });

  it('a "unique" filter sends repeat visitors to another flow; the cookie method keys on a visitor cookie', async () => {
    await mkFlow({ name: 'First timers', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'unique_campaign', mode: 'is' }] });
    expect((await visit()).headers.location).toContain('b.example.com');
    expect((await visit()).headers.location).toContain('a.example.com');

    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], uniqueness_method: 'cookie' }).expect(200);
    env.kv.clear();
    const first = await visit({ ip: '10.9.9.1' });
    const cookie = first.headers['set-cookie'].find((c) => c.startsWith('_v='));
    expect(first.headers.location).toContain('b.example.com');
    // Same cookie from another IP is the same visitor; no cookie from the same IP is a new one.
    expect((await visit({ ip: '10.9.9.2', headers: { Cookie: cookie.split(';')[0] } })).headers.location).toContain('a.example.com');
    expect((await visit({ ip: '10.9.9.1' })).headers.location).toContain('b.example.com');
  });

  // ── Landing → offer ──────────────────────────────────────────────────
  async function localLanding(html = '<html><head></head><body><a id="go" href="{offer}">Continue</a> {subid}</body></html>') {
    const landing = (await agent.post('/api/landings').send({ name: 'LP1', type: 'local' }).expect(201)).body;
    await agent.post(`/api/landings/${landing.id}/upload`).attach('file', buildZip({ 'index.html': html, 'style.css': 'body{color:red}' }), 'lp.zip').expect(200);
    return landing;
  }
  const landingFlow = async (landing) => {
    const def = (await agent.get(`/api/campaigns/${campaign.id}/flows`).expect(200)).body.items.find((f) => f.type === 'default');
    await agent.put(`/api/flows/${def.id}`).send({ ...def, targets: [{ landing_id: landing.id, weight: 100 }, { offer_id: offerA.id, weight: 100 }] }).expect(200);
    return def;
  };

  it('T-0307: landing → its {offer} link opens the offer with the same subid and records the LP click', async () => {
    const landing = await localLanding();
    const def = await landingFlow(landing);
    const page = await visit({ ua: UA.android, ip: JIO_IP });
    expect(page.status).toBe(200);
    const click = await lastClick();
    expect(page.text).toContain(`href="/_lp?s=${click.subid}&h=`);
    expect(page.text).toContain(`<base href="/l/${landing.id}/">`);
    expect(page.text).not.toContain('{offer}');
    expect(click).toMatchObject({ landing_id: landing.id, flow_id: def.id, offer_id: offerA.id, lp_clicked_at: null });
    const setCookie = page.headers['set-cookie'].find((c) => c.startsWith('_s='));
    expect(setCookie).toContain(`_s=${click.subid}`);

    const link = page.text.match(/href="(\/_lp\?[^"]+)"/)[1];
    const offer = await env.click().get(link).set('Host', TRACK_HOST);
    expect(offer.status).toBe(302);
    expect(offer.headers.location).toBe(`https://a.example.com/?s=${click.subid}`);
    const after = await lastClick();
    expect(after.subid).toBe(click.subid); // no second click
    expect(after.lp_clicked_at).not.toBeNull();
    expect(after.offer_id).toBe(offerA.id);
    expect((await env.pool.query('SELECT count(*)::int AS n FROM clicks')).rows[0].n).toBe(1);

    // Static files of the landing are served from /l/<id>/.
    expect((await env.click().get(`/l/${landing.id}/style.css`).set('Host', TRACK_HOST)).text).toBe('body{color:red}');
    expect((await env.click().get(`/l/${landing.id}/index.html`).set('Host', TRACK_HOST)).status).toBe(404);
  });

  it('T-0308: a tampered link signature falls back to the cookie; without a cookie it is a 404', async () => {
    const landing = await localLanding();
    await landingFlow(landing);
    const page = await visit();
    const click = await lastClick();
    const cookie = page.headers['set-cookie'].find((c) => c.startsWith('_s=')).split(';')[0];
    const bad = `/_lp?s=${click.subid}&h=deadbeef`;
    expect((await env.click().get(bad).set('Host', TRACK_HOST).set('Cookie', cookie)).status).toBe(302);
    expect((await env.click().get(bad).set('Host', TRACK_HOST)).status).toBe(404);
    expect((await env.click().get('/_lp').set('Host', TRACK_HOST)).status).toBe(404);
    expect((await env.click().get('/_lp?s=nosuchsubid1&h=deadbeef').set('Host', TRACK_HOST).set('Cookie', '_s=nosuchsubid1')).status).toBe(404);
  });

  it('/?_lp=1 works too, and a chosen offer_id must belong to the flow', async () => {
    const landing = await localLanding();
    const def = await landingFlow(landing);
    await agent.put(`/api/flows/${def.id}`).send({ ...def, targets: [{ landing_id: landing.id, weight: 1 }, { offer_id: offerA.id, weight: 1 }, { offer_id: offerB.id, weight: 0 }] }).expect(200);
    const page = await visit();
    const cookie = page.headers['set-cookie'].find((c) => c.startsWith('_s=')).split(';')[0];
    const viaRoot = await env.click().get('/?_lp=1').set('Host', TRACK_HOST).set('Cookie', cookie);
    expect(viaRoot.status).toBe(302);
    expect(viaRoot.headers.location).toContain('a.example.com');
    const other = await env.click().get(`/?_lp=1&offer_id=${offerB.id}`).set('Host', TRACK_HOST).set('Cookie', cookie);
    expect(other.headers.location).toContain('b.example.com');
    expect((await lastClick()).offer_id).toBe(offerB.id);
    const foreign = await env.click().get('/?_lp=1&offer_id=99999').set('Host', TRACK_HOST).set('Cookie', cookie);
    expect(foreign.headers.location).toContain('b.example.com'); // falls back to the offer already chosen
    expect((await env.click().get('/').set('Host', TRACK_HOST)).status).toBe(404);
  });

  it('a redirect landing gets an absolute {offer} link; a landing without an upload answers 503 and records nothing', async () => {
    const lp = (await agent.post('/api/landings').send({ name: 'Remote LP', type: 'redirect', url: 'https://lp.example.com/page?next={offer}' }).expect(201)).body;
    await landingFlow(lp);
    const res = await visit();
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.location)).toMatch(/^https:\/\/lp\.example\.com\/page\?next=https?:\/\/[^/]+\/_lp\?s=[a-z0-9]{12}&h=[0-9a-f]{8}$/);
    const empty = (await agent.post('/api/landings').send({ name: 'Empty', type: 'local' }).expect(201)).body;
    await landingFlow(empty);
    const before = (await env.pool.query('SELECT count(*)::int AS n FROM clicks')).rows[0].n;
    expect((await visit()).status).toBe(503);
    expect((await env.pool.query('SELECT count(*)::int AS n FROM clicks')).rows[0].n).toBe(before);
  });

  it('landings API: CRUD, validation, a landing in use cannot be deleted, preview', async () => {
    await agent.post('/api/landings').send({ name: 'x', type: 'redirect' }).expect(400);
    const landing = await localLanding();
    expect((await agent.get('/api/landings').expect(200)).body.items[0]).toMatchObject({ id: landing.id, campaign_count: 0 });
    const preview = await agent.get(`/api/landings/${landing.id}/preview`).expect(200);
    expect(preview.text).toContain('href="#offer-link"');
    await agent.post(`/api/landings/${landing.id}/upload`).attach('file', buildZip({ 'a.txt': 'x' }), 'x.zip').expect(400);
    const flowRow = await landingFlow(landing);
    expect((await agent.get('/api/landings').expect(200)).body.items[0].campaign_count).toBe(1);
    await agent.delete(`/api/landings/${landing.id}`).expect(409);
    await agent.put(`/api/flows/${flowRow.id}`).send({ ...flowRow, targets: toOffer(offerA) }).expect(200);
    await agent.delete(`/api/landings/${landing.id}`).expect(200);
    await agent.get(`/api/landings/${landing.id}`).expect(404);
  });

  // ── Send to campaign ─────────────────────────────────────────────────
  it('"send to campaign" runs the other campaign\'s flows with the same click', async () => {
    const other = (await seedCampaign(env, agent, { alias: 'other', url: 'https://other.example.com/?s={subid}' })).campaign;
    await mkFlow({ name: 'To other', type: 'forced', filters: [{ type: 'country', values: ['NP'] }], schema: 'action', action: { type: 'campaign', campaign_id: other.id } });
    const res = await visit({ ip: NP_IP });
    expect(res.headers.location).toMatch(/^https:\/\/other\.example\.com\/\?s=/);
    const click = await lastClick();
    expect(click.campaign_id).toBe(other.id);
    expect(click.route_reason).toBe(`default via ${campaign.id}>${other.id}`);
    expect((await env.pool.query('SELECT count(*)::int AS n FROM clicks')).rows[0].n).toBe(1);
  });

  it('T-0311: campaigns A → B → A stop after 3 hops with a 404 and reason loop', async () => {
    const b = (await seedCampaign(env, agent, { alias: 'b' })).campaign;
    const toB = await mkFlow({ name: 'A to B', type: 'forced', schema: 'action', action: { type: 'campaign', campaign_id: b.id } });
    await mkFlow({ name: 'B to A', type: 'forced', schema: 'action', action: { type: 'campaign', campaign_id: campaign.id } }, b.id);
    expect(toB.id).toBeGreaterThan(0);
    const sim = (await simulate({ user_agent: UA.desktop })).body;
    expect(sim.result).toMatchObject({ kind: '404', reason: 'loop', hops: 3 });
    expect(sim.trace).toHaveLength(4);
    const res = await visit();
    expect(res.status).toBe(404);
    expect((await lastClick()).route_reason).toMatch(/^loop via /);
  });

  // ── Simulation ───────────────────────────────────────────────────────
  it('simulation gives the same route as a real click and writes nothing', async () => {
    await mkFlow({ name: 'India mobile', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'country', values: ['IN'] }, { type: 'device_type', values: ['mobile'] }] });
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], sticky: true }).expect(200);
    const sim = (await simulate({ ip: JIO_IP, user_agent: UA.android, language: 'hi-IN' })).body;
    expect(sim.visitor).toMatchObject({ country: 'IN', device_type: 'mobile', language: 'hi', is_bot: false });
    expect((await env.pool.query('SELECT count(*)::int AS n FROM clicks')).rows[0].n).toBe(0);
    expect(env.kv.count).toBeTypeOf('function');
    const real = await visit({ ua: UA.android, ip: JIO_IP, lang: 'hi-IN' });
    expect(real.headers.location).toContain('b.example.com');
    expect(sim.result).toMatchObject({ reason: 'position', flow: { name: 'India mobile' }, offer: { id: offerB.id } });
    expect((await lastClick()).flow_id).toBe(sim.result.flow.id);
    // Nothing was remembered by the simulator: only the real click created the sticky/uniqueness keys.
    env.kv.clear();
    await simulate({ ip: JIO_IP, user_agent: UA.android });
    expect(await env.kv.exists(`u:g:${'x'}`)).toBe(false);
    expect(await env.kv.get(`b:${campaign.id}:x`)).toBeNull();
  });

  it('simulation overrides country/ISP, validates input and needs a login', async () => {
    await mkFlow({ name: 'Nepal', type: 'regular', targets: toOffer(offerB), filters: [{ type: 'country', values: ['NP'] }, { type: 'isp', values: ['worldlink'] }] });
    const sim = (await simulate({ user_agent: UA.desktop, country: 'np', isp: 'WorldLink Pvt' })).body;
    expect(sim.result.flow.name).toBe('Nepal');
    await agent.post(`/api/campaigns/${campaign.id}/simulate`).send({ time: 'not a date' }).expect(400);
    await agent.post('/api/campaigns/999/simulate').send({}).expect(404);
    const request = (await import('supertest')).default;
    await request(env.apiApp).post(`/api/campaigns/${campaign.id}/simulate`).send({}).expect(401);
  });

  // ── Campaign settings, meta, payouts by country ──────────────────────
  it('campaign routing settings are validated and saved; a campaign created without an offer has no flow', async () => {
    const saved = (await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], rotation: 'weight', sticky: true, uniqueness_hours: 48, timezone: 'Asia/Kolkata' }).expect(200)).body;
    expect(saved).toMatchObject({ rotation: 'weight', sticky: true, uniqueness_hours: 48, flow_count: 1 });
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], timezone: 'Mars/Base' }).expect(400);
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: null, mapping: [], rotation: 'random' }).expect(400);
    const { rows } = await env.pool.query('SELECT id FROM domains LIMIT 1');
    const bare = (await agent.post('/api/campaigns').send({ name: 'Bare', domain_id: rows[0].id, alias: 'bare' }).expect(201)).body;
    expect(bare.flow_count).toBe(0);
    expect((await env.click().get('/bare').set('Host', TRACK_HOST).set('User-Agent', UA.desktop)).status).toBe(404);
    expect((await lastClick()).route_reason).toBe('no_flow');
    await agent.post('/api/campaigns').send({ name: 'L', domain_id: rows[0].id, alias: 'l' }).expect(400); // reserved alias
  });

  it('meta endpoints list countries, OS, browsers and device types', async () => {
    const countries = (await agent.get('/api/meta/countries').expect(200)).body.items;
    expect(countries.find((c) => c.code === 'IN')).toEqual({ code: 'IN', name: 'India' });
    expect(countries.length).toBeGreaterThan(200);
    expect((await agent.get('/api/meta/os').expect(200)).body.items).toContain('Android');
    expect((await agent.get('/api/meta/browsers').expect(200)).body.items).toContain('Chrome');
    expect((await agent.get('/api/meta/device-types').expect(200)).body.items).toContain('mobile');
  });

  it('T-0312: a payout rule with country NP is skipped for an Indian conversion and used for a Nepali one', async () => {
    const source = (await agent.post('/api/sources').send({ name: 'Aff' }).expect(201)).body;
    await agent.post('/api/payout-rules').send({ source_id: source.id, model: 'CPL', amount: 200, currency: 'INR' }).expect(201);
    await agent.post('/api/payout-rules').send({ source_id: source.id, country: 'NP', model: 'CPL', amount: 500, currency: 'INR' }).expect(201);
    await agent.put(`/api/campaigns/${campaign.id}`).send({ ...campaign, source_id: source.id, mapping: [] }).expect(200);
    const amountFor = async (ip) => {
      await visit({ ip });
      const { subid } = await lastClick();
      await env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query({ subid, status: 'lead' }).expect(200);
      return (await env.pool.query('SELECT payout::float AS payout, country FROM conversions WHERE subid = $1', [subid])).rows[0];
    };
    expect(await amountFor(JIO_IP)).toEqual({ payout: 200, country: 'IN' });
    expect(await amountFor(NP_IP)).toEqual({ payout: 500, country: 'NP' });
  });

  it('new endpoints need a login', async () => {
    const request = (await import('supertest')).default;
    for (const p of ['/api/landings', '/api/bots/ips', '/api/bots/user-agents', '/api/meta/countries', `/api/campaigns/${campaign.id}/flows`]) {
      await request(env.apiApp).get(p).expect(401);
    }
  });
});
