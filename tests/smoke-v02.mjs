// End-to-end smoke test for v0.2 (release plan demo, with a local catcher instead of webhook.site).
//
// Needs the click server AND the worker running (and Redis + Postgres):
//   npm run dev:click   npm run dev:worker
//   npm run smoke:v02 -- --host track.localhost --base http://127.0.0.1:3001
//
// What it does: a local HTTP catcher plays the affiliate's server. It creates a source "Smoke Aff"
// (click_id → external_id, CPL 200 INR), a campaign, makes real clicks and sends real postbacks:
//   click_id=DEMO1: lead → sale   → the catcher gets DEMO1 with status lead, then sale, payout 200
//   click_id=DEMO2: lead → trash  → the catcher gets status trash with payout 0
//   the catcher answers 500 once  → the first attempt is logged as failed, a retry is scheduled
// Test data stays in the database (source "Smoke Aff", campaign alias smoke-v02).
import http from 'node:http';
import { loadConfig } from '@tracker/config';
import { SYSTEM, createPool, campaigns, domains, offers, payoutRules, settings, sources } from '@tracker/db';
import { announceChange, rowsWhenWritten } from './smoke-lib.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
}
const cfg = loadConfig();
const host = arg('host');
const base = arg('base', `http://127.0.0.1:${cfg.CLICK_PORT}`);
if (typeof host !== 'string') {
  console.error('Usage: npm run smoke:v02 -- --host <tracking domain> [--base http://127.0.0.1:3001]');
  process.exit(2);
}

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `  → ${detail}` : ''}`);
  if (!ok) failures += 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  return null;
}
// fetch() ignores a custom Host header, so use http directly (no redirects followed).
const get = (path) =>
  new Promise((resolve, reject) => {
    const u = new URL(base);
    const req = http.request({ hostname: u.hostname, port: u.port, path, headers: { Host: host } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location ?? '' }));
    });
    req.on('error', reject);
    req.end();
  });

// The affiliate's server: records every call; answers 500 for clickid=FAIL1.
const hits = [];
const catcher = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  hits.push(Object.fromEntries(u.searchParams));
  res.statusCode = u.searchParams.get('clickid') === 'FAIL1' ? 500 : 200;
  res.end(res.statusCode === 200 ? 'OK' : 'broken');
});
await new Promise((r) => catcher.listen(0, '127.0.0.1', r));
const catcherUrl = `http://127.0.0.1:${catcher.address().port}/postback`;

const pool = createPool(cfg.DATABASE_URL, { max: 2 });
try {
  const alias = 'smoke-v02';
  const d = await domains.upsert(pool, { host });
  let source = (await sources.list(pool, SYSTEM)).find((s) => s.name === 'Smoke Aff');
  const sourceData = {
    name: 'Smoke Aff', type: 'affiliate', mapping: [{ param: 'click_id', field: 'external_id' }],
    postbackUrl: `${catcherUrl}?clickid={external_id}&status={status}&payout={payout}`, postbackMethod: 'GET',
    postbackStatuses: ['lead', 'sale', 'rejected', 'trash'], active: true,
  };
  source = source ? await sources.update(pool, source.id, sourceData) : await sources.create(pool, sourceData);
  if (!(await payoutRules.list(pool, SYSTEM, { sourceId: source.id })).length) {
    await payoutRules.create(pool, { sourceId: source.id, offerId: null, country: null, model: 'CPL', amount: 200, currency: 'INR', validFrom: null, active: true });
  }
  if (!(await campaigns.loadForRouting(pool, { host, alias }))) {
    const offer = await offers.create(pool, SYSTEM, { name: 'Smoke v0.2 offer', type: 'redirect', url: 'https://example.com/?s={subid}&e={external_id}' });
    await campaigns.create(pool, SYSTEM, { name: 'Smoke v0.2', domainId: d.id, alias, offerId: offer.id, sourceId: source.id, mapping: [] });
  }
  await announceChange(cfg);
  const key = await settings.get(pool, 'postback_key');
  const clickWith = async (clickId) => {
    const since = new Date(Date.now() - 1000);
    const res = await get(`/${alias}?click_id=${clickId}&placement=reels`);
    const rows = await rowsWhenWritten(pool, `SELECT subid, external_id, extra_params FROM clicks WHERE external_id = $1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1`, [clickId, since]);
    return { res, click: rows[0] };
  };
  const pb = (subid, status) => get(`/${key}/postback?${new URLSearchParams({ subid, status })}`);

  // 1. Click with the affiliate's click ID
  const run = Date.now().toString(36);
  const demo1 = `DEMO1${run}`;
  const a = await clickWith(demo1);
  check('click stores click_id as external_id and keeps unmapped params', a.click?.external_id === demo1 && a.click.extra_params.placement === 'reels', JSON.stringify(a.click));
  check('redirect contains the click ID', (a.res.location).includes(`e=${demo1}`), a.res.location);

  // 2. lead → sale reach the affiliate with their own click ID
  check('lead postback answers OK', (await pb(a.click.subid, 'lead')).status === 200);
  check('catcher received the lead with the click ID and payout 200', await waitFor(() => hits.some((h) => h.clickid === demo1 && h.status === 'lead' && h.payout === '200')));
  check('sale postback answers OK', (await pb(a.click.subid, 'sale')).status === 200);
  check('catcher received the sale', await waitFor(() => hits.some((h) => h.clickid === demo1 && h.status === 'sale' && h.payout === '200')));
  check('a lead after the sale is refused', (await pb(a.click.subid, 'lead')).status === 409);
  await sleep(500);
  check('each status was sent exactly once', hits.filter((h) => h.clickid === demo1).length === 2, JSON.stringify(hits));

  // 3. trash → payout 0
  const demo2 = `DEMO2${run}`;
  const b = await clickWith(demo2);
  await pb(b.click.subid, 'lead');
  await pb(b.click.subid, 'trash');
  check('trash reaches the affiliate with payout 0', await waitFor(() => hits.some((h) => h.clickid === demo2 && h.status === 'trash' && h.payout === '0')));

  // 4. A failing receiver: first attempt is logged as failed, a retry is scheduled
  const fail = `FAIL1`;
  const c = await clickWith(fail);
  await pb(c.click.subid, 'lead');
  const failed = await waitFor(async () => {
    const { rows } = await pool.query(
      `SELECT attempt, http_status, ok, will_retry FROM postback_out_log l JOIN conversions v ON v.id = l.conversion_id WHERE v.subid = $1`,
      [c.click.subid],
    );
    return rows[0];
  });
  check('failed attempt is logged (HTTP 500, will retry)', failed?.http_status === 500 && failed.ok === false && failed.will_retry === true, JSON.stringify(failed));
} catch (err) {
  console.error(`ERROR  ${err.message}`);
  failures += 1;
} finally {
  catcher.close();
  await pool.end();
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll v0.2 smoke checks passed.');
process.exit(failures ? 1 : 0);
