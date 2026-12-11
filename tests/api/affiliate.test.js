// Release v0.2 — affiliate-ready. Test names carry the plan's IDs (T-02xx).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const HOOK = 'https://hook.example.com/cb';
const AFF_URL = `${HOOK}?clickid={external_id}&status={status}&payout={payout}`;
const ALL = ['lead', 'sale', 'rejected', 'trash'];

describe('v0.2 affiliate-ready', () => {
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

  /** Source + CPL/CPA rule + campaign. Returns ids. */
  async function setup({ model = 'CPL', amount = 200, alias = 'abc', statuses = ALL, url = AFF_URL, campaignMapping = [] } = {}) {
    const source = (
      await agent
        .post('/api/sources')
        .send({
          name: 'Test Aff',
          mapping: [
            { param: 'click_id', field: 'external_id' },
            { param: 'aff_sub', field: 'sub_id_2' },
          ],
          postback_url: url,
          postback_statuses: statuses,
        })
        .expect(201)
    ).body;
    const rule = (
      await agent.post('/api/payout-rules').send({ source_id: source.id, model, amount, currency: 'INR' }).expect(201)
    ).body;
    const { campaign, offer } = await seedCampaign(env, agent, { alias, sourceId: source.id, mapping: campaignMapping });
    return { source, rule, campaign, offer };
  }

  const click = async (alias = 'abc', query = {}) => {
    await env.click().get(`/${alias}`).set('Host', TRACK_HOST).query(query);
    const { rows } = await env.pool.query('SELECT subid FROM clicks ORDER BY created_at DESC, ctid DESC LIMIT 1');
    return rows[0].subid;
  };
  const pb = (query) => env.click().get(`/${POSTBACK_KEY}/postback`).set('Host', TRACK_HOST).query(query);
  const conv = async (subid, tid = '') =>
    (
      await env.pool.query(
        `SELECT id, status, revenue::float AS revenue, payout::float AS payout, payout_currency, payout_model, payable, external_id, source_id
           FROM conversions WHERE subid = $1 AND tid = $2`,
        [subid, tid],
      )
    ).rows[0];
  const jobUrls = () => env.queue.jobs.map((j) => j.data.url);

  // ── Parameter mapping ────────────────────────────────────────────────
  it('T-0201: click_id=TEST123 is stored as external_id; mapped sub ID, UTM and extra_params land in the right place', async () => {
    await setup();
    const subid = await click('abc', { click_id: 'TEST123', aff_sub: 'xyz', utm_campaign: 'c1', placement: 'reels' });
    const { rows } = await env.pool.query('SELECT external_id, sub_id_2, utm_campaign, extra_params, source_id FROM clicks WHERE subid = $1', [subid]);
    expect(rows[0]).toMatchObject({ external_id: 'TEST123', sub_id_2: 'xyz', utm_campaign: 'c1', extra_params: { placement: 'reels' } });
    expect(rows[0].source_id).toBeTruthy();

    const log = (await agent.get('/api/clicks').expect(200)).body.items[0];
    expect(log.fields).toMatchObject({ external_id: 'TEST123', sub_id_2: 'xyz', utm_campaign: 'c1' });
    expect(log.extra_params).toEqual({ placement: 'reels' });
    expect(log.source_name).toBe('Test Aff');
  });

  it('a campaign mapping overrides the source mapping for the same parameter', async () => {
    await setup({ campaignMapping: [{ param: 'click_id', field: 'sub_id_9' }] });
    const subid = await click('abc', { click_id: 'AA' });
    const { rows } = await env.pool.query('SELECT external_id, sub_id_9 FROM clicks WHERE subid = $1', [subid]);
    expect(rows[0]).toMatchObject({ external_id: null, sub_id_9: 'AA' });
  });

  it('trims values and cuts them at 255 characters', async () => {
    await setup();
    const subid = await click('abc', { click_id: `  ${'x'.repeat(400)}  ` });
    const { rows } = await env.pool.query('SELECT external_id FROM clicks WHERE subid = $1', [subid]);
    expect(rows[0].external_id).toBe('x'.repeat(255));
  });

  it('T-0212: click_id={clickid} (raw macro) stores an empty external_id and is flagged', async () => {
    await setup();
    const subid = await click('abc', { click_id: '{clickid}' });
    const { rows } = await env.pool.query('SELECT external_id, unresolved_params FROM clicks WHERE subid = $1', [subid]);
    expect(rows[0]).toEqual({ external_id: null, unresolved_params: ['click_id'] });
    expect((await agent.get('/api/clicks').expect(200)).body.items[0].unresolved_params).toEqual(['click_id']);
  });

  it('placeholders in the offer URL use the full list (external_id, campaign_name, source_name, date)', async () => {
    const { source } = await setup();
    const { rows: d } = await env.pool.query('SELECT id FROM domains LIMIT 1');
    const offer = (await agent.post('/api/offers').send({
      name: 'O2', type: 'redirect',
      url: 'https://o.example.com/?e={external_id}&c={campaign_name}&s={source_name}&y={date:Y}&p={placement}&n={offer_name}',
    }).expect(201)).body;
    await agent.post('/api/campaigns').send({ name: 'Camp 2', domain_id: d[0].id, alias: 'two', offer_id: offer.id, source_id: source.id }).expect(201);
    const res = await env.click().get('/two').set('Host', TRACK_HOST).query({ click_id: 'Q 1', placement: 'reels' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`https://o.example.com/?e=Q%201&c=Camp%202&s=Test%20Aff&y=${new Date().getUTCFullYear()}&p=reels&n=O2`);
  });

  // ── Statuses and transitions ─────────────────────────────────────────
  it('T-0202: lead sends the affiliate their own click ID, the status and the CPL payout', async () => {
    await setup({ model: 'CPL', amount: 200 });
    const subid = await click('abc', { click_id: 'TEST123' });
    await pb({ subid, status: 'lead' }).expect(200);
    expect(jobUrls()).toEqual([`${HOOK}?clickid=TEST123&status=lead&payout=200`]);
    expect(await conv(subid)).toMatchObject({ status: 'lead', payout: 200, payout_model: 'CPL', payable: true, external_id: 'TEST123' });
  });

  it('T-0203: lead then sale sends a second postback and the conversion is a sale', async () => {
    await setup();
    const subid = await click('abc', { click_id: 'TEST123' });
    await pb({ subid, status: 'lead' });
    await pb({ subid, status: 'sale', payout: '900', currency: 'inr' }).expect(200);
    expect(jobUrls()).toEqual([
      `${HOOK}?clickid=TEST123&status=lead&payout=200`,
      `${HOOK}?clickid=TEST123&status=sale&payout=200`,
    ]);
    expect(await conv(subid)).toMatchObject({ status: 'sale', revenue: 900, payable: true });
  });

  it('T-0204: a lead after a sale is refused, logged, and nothing is sent', async () => {
    await setup();
    const subid = await click('abc', { click_id: 'T' });
    await pb({ subid, status: 'lead' });
    await pb({ subid, status: 'sale' });
    env.queue.jobs.length = 0;
    const res = await pb({ subid, status: 'lead' });
    expect(res.status).toBe(409);
    expect(env.queue.jobs).toHaveLength(0);
    const last = (await env.pool.query('SELECT outcome, error FROM postback_in_log ORDER BY id DESC LIMIT 1')).rows[0];
    expect(last).toEqual({ outcome: 'error', error: 'status change not allowed (sale → lead)' });
  });

  it('the same status twice is a duplicate and is never sent twice', async () => {
    await setup();
    const subid = await click('abc', { click_id: 'T' });
    await pb({ subid, status: 'lead' });
    await pb({ subid, status: 'lead' });
    expect(env.queue.jobs).toHaveLength(1);
    expect((await env.pool.query('SELECT outcome FROM postback_in_log ORDER BY id')).rows.map((r) => r.outcome)).toEqual(['created', 'duplicate']);
  });

  it('lead → sale, lead → rejected, lead → trash, sale → rejected and rejected → sale work; trash → anything is refused', async () => {
    await setup();
    const a = await click('abc');
    await pb({ subid: a, status: 'lead' });
    await pb({ subid: a, status: 'sale' }).expect(200);
    await pb({ subid: a, status: 'rejected' }).expect(200);
    await pb({ subid: a, status: 'sale' }).expect(200);
    expect((await conv(a)).status).toBe('sale');

    const b = await click('abc');
    await pb({ subid: b, status: 'lead' });
    await pb({ subid: b, status: 'rejected' }).expect(200);
    expect((await conv(b)).status).toBe('rejected');

    const c = await click('abc');
    await pb({ subid: c, status: 'lead' });
    await pb({ subid: c, status: 'trash' }).expect(200);
    for (const to of ['lead', 'sale', 'rejected']) await pb({ subid: c, status: to }).expect(409);
    expect((await conv(c)).status).toBe('trash');

    const { rows } = await env.pool.query('SELECT from_status, to_status FROM conversion_history WHERE conversion_id = $1 ORDER BY id', [(await conv(a)).id]);
    expect(rows).toEqual([
      { from_status: null, to_status: 'lead' },
      { from_status: 'lead', to_status: 'sale' },
      { from_status: 'sale', to_status: 'rejected' },
      { from_status: 'rejected', to_status: 'sale' },
    ]);
  });

  it('allowed transitions can be edited, and the new table applies at once', async () => {
    await setup();
    const subid = await click('abc');
    await pb({ subid, status: 'lead' });
    await agent.put('/api/conversion-types').send({ lead: ['sale'] }).expect(200);
    await pb({ subid, status: 'trash' }).expect(409);
    await pb({ subid, status: 'sale' }).expect(200);
    const types = (await agent.get('/api/conversion-types').expect(200)).body.items;
    expect(types.map((t) => t.status)).toEqual(ALL);
    await agent.put('/api/conversion-types').send({ lead: ['bogus'] }).expect(400);
  });

  it('T-0207: status=sale&tid=order2 on a converted subid creates a second conversion', async () => {
    await setup();
    const subid = await click('abc', { click_id: 'T' });
    await pb({ subid, status: 'sale' });
    await pb({ subid, status: 'sale', tid: 'order2' }).expect(200);
    const { rows } = await env.pool.query('SELECT tid FROM conversions WHERE subid = $1 ORDER BY id', [subid]);
    expect(rows.map((r) => r.tid)).toEqual(['', 'order2']);
    expect(env.queue.jobs).toHaveLength(2); // one postback per conversion
  });

  // ── Payouts ──────────────────────────────────────────────────────────
  it('T-0205: CPL lead then trash — payable becomes false, the affiliate gets trash with payout 0', async () => {
    await setup({ model: 'CPL', amount: 200 });
    const subid = await click('abc', { click_id: 'T5' });
    await pb({ subid, status: 'lead' });
    expect((await conv(subid)).payable).toBe(true);
    await pb({ subid, status: 'trash' });
    expect(await conv(subid)).toMatchObject({ status: 'trash', payable: false, payout: 200 }); // amount never changes
    expect(jobUrls().at(-1)).toBe(`${HOOK}?clickid=T5&status=trash&payout=0`);
  });

  it('CPL: lead, sale and rejected are payable; CPA: only sale is payable', async () => {
    await setup({ model: 'CPL' });
    const cpl = await click('abc');
    await pb({ subid: cpl, status: 'lead' });
    expect((await conv(cpl)).payable).toBe(true);
    await pb({ subid: cpl, status: 'sale' });
    expect((await conv(cpl)).payable).toBe(true);
    await pb({ subid: cpl, status: 'rejected' });
    expect((await conv(cpl)).payable).toBe(true);

    await env.reset();
    agent = await env.loggedInAgent();
    await setup({ model: 'CPA', amount: 500 });
    const cpa = await click('abc');
    await pb({ subid: cpa, status: 'lead' });
    expect((await conv(cpa)).payable).toBe(false);
    await pb({ subid: cpa, status: 'sale' });
    expect((await conv(cpa)).payable).toBe(true);
    await pb({ subid: cpa, status: 'rejected' });
    expect((await conv(cpa)).payable).toBe(false);
  });

  it('T-0206: CPA source — the lead sends payout 0, the sale sends the CPA amount', async () => {
    await setup({ model: 'CPA', amount: 500 });
    const subid = await click('abc', { click_id: 'T6' });
    await pb({ subid, status: 'lead' });
    await pb({ subid, status: 'sale' });
    expect(jobUrls()).toEqual([`${HOOK}?clickid=T6&status=lead&payout=0`, `${HOOK}?clickid=T6&status=sale&payout=500`]);
  });

  it('T-0210: changing a payout rule from 200 to 250 leaves old conversions at 200 and gives new ones 250', async () => {
    const { rule, source } = await setup({ amount: 200 });
    const old = await click('abc');
    await pb({ subid: old, status: 'lead' });
    await agent.put(`/api/payout-rules/${rule.id}`).send({ source_id: source.id, model: 'CPL', amount: 250, currency: 'INR' }).expect(200);
    const fresh = await click('abc');
    await pb({ subid: fresh, status: 'lead' });
    await pb({ subid: old, status: 'sale' });
    expect((await conv(old)).payout).toBe(200);
    expect((await conv(fresh)).payout).toBe(250);
  });

  it('the most specific rule wins (offer beats source-only); no rule means no payout', async () => {
    const { source, offer } = await setup({ amount: 200 });
    await agent.post('/api/payout-rules').send({ source_id: source.id, offer_id: offer.id, model: 'CPA', amount: 900, currency: 'USD' }).expect(201);
    const subid = await click('abc');
    await pb({ subid, status: 'sale' });
    expect(await conv(subid)).toMatchObject({ payout: 900, payout_currency: 'USD', payout_model: 'CPA', payable: true });

    // A click without a source has no deal.
    await seedCampaign(env, agent, { alias: 'nosrc' });
    const bare = await click('nosrc');
    await pb({ subid: bare, status: 'lead' });
    expect(await conv(bare)).toMatchObject({ payout: null, payout_model: null, payable: false });
    expect(env.queue.jobs).toHaveLength(1); // only the source click sent something
  });

  it('payout rule validation: unknown source, bad model, negative amount', async () => {
    await agent.post('/api/payout-rules').send({ source_id: 99, model: 'CPL', amount: 1, currency: 'INR' }).expect(400);
    const { source } = await setup();
    await agent.post('/api/payout-rules').send({ source_id: source.id, model: 'RS', amount: 1, currency: 'INR' }).expect(400);
    await agent.post('/api/payout-rules').send({ source_id: source.id, model: 'CPL', amount: -1, currency: 'INR' }).expect(400);
    await agent.delete(`/api/payout-rules/9999`).expect(404);
  });

  // ── Outgoing postbacks ───────────────────────────────────────────────
  it('a source only receives the statuses on its list; inactive sources send nothing', async () => {
    const { source } = await setup({ statuses: ['sale'] });
    const subid = await click('abc', { click_id: 'T' });
    await pb({ subid, status: 'lead' });
    expect(env.queue.jobs).toHaveLength(0);
    await pb({ subid, status: 'sale' });
    expect(env.queue.jobs).toHaveLength(1);
    await agent.put(`/api/sources/${source.id}`).send({ name: 'Test Aff', postback_url: AFF_URL, postback_statuses: ALL, active: false }).expect(200);
    await pb({ subid, status: 'rejected' });
    expect(env.queue.jobs).toHaveLength(1);
  });

  it('{status:lead=1 sale=2 …} maps statuses to the affiliate codes', async () => {
    await setup({ url: `${HOOK}?s={status:lead=1 sale=2 rejected=3 trash=4}&t={conversion_time:U}` });
    const subid = await click('abc');
    await pb({ subid, status: 'lead' });
    await pb({ subid, status: 'rejected' });
    expect(jobUrls()[0]).toMatch(/\?s=1&t=\d{10}$/);
    expect(jobUrls()[1]).toMatch(/\?s=3&t=\d{10}$/);
  });

  it('T-0209: a campaign postback (Telegram) for sale carries campaign name, status and revenue', async () => {
    const { campaign } = await setup({ statuses: [] });
    const tg = 'https://api.telegram.org/botTOKEN/sendMessage?chat_id=1&text={campaign_name}%20{status}%20{revenue}%20{revenue_currency}';
    const made = (await agent.post(`/api/campaigns/${campaign.id}/postbacks`).send({ url: tg, statuses: ['sale'] }).expect(201)).body;
    const subid = await click('abc');
    await pb({ subid, status: 'lead' });
    expect(env.queue.jobs).toHaveLength(0);
    await pb({ subid, status: 'sale', payout: '1500', currency: 'usd' });
    expect(env.queue.jobs).toHaveLength(1);
    expect(env.queue.jobs[0].data).toMatchObject({
      targetType: 'campaign',
      targetId: made.id,
      url: 'https://api.telegram.org/botTOKEN/sendMessage?chat_id=1&text=Campaign%20abc%20sale%201500%20USD',
    });
    // CRUD
    expect((await agent.get(`/api/campaigns/${campaign.id}/postbacks`).expect(200)).body.items).toHaveLength(1);
    await agent.put(`/api/campaigns/${campaign.id}/postbacks/${made.id}`).send({ url: tg, statuses: ['sale', 'lead'], active: false }).expect(200);
    await agent.post(`/api/campaigns/${campaign.id}/postbacks`).send({ url: 'ftp://nope' }).expect(400);
    await agent.delete(`/api/campaigns/${campaign.id}/postbacks/${made.id}`).expect(204);
    await agent.get('/api/campaigns/999/postbacks').expect(404);
  });

  it('send test postback fills sample values (click ID TEST123), sends and logs it', async () => {
    const { source } = await setup();
    const res = (await agent.post(`/api/sources/${source.id}/test-postback`).send({ status: 'sale' }).expect(200)).body;
    expect(res).toMatchObject({ ok: true, url: `${HOOK}?clickid=TEST123&status=sale&payout=100`, method: 'GET' });
    expect(env.sent).toHaveLength(1);
    const log = (await agent.get('/api/postbacks/out?target=test').expect(200)).body.items;
    expect(log).toHaveLength(1);
    env.sender.next = { ok: false, httpStatus: 500, response: 'boom', error: 'HTTP 500' };
    expect((await agent.post(`/api/sources/${source.id}/test-postback`).send({}).expect(200)).body).toMatchObject({ ok: false, httpStatus: 500 });
    const bare = (await agent.post('/api/sources').send({ name: 'No URL' }).expect(201)).body;
    await agent.post(`/api/sources/${bare.id}/test-postback`).send({}).expect(400);
  });

  // ── Sources ──────────────────────────────────────────────────────────
  it('sources: validation, update, and delete is refused while a campaign uses it', async () => {
    await agent.post('/api/sources').send({ name: '' }).expect(400);
    await agent.post('/api/sources').send({ name: 'X', mapping: [{ param: 'a', field: 'nope' }] }).expect(400);
    await agent.post('/api/sources').send({ name: 'X', mapping: [{ param: 'a', field: 'sub_id_1' }, { param: 'a', field: 'sub_id_2' }] }).expect(400);
    await agent.post('/api/sources').send({ name: 'X', postback_url: 'javascript:alert(1)' }).expect(400);
    await agent.post('/api/sources').send({ name: 'X', mapping: [{ param: 'a', field: 'sub_id_31' }] }).expect(400);
    const { source } = await setup();
    await agent.delete(`/api/sources/${source.id}`).expect(409);
    const free = (await agent.post('/api/sources').send({ name: 'Free' }).expect(201)).body;
    await agent.delete(`/api/sources/${free.id}`).expect(204);
    await agent.get(`/api/sources/${free.id}`).expect(404);
    expect((await agent.get('/api/sources').expect(200)).body.items).toHaveLength(1);
  });

  it('every new endpoint needs a login', async () => {
    const request = (await import('supertest')).default;
    for (const path of ['/api/sources', '/api/payout-rules', '/api/conversion-types', '/api/postbacks/out', '/api/reports/daily']) {
      await request(env.apiApp).get(path).expect(401);
    }
  });

  // ── Conversion detail, CSV import, report ────────────────────────────
  it('conversion detail shows history, the payout rule used and outgoing attempts', async () => {
    const { rule } = await setup();
    const subid = await click('abc', { click_id: 'T' });
    await pb({ subid, status: 'lead' });
    await pb({ subid, status: 'sale' });
    const id = (await conv(subid)).id;
    await env.pool.query(
      `INSERT INTO postback_out_log (conversion_id, status, target_type, target_id, url, method, attempt, http_status, ok, will_retry)
       VALUES ($1, 'sale', 'source', 1, 'https://x', 'GET', 1, 200, true, false)`, [id]);
    const d = (await agent.get(`/api/conversions/${id}`).expect(200)).body;
    expect(d.conversion).toMatchObject({ status: 'sale', payout_rule_id: rule.id, rule_model: 'CPL', rule_amount: 200 });
    expect(d.history.map((h) => h.to_status)).toEqual(['lead', 'sale']);
    expect(d.history[0].via).toBe('postback');
    expect(d.outgoing).toHaveLength(1);
    await agent.get('/api/conversions/99999').expect(404);
  });

  const importCsv = (csv) => agent.post('/api/conversions/import').set('Content-Type', 'text/csv').send(csv);

  it('T-0211: CSV import — one bad subid reports "click not found", the others are applied with the same rules', async () => {
    await setup();
    const a = await click('abc', { click_id: 'A' });
    const csv = `subid,status,revenue,currency,tid\n${a},lead,,,\nnosuchsubid,lead,,,\n${a},sale,900,usd,\n${a},lead,,,\n`;
    const res = (await importCsv(csv).expect(200)).body;
    expect(res).toMatchObject({ total: 4, applied: 2, failed: 2 });
    expect(res.results[1]).toMatchObject({ line: 3, ok: false, error: 'click not found' });
    expect(res.results[3]).toMatchObject({ ok: false, error: 'status change not allowed (sale → lead)' });
    expect(await conv(a)).toMatchObject({ status: 'sale', revenue: 900 });
    const hist = (await env.pool.query("SELECT DISTINCT via FROM conversion_history")).rows;
    expect(hist.map((h) => h.via)).toContain('import');
    expect(env.queue.jobs.length).toBeGreaterThanOrEqual(2); // import queues outgoing postbacks too
  });

  it('CSV import: JSON body works, a bad header is a 400, 100 lines follow the same rules', async () => {
    await setup();
    const subids = [];
    for (let i = 0; i < 100; i++) subids.push(await click('abc', { click_id: `C${i}` }));
    const lines = subids.map((s, i) => `${s},${i % 2 ? 'sale' : 'lead'}`);
    const res = (await agent.post('/api/conversions/import').send({ csv: `subid,status\n${lines.join('\n')}\n` }).expect(200)).body;
    expect(res).toMatchObject({ total: 100, applied: 100, failed: 0 });
    expect((await env.pool.query("SELECT count(*)::int AS n FROM conversions WHERE status = 'sale'")).rows[0].n).toBe(50);
    await importCsv('foo,bar\n1,2\n').expect(400);
    await importCsv('subid,status\nx,bogus\n').expect(200);
    await agent.post('/api/conversions/import').send({}).expect(400);
  });

  it('daily report totals match the conversion log, per campaign and per source, per currency', async () => {
    const { source } = await setup({ model: 'CPL', amount: 200 });
    const s1 = await click('abc', { click_id: 'R1' });
    const s2 = await click('abc', { click_id: 'R2' });
    const s3 = await click('abc', { click_id: 'R3' });
    await click('abc', { click_id: 'R4' });
    await pb({ subid: s1, status: 'lead', payout: '1000', currency: 'inr' });
    await pb({ subid: s1, status: 'sale', payout: '1000', currency: 'inr' });
    await pb({ subid: s2, status: 'lead', payout: '400', currency: 'inr' });
    await pb({ subid: s3, status: 'lead' });
    await pb({ subid: s3, status: 'trash' });

    const rep = (await agent.get('/api/reports/daily?group=campaign').expect(200)).body;
    expect(rep.items).toHaveLength(1);
    expect(rep.items[0]).toMatchObject({ key_name: 'Campaign abc', clicks: 4, leads: 1, sales: 1, rejected: 0, trash: 1 });
    // payable: s1 sale 200, s2 lead 200, s3 trash 0
    expect(rep.totals.money.INR).toEqual({
      revenue_hold: 400, revenue_confirmed: 1000, revenue_rejected: 0, payout: 400, profit: 600,
    });
    const log = (await agent.get('/api/conversions').expect(200)).body.items;
    expect(rep.totals.leads + rep.totals.sales + rep.totals.rejected + rep.totals.trash).toBe(log.length);

    const bySource = (await agent.get('/api/reports/daily?group=source').expect(200)).body;
    expect(bySource.items[0]).toMatchObject({ key_id: source.id, key_name: 'Test Aff', clicks: 4 });
    await agent.get('/api/reports/daily?group=bogus').expect(400);
    expect((await agent.get('/api/reports/daily?from=2020-01-01&to=2020-01-02').expect(200)).body.items).toEqual([]);
    expect((await agent.get(`/api/conversions?source_id=${source.id}`).expect(200)).body.items).toHaveLength(3);
  });
});
