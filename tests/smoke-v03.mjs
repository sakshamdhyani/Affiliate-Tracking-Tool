// End-to-end smoke test for v0.3 against a RUNNING click server (real Postgres + Redis).
//   npm run dev:click
//   npm run smoke:v03 -- --host track.localhost --base http://127.0.0.1:3001
// Creates campaign "smoke-v03" with a forced bot flow, an Indian-mobile flow and a default flow, then:
//   Googlebot → 404 (bot) · Android phone from IN (X-Forwarded-For needs a geo file; without one the
//   country is empty, so this script uses the device filter) → mobile offer · desktop → default offer
//   a click limit of 2 per day → the third mobile click falls through to the default flow
import http from 'node:http';
import { loadConfig } from '@tracker/config';
import { SYSTEM, createPool, domains, offers } from '@tracker/db';
import { announceChange, rowsWhenWritten } from './smoke-lib.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const cfg = loadConfig();
const host = arg('host');
const base = arg('base', `http://127.0.0.1:${cfg.CLICK_PORT}`);
if (!host) { console.error('Usage: npm run smoke:v03 -- --host <tracking domain> [--base http://127.0.0.1:3001]'); process.exit(2); }
let failures = 0;
const check = (label, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `  → ${detail}` : ''}`); if (!ok) failures += 1; };
const get = (path, ua, ip) => new Promise((resolve, reject) => {
  const u = new URL(base);
  const req = http.request({ hostname: u.hostname, port: u.port, path, headers: { Host: host, 'User-Agent': ua, 'X-Forwarded-For': ip } }, (res) => {
    res.resume(); res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location ?? '' }));
  });
  req.on('error', reject); req.end();
});
const ANDROID = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const pool = createPool(cfg.DATABASE_URL, { max: 2 });
try {
  const alias = 'smoke-v03';
  const d = await domains.upsert(pool, { host });
  await pool.query('DELETE FROM campaigns WHERE alias = $1 AND domain_id = $2', [alias, d.id]); // fresh run (cascades flows)
  const mk = (name) => offers.create(pool, SYSTEM, { name, type: 'redirect', url: `https://${name}.example.com/?s={subid}` });
  const [mobile, dflt] = [await mk('smoke-mobile'), await mk('smoke-default')];
  const c = (await pool.query(
    `INSERT INTO campaigns (name, domain_id, alias, status) VALUES ('Smoke v0.3', $1, $2, 'active') RETURNING id`, [d.id, alias])).rows[0];
  const flow = async (name, type, position, filters, schema, action, offerId) => {
    const f = (await pool.query(
      `INSERT INTO flows (campaign_id, name, type, position, filters, schema, action) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [c.id, name, type, position, JSON.stringify(filters), schema, action ? JSON.stringify(action) : null])).rows[0];
    if (offerId) await pool.query('INSERT INTO flow_targets (flow_id, offer_id, weight) VALUES ($1,$2,100)', [f.id, offerId]);
    return f.id;
  };
  await flow('Bots', 'forced', 0, [{ type: 'bot', mode: 'is' }], 'action', { type: '404' });
  await flow('Mobile', 'regular', 0, [{ type: 'device_type', mode: 'is', values: ['mobile'] }, { type: 'click_limit', period: 'day', max: 2 }], 'targets', null, mobile.id);
  await flow('Default', 'default', 0, [], 'targets', null, dflt.id);
  await announceChange(cfg);

  const run = Date.now() % 250;
  const ip = (n) => `10.77.${run}.${n}`;
  check('Googlebot gets a 404', (await get(`/${alias}`, GOOGLEBOT, ip(1))).status === 404);
  const bot = (await rowsWhenWritten(pool, `SELECT is_bot, bot_reason FROM clicks WHERE campaign_id = $1 ORDER BY created_at DESC LIMIT 1`, [c.id]))[0];
  check('the bot click is recorded with its reason', bot?.is_bot === true && bot.bot_reason === 'ua_known_bot', JSON.stringify(bot));
  const m1 = await get(`/${alias}`, ANDROID, ip(2));
  check('Android phone → mobile offer', m1.location.startsWith('https://smoke-mobile.example.com/'), m1.location);
  const m2 = await get(`/${alias}`, ANDROID, ip(3));
  check('second phone → mobile offer', m2.location.startsWith('https://smoke-mobile.example.com/'), m2.location);
  const m3 = await get(`/${alias}`, ANDROID, ip(4));
  check('click limit 2/day reached → third phone goes to the default offer (Redis counter)', m3.location.startsWith('https://smoke-default.example.com/'), m3.location);
  const dt = await get(`/${alias}`, DESKTOP, ip(5));
  check('desktop → default offer', dt.location.startsWith('https://smoke-default.example.com/'), dt.location);
  const again = await get(`/${alias}`, DESKTOP, ip(5));
  void again;
  const uniq = (await rowsWhenWritten(pool, `SELECT is_unique_campaign FROM clicks WHERE campaign_id = $1 AND ip = $2::inet ORDER BY created_at`, [c.id, ip(5)], 2)).map((r) => r.is_unique_campaign);
  check('repeat visit is not unique (Redis uniqueness keys)', uniq.length === 2 && uniq[0] === true && uniq[1] === false, JSON.stringify(uniq));
} finally {
  await pool.end();
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
