// End-to-end smoke test for v0.1 (release plan: "one click, one postback, check logs").
//
// Needs the click server AND the worker running. Makes a REAL click against the click server, sends a lead and a sale postback,
// then checks the database and the postback log.
//
//   npm run smoke -- --host track.example.com --alias smoke
//   npm run smoke -- --host track.example.com --alias smoke --setup      (creates the campaign if missing)
//   npm run smoke -- --host track.localhost --alias smoke --base http://127.0.0.1:3001 --setup
//
// --base   where to send the requests (default: the click server on localhost; the
//          Host header is set to --host so Caddy is not needed). Use https://<host> to test Caddy + SSL.
// --host   the tracking domain registered in the database (required)
// --alias  campaign alias to click (default: smoke)
// --setup  create the domain / offer / campaign if they do not exist yet
//
// It leaves one click and one sale in the logs: test data, labelled by the "smoke" URL parameter.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { loadConfig } from '@tracker/config';
import { SYSTEM, createPool, campaigns, domains, offers, settings } from '@tracker/db';
import { announceChange, rowsWhenWritten } from './smoke-lib.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
}

const cfg = loadConfig();
const host = arg('host');
const alias = arg('alias', 'smoke');
const base = new URL(arg('base', `http://127.0.0.1:${cfg.CLICK_PORT}`));
const doSetup = Boolean(arg('setup', false));

if (typeof host !== 'string') {
  console.error('Usage: npm run smoke -- --host <tracking domain> [--alias smoke] [--base URL] [--setup]');
  process.exit(2);
}

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `  → ${detail}` : ''}`);
  if (!ok) failures += 1;
}

/** GET/POST without following redirects, with a custom Host header. */
function request(pathAndQuery, { method = 'GET', headers = {} } = {}) {
  const lib = base.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    const req = lib.request(
      {
        hostname: base.hostname,
        port: base.port || (base.protocol === 'https:' ? 443 : 80),
        path: pathAndQuery,
        method,
        headers: { Host: host, 'User-Agent': 'tracker-smoke-test/1.0', ...headers },
        servername: host,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            ms: Number(process.hrtime.bigint() - started) / 1e6,
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('request timed out')));
    req.end();
  });
}

const pool = createPool(cfg.DATABASE_URL, { max: 2 });
try {
  if (doSetup) {
    const d = await domains.upsert(pool, { host });
    let campaign = await campaigns.loadForRouting(pool, { host, alias });
    if (!campaign) {
      const offer = await offers.create(pool, SYSTEM, { name: 'Smoke test offer', type: 'redirect', url: 'https://example.com/?s={subid}' });
      await campaigns.create(pool, SYSTEM, { name: 'Smoke test', domainId: d.id, alias, offerId: offer.id });
      console.log(`Created campaign "${alias}" on ${host}.`);
    }
    await announceChange(cfg);
  }

  const token = crypto.randomBytes(6).toString('hex');
  const key = await settings.get(pool, 'postback_key');

  // 1. Click
  const click = await request(`/${encodeURIComponent(alias)}?smoke=${token}`);
  check('click answers 200/302', click.status === 200 || click.status === 302, `status ${click.status}`);
  check('click answers in under 100 ms', click.ms < 100, `${click.ms.toFixed(1)} ms (first request may be slower: run again)`);

  const clickRows = await rowsWhenWritten(
    pool,
    `SELECT subid, campaign_id FROM clicks WHERE params->>'smoke' = $1 ORDER BY created_at DESC`,
    [token],
  );
  check('exactly one click row stored', clickRows.length === 1, `${clickRows.length} rows`);
  const subid = clickRows[0]?.subid;
  check('subid is 12 lowercase letters/digits', /^[a-z0-9]{12}$/.test(subid ?? ''), String(subid));
  if (click.status === 302) {
    check('redirect location contains the subid', (click.headers.location ?? '').includes(subid), click.headers.location);
  } else {
    check('page contains the subid and no {subid} placeholder', click.body.includes(subid) && !click.body.includes('{subid}'));
  }

  if (subid) {
    // 2. Postbacks
    const pb = (q) => request(`/${key}/postback?${new URLSearchParams(q)}`);
    const lead = await pb({ subid, status: 'lead' });
    check('lead postback answers OK', lead.status === 200 && lead.body === 'OK', `${lead.status} ${lead.body}`);
    const sale = await pb({ subid, status: 'sale', payout: '700', currency: 'INR' });
    check('sale postback answers OK', sale.status === 200 && sale.body === 'OK', `${sale.status} ${sale.body}`);
    const back = await pb({ subid, status: 'lead' });
    check('lead after sale is refused (409)', back.status === 409, `${back.status} ${back.body}`);
    const wrong = await request(`/wrongkey0000000/postback?subid=${subid}&status=lead`);
    check('wrong key is refused (403)', wrong.status === 403, String(wrong.status));

    // 3. Database + logs
    const { rows: conv } = await pool.query(`SELECT status, revenue::float AS revenue FROM conversions WHERE subid = $1`, [subid]);
    check('one conversion, now a sale with revenue 700', conv.length === 1 && conv[0].status === 'sale' && conv[0].revenue === 700, JSON.stringify(conv));
    const { rows: logs } = await pool.query(
      `SELECT outcome, error FROM postback_in_log WHERE query->>'subid' = $1 ORDER BY id`,
      [subid],
    );
    const outcomes = logs.map((l) => l.outcome).join(',');
    check('postback log has created, updated, error, error', outcomes === 'created,updated,error,error', outcomes);
    check('refusal reason is readable', logs[2]?.error?.startsWith('status change not allowed') === true, logs[2]?.error);
  }
} catch (err) {
  console.error(`ERROR  ${err.message}`);
  failures += 1;
} finally {
  await pool.end();
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll smoke checks passed.');
process.exit(failures ? 1 : 0);
