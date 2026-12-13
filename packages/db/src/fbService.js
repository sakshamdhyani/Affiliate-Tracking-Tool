// Spend import and cost allocation (release plan v1.0). Used by the worker every 30 minutes and
// by the API's "import now".
import { decryptSecret, fetchInsights, localParts } from '@tracker/core';
import { withTransaction } from './helpers.js';
import { STATS_KEYS, TZ } from './queries/stats.js';

export const IMPORT_DAYS = 3;
export const FIRST_IMPORT_DAYS = 7;

const KEY_LIST = STATS_KEYS.join(', ');
const GROUP_KEYS = STATS_KEYS.map((_, i) => i + 2).join(', ');
const BUCKET = `date_trunc('hour', created_at AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}`;
// $1 = ad set, $2 = day. Bot clicks never carry cost.
const CLICKS_OF_DAY = `adset_id = $1 AND cost_mode = 'facebook' AND NOT is_bot
  AND created_at >= ($2::date)::timestamp AT TIME ZONE ${TZ} AND created_at < ($2::date + 1)::timestamp AT TIME ZONE ${TZ}`;

/**
 * Spreads the day's spend of one ad set evenly over its clicks, to the last 0.0001, and moves the
 * summaries by the difference to what those clicks carried before. Running it again changes nothing.
 * Spend without any click is kept as "unattributed".
 */
