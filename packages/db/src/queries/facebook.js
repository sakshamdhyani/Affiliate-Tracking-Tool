// Ad accounts, imported spend, unattributed spend, the CAPI log and backups (release plan v1.0).
// A media buyer sees the accounts they own and the CAPI log of their own campaigns.
import { dateRangeSql, pageArgs, pageResult } from '../helpers.js';
import { campaignWhere, requireScope, seesAll } from '../scope.js';

// The token never leaves through these.
const ACCOUNT = `
  SELECT a.id, a.ad_account_id, a.name, a.currency, a.timezone, a.owner_user_id, u.email AS owner_email, a.active,
         a.last_import_at, a.last_error, a.fail_count
    FROM fb_accounts a LEFT JOIN users u ON u.id = a.owner_user_id`;

function ownAccounts(scope, params, alias = 'a') {
  if (seesAll(scope)) return null;
  if (requireScope(scope).role !== 'buyer') return 'false';
  params.push(scope.userId);
  return `${alias}.owner_user_id = $${params.length}`;
}

export async function listAccounts(db, scope) {
  const params = [];
  const own = ownAccounts(scope, params);
  return (await db.query(`${ACCOUNT} ${own ? `WHERE ${own}` : ''} ORDER BY a.id`, params)).rows;
}

export async function getAccount(db, scope, id) {
  const params = [id];
  const own = ownAccounts(scope, params);
  return (await db.query(`${ACCOUNT} WHERE a.id = $1 ${own ? `AND ${own}` : ''}`, params)).rows[0] ?? null;
}

/** With the encrypted token, for calling Facebook. */
export async function accountWithToken(db, id) {
  return (await db.query('SELECT * FROM fb_accounts WHERE id = $1', [id])).rows[0] ?? null;
}

export async function createAccount(db, a) {
  const { rows } = await db.query(
    `INSERT INTO fb_accounts (ad_account_id, name, currency, timezone, token_encrypted, owner_user_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [a.adAccountId, a.name, a.currency, a.timezone, a.tokenEncrypted, a.ownerUserId],
  );
  return rows[0].id;
}

export async function updateAccount(db, id, a) {
  await db.query(
    `UPDATE fb_accounts SET name = $2, currency = $3, timezone = $4, token_encrypted = COALESCE($5, token_encrypted),
            owner_user_id = $6, active = $7, fail_count = 0 WHERE id = $1`,
    [id, a.name, a.currency, a.timezone, a.tokenEncrypted ?? null, a.ownerUserId, a.active],
  );
}

export async function campaignsUsing(db, id) {
  return (await db.query("SELECT count(*)::int AS n FROM campaigns WHERE fb_account_id = $1 AND cost_mode = 'facebook'", [id])).rows[0].n;
}

export async function removeAccount(db, id) {
  await db.query('DELETE FROM fb_accounts WHERE id = $1', [id]);
}

/** Adds the account (and, for a buyer, ownership) condition on fb_costs `c`. */
function spendWhere(scope, { account, from, to }, params) {
  const where = [];
  const own = ownAccounts(scope, params);
  if (own) where.push(`c.ad_account_id IN (SELECT a.ad_account_id FROM fb_accounts a WHERE ${own})`);
  if (account) {
    params.push(account);
    where.push(`c.ad_account_id = (SELECT ad_account_id FROM fb_accounts WHERE id = $${params.length})`);
  }
  if (from) {
    params.push(from);
    where.push(`c.date >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    where.push(`c.date <= $${params.length}`);
  }
  return where.length ? `WHERE ${where.join(' AND ')}` : '';
}

export async function costs(db, scope, filter) {
  const params = [];
  const where = spendWhere(scope, filter, params);
  const { rows } = await db.query(
    `SELECT to_char(c.date, 'YYYY-MM-DD') AS date, c.adset_id, c.adset_name, c.fb_campaign_name, c.spend::float AS spend,
            c.currency, c.spend_inr::float AS spend_inr, c.impressions::float AS impressions, c.clicks::float AS fb_clicks,
            (SELECT count(*)::int FROM clicks k WHERE k.adset_id = c.adset_id AND k.cost_mode = 'facebook' AND NOT k.is_bot
                AND k.created_at >= (c.date)::timestamp AT TIME ZONE (SELECT report_tz())
                AND k.created_at < (c.date + 1)::timestamp AT TIME ZONE (SELECT report_tz())) AS tracked_clicks
       FROM fb_costs c ${where} ORDER BY c.date DESC, c.spend DESC, c.adset_id LIMIT 2000`,
    params,
  );
  return rows;
}

export async function unattributed(db, scope, filter) {
  const params = [];
  const where = spendWhere(scope, filter, params);
  const { rows } = await db.query(
    `SELECT to_char(c.date, 'YYYY-MM-DD') AS date, c.adset_id, c.adset_name, c.fb_campaign_name, u.spend_inr::float AS spend_inr,
            c.spend::float AS spend, c.currency, u.reason
       FROM fb_unattributed u JOIN fb_costs c ON c.adset_id = u.adset_id AND c.date = u.date
       ${where} ORDER BY c.date DESC, u.spend_inr DESC LIMIT 500`,
    params,
  );
  return rows;
}