export async function allocate(db, adsetId, date) {
  return withTransaction(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${adsetId}:${date}`]);
    const cost = (await tx.query('SELECT spend_inr::text AS spend_inr, currency FROM fb_costs WHERE adset_id = $1 AND date = $2', [adsetId, date])).rows[0];
    const spend = cost?.spend_inr ?? '0';
    await tx.query(`SELECT 1 FROM clicks WHERE ${CLICKS_OF_DAY} FOR UPDATE`, [adsetId, date]);

    const { rows } = await tx.query(
      `WITH numbered AS (
         SELECT subid, created_at, ${KEY_LIST}, cost_inr AS old,
                row_number() OVER (ORDER BY created_at, subid) AS rn, count(*) OVER () AS n
           FROM clicks WHERE ${CLICKS_OF_DAY}
       ), share AS (
         SELECT *, (div(round($3::numeric * 10000), n) + (rn <= mod(round($3::numeric * 10000), n))::int) / 10000 AS cost
           FROM numbered
       ), written AS (
         UPDATE clicks k SET cost_inr = share.cost FROM share
          WHERE k.subid = share.subid AND k.created_at = share.created_at AND k.cost_inr <> share.cost
       ), summed AS (
         INSERT INTO stats_hourly AS s (bucket, ${KEY_LIST}, cost_inr)
         SELECT ${BUCKET}, ${KEY_LIST}, sum(cost - old) FROM share
          GROUP BY 1, ${GROUP_KEYS} HAVING sum(cost - old) <> 0
         ON CONFLICT ON CONSTRAINT stats_hourly_key DO UPDATE SET cost_inr = s.cost_inr + EXCLUDED.cost_inr
       )
       SELECT count(*)::int AS n FROM share`,
      [adsetId, date, spend],
    );
    const clicks = rows[0].n;

    await tx.query('DELETE FROM cost_allocations WHERE adset_id = $1 AND date = $2', [adsetId, date]);
    await tx.query(
      `INSERT INTO cost_allocations (adset_id, date, bucket, ${KEY_LIST}, cost_inr)
       SELECT $1, $2, ${BUCKET}, ${KEY_LIST}, sum(cost_inr) FROM clicks WHERE ${CLICKS_OF_DAY} GROUP BY 3, ${STATS_KEYS.map((_, i) => i + 4).join(', ')}`,
      [adsetId, date],
    );

    await tx.query('DELETE FROM fb_unattributed WHERE adset_id = $1 AND date = $2', [adsetId, date]);
    let reason = null;
    if (cost && cost.spend_inr === null) reason = `no exchange rate for ${cost.currency}`;
    else if (clicks === 0 && Number(spend) > 0) reason = 'no clicks with this ad set ID';
    if (reason) {
      await tx.query('INSERT INTO fb_unattributed (adset_id, date, spend_inr, reason) VALUES ($1, $2, $3, $4)', [adsetId, date, spend, reason]);
    }
    return { clicks, spendInr: Number(spend), reason };
  });
}

const RATE = '(round(spend * fx_rate_for(currency, date), 4))';

/** After an exchange rate changes: converts the spend again and re-allocates what moved. */
export async function rerateCosts(db) {
  const { rows } = await db.query(
    `UPDATE fb_costs SET spend_inr = ${RATE} WHERE spend_inr IS DISTINCT FROM ${RATE}
     RETURNING adset_id, to_char(date, 'YYYY-MM-DD') AS date`,
  );
  for (const r of rows) await allocate(db, r.adset_id, r.date);
  return rows.length;
}

const dayBefore = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

async function apiVersion(db) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'fb_api_version'");
  return rows[0]?.value ?? 'v26.0';
}

async function store(db, account, row) {
  await db.query(
    `INSERT INTO fb_costs (ad_account_id, adset_id, adset_name, fb_campaign_id, fb_campaign_name, date, spend, currency, spend_inr, impressions, clicks)
     VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8, round($7::numeric * fx_rate_for($8, $6::date), 4), $9, $10)
     ON CONFLICT (adset_id, date) DO UPDATE SET
       ad_account_id = EXCLUDED.ad_account_id, adset_name = EXCLUDED.adset_name, fb_campaign_id = EXCLUDED.fb_campaign_id,
       fb_campaign_name = EXCLUDED.fb_campaign_name, spend = EXCLUDED.spend, currency = EXCLUDED.currency,
       spend_inr = EXCLUDED.spend_inr, impressions = EXCLUDED.impressions, clicks = EXCLUDED.clicks, imported_at = now()`,
    [account.ad_account_id, row.adsetId, row.adsetName, row.fbCampaignId, row.fbCampaignName, row.date, row.spend, account.currency, row.impressions, row.clicks],
  );
}

/**
 * Pulls the last `days` days of one account (Facebook revises spend, so they replace what was
 * there), then allocates every ad set and day.
 *
 * @param {object} account  a full fb_accounts row, token included
 * @returns {Promise<{ok:boolean, rows:number, error:string|null}>} never throws for Facebook's errors
 */
export async function importAccount(db, account, { appKey, days = IMPORT_DAYS, now = new Date(), fetchImpl, sleep, alert = null, log = console } = {}) {
  try {
    const token = decryptSecret(account.token_encrypted, appKey);
    const until = localParts(now, account.timezone).date;
    const since = dayBefore(until, days - 1);
    const rows = await fetchInsights({ accountId: account.ad_account_id, token, version: await apiVersion(db), since, until, fetchImpl, sleep });
    for (const row of rows) await store(db, account, row);

    // An ad set that Facebook no longer lists for a day has no spend for it any more.
    const seen = new Set(rows.map((r) => `${r.adsetId}:${r.date}`));
    const { rows: old } = await db.query(
      `SELECT adset_id, to_char(date, 'YYYY-MM-DD') AS date FROM fb_costs WHERE ad_account_id = $1 AND date BETWEEN $2 AND $3`,
      [account.ad_account_id, since, until],
    );
    for (const r of old) {
      if (!seen.has(`${r.adset_id}:${r.date}`)) {
        await db.query('UPDATE fb_costs SET spend = 0, spend_inr = 0, imported_at = now() WHERE adset_id = $1 AND date = $2', [r.adset_id, r.date]);
      }
      await allocate(db, r.adset_id, r.date);
    }

    await db.query('UPDATE fb_accounts SET last_import_at = now(), last_error = NULL, fail_count = 0 WHERE id = $1', [account.id]);
    await db.query('INSERT INTO fb_sync_log (ad_account_id, ok, rows) VALUES ($1, true, $2)', [account.ad_account_id, rows.length]);
    if (alert) await alertUnattributed(db, account, dayBefore(until, 1), alert);
    return { ok: true, rows: rows.length, error: null };
  } catch (err) {
    const message = String(err.message).slice(0, 500);
    log.warn(`[facebook] account ${account.ad_account_id}: ${message}`);
    const { rows } = await db.query(
      'UPDATE fb_accounts SET last_error = $2, fail_count = fail_count + 1 WHERE id = $1 RETURNING fail_count',
      [account.id, message],
    );
    await db.query('INSERT INTO fb_sync_log (ad_account_id, ok, message) VALUES ($1, false, $2)', [account.ad_account_id, message]);
    if (alert && rows[0]?.fail_count >= 2) {
      if (err.isAuth) await alert('fb_token', account.id, `Facebook rejected the token of "${account.name}": ${message}`);
      else await alert('fb_import', account.id, `Facebook import of "${account.name}" failed ${rows[0].fail_count} times in a row: ${message}`);
    }
    return { ok: false, rows: 0, error: message };
  }
}

/** Yesterday's spend that found no clicks, if it is more than 10% of the day: told once. */
async function alertUnattributed(db, account, date, alert) {
  const { rows } = await db.query(
    `SELECT COALESCE(sum(c.spend_inr), 0)::float AS spend, COALESCE(sum(u.spend_inr), 0)::float AS lost
       FROM fb_costs c LEFT JOIN fb_unattributed u ON u.adset_id = c.adset_id AND u.date = c.date
      WHERE c.ad_account_id = $1 AND c.date = $2`,
    [account.ad_account_id, date],
  );
  const { spend, lost } = rows[0];
  if (!spend || lost / spend <= 0.1) return;
  const { rowCount } = await db.query(
    'UPDATE fb_accounts SET unattributed_alerted_for = $2 WHERE id = $1 AND unattributed_alerted_for IS DISTINCT FROM $2::date',
    [account.id, date],
  );
  if (rowCount) {
    await alert('fb_unattributed', `${account.id}:${date}`, `${Math.round((lost / spend) * 100)}% of the ${date} spend of "${account.name}" matched no clicks (₹${lost.toFixed(2)}). Check adset_id in the ad URLs.`);
  }
}

export async function importAll(db, opts) {
  const { rows } = await db.query('SELECT * FROM fb_accounts WHERE active ORDER BY id');
  const results = [];
  // An account that was never imported (just connected) pulls the long window first.
  for (const account of rows) {
    const days = opts?.days ?? (account.last_import_at ? IMPORT_DAYS : FIRST_IMPORT_DAYS);
    results.push({ id: account.id, ...(await importAccount(db, account, { ...opts, days })) });
  }
  return results;
}