export async function syncLog(db, scope) {
  const params = [];
  const own = ownAccounts(scope, params);
  const { rows } = await db.query(
    `SELECT l.at, a.name, l.ok, l.rows, l.message FROM fb_sync_log l JOIN fb_accounts a ON a.ad_account_id = l.ad_account_id
      ${own ? `WHERE ${own}` : ''} ORDER BY l.at DESC LIMIT 50`,
    params,
  );
  return rows;
}

// ── Conversions API ─────────────────────────────────────────────

/** The pixel and token a campaign sends with: its saved pixel if it has one, else its own. */
export async function capiSettings(db, campaignId) {
  const { rows } = await db.query(
    `SELECT COALESCE(p.pixel_id, c.capi_pixel_id) AS capi_pixel_id,
            COALESCE(p.token_encrypted, c.capi_token_encrypted) AS capi_token_encrypted,
            c.capi_event_map, c.capi_test_code, c.fb_pixel_id, p.name AS fb_pixel_name
       FROM campaigns c LEFT JOIN fb_pixels p ON p.id = c.fb_pixel_id WHERE c.id = $1`,
    [campaignId],
  );
  return rows[0] ?? null;
}

export async function saveCapiSettings(db, campaignId, s) {
  await db.query(
    `UPDATE campaigns SET capi_pixel_id = $2, capi_token_encrypted = $3, capi_event_map = $4, capi_test_code = $5,
            fb_pixel_id = $6, updated_at = now()
      WHERE id = $1`,
    [campaignId, s.pixelId, s.tokenEncrypted, JSON.stringify(s.eventMap), s.testCode, s.fbPixelId ?? null],
  );
}

// ── Saved pixels ────────────────────────────────────────────────

const PIXEL = `
  SELECT p.id, p.pixel_id, p.name, p.created_at,
         (SELECT count(*)::int FROM campaigns c WHERE c.fb_pixel_id = p.id) AS campaigns
    FROM fb_pixels p`;

export async function listPixels(db) {
  return (await db.query(`${PIXEL} ORDER BY p.name, p.id`)).rows;
}

export async function getPixel(db, id) {
  return (await db.query(`${PIXEL} WHERE p.id = $1`, [id])).rows[0] ?? null;
}

export async function createPixel(db, p) {
  const { rows } = await db.query('INSERT INTO fb_pixels (pixel_id, name, token_encrypted) VALUES ($1, $2, $3) RETURNING id', [p.pixelId, p.name, p.tokenEncrypted]);
  return rows[0].id;
}

export async function updatePixel(db, id, p) {
  await db.query('UPDATE fb_pixels SET name = $2, token_encrypted = COALESCE($3, token_encrypted) WHERE id = $1', [id, p.name, p.tokenEncrypted ?? null]);
}

export async function removePixel(db, id) {
  await db.query('DELETE FROM fb_pixels WHERE id = $1', [id]);
}

/** Ad account IDs already connected, for the "connect from a token" list. */
export async function connectedAccountIds(db) {
  return new Set((await db.query('SELECT ad_account_id FROM fb_accounts')).rows.map((r) => r.ad_account_id));
}

export async function logCapi(db, e) {
  await db.query(
    `INSERT INTO capi_log (conversion_id, campaign_id, event_name, event_id, request, http_status, response, error, skipped, ok, attempt)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [e.conversionId ?? null, e.campaignId ?? null, e.eventName, e.eventId, e.request ? JSON.stringify(e.request) : null,
      e.httpStatus ?? null, e.response ?? null, e.error ?? null, e.skipped ?? null, e.ok ?? false, e.attempt ?? 1],
  );
}

export async function capiLog(db, scope, { campaignId, from, to, tz, page }) {
  const params = [];
  const where = [];
  const own = campaignWhere(scope, 'c', params);
  if (own) where.push(own);
  if (campaignId) {
    params.push(campaignId);
    where.push(`l.campaign_id = $${params.length}`);
  }
  dateRangeSql('l.sent_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT l.id, l.sent_at, l.conversion_id, l.campaign_id, c.name AS campaign_name, l.event_name, l.event_id, l.request,
            l.http_status, l.response, l.error, l.skipped, l.ok, l.attempt
       FROM capi_log l LEFT JOIN campaigns c ON c.id = l.campaign_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY l.sent_at DESC, l.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}

export async function prune(db) {
  await db.query("DELETE FROM capi_log WHERE sent_at < now() - interval '2 months'");
  await db.query("DELETE FROM fb_sync_log WHERE at < now() - interval '2 months'");
}

// ── Backups ─────────────────────────────────────────────────────

export async function listBackups(db, limit = 40) {
  const { rows } = await db.query(
    `SELECT id, started_at, finished_at, size_bytes::float AS size_bytes, location, restore_checked_at, restore_error, ok, error
       FROM backups ORDER BY started_at DESC, id DESC LIMIT $1`,
    [limit],
  );
  return rows;
}
