// Audit log (release plan v0.5): who changed what, kept 12 months.
import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';

export const AUDIT_MONTHS = 12;

// What a record looked like, by entity. `id` narrows to one record; without it the whole small table is read.
const SOURCES = {
  campaign: 'SELECT * FROM campaigns WHERE id = $1',
  fb_account: 'SELECT id, ad_account_id, name, currency, timezone, token_encrypted, owner_user_id, active FROM fb_accounts WHERE id = $1',
  fb_pixel: 'SELECT id, pixel_id, name, token_encrypted FROM fb_pixels WHERE id = $1',
  fb_settings: "SELECT value AS api_version FROM settings WHERE key = 'fb_api_version'",
  offer: 'SELECT * FROM offers WHERE id = $1',
  network: 'SELECT * FROM networks WHERE id = $1',
  landing: 'SELECT * FROM landings WHERE id = $1',
  flow: `SELECT f.*, (SELECT jsonb_agg(jsonb_build_object('landing_id', t.landing_id, 'offer_id', t.offer_id, 'weight', t.weight) ORDER BY t.id)
           FROM flow_targets t WHERE t.flow_id = f.id) AS targets FROM flows f WHERE f.id = $1`,
  flow_order: `SELECT jsonb_agg(id ORDER BY position, id) AS flow_ids FROM flows WHERE campaign_id = $1`,
  campaign_postback: 'SELECT * FROM campaign_postbacks WHERE id = $1',
  source: 'SELECT * FROM sources WHERE id = $1',
  payout_rule: 'SELECT * FROM payout_rules WHERE id = $1',
  domain: 'SELECT * FROM domains WHERE id = $1',
  user: 'SELECT * FROM users WHERE id = $1',
  monitor: 'SELECT id, flow_id, offer_id, url, check_type, check_value, interval_min, action, webhook_url, active FROM monitors WHERE id = $1',
  bot_ip: 'SELECT * FROM bot_ips WHERE id = $1',
  bot_user_agent: 'SELECT * FROM bot_user_agents WHERE id = $1',
  saved_report: 'SELECT * FROM saved_reports WHERE id = $1',
  settings: 'SELECT jsonb_object_agg(key, value) AS settings FROM settings',
  currency_rates: `SELECT jsonb_object_agg(currency || ' ' || date, rate_to_inr) AS rates FROM currency_rates`,
  conversion_types: `SELECT jsonb_object_agg(status, next_statuses) AS next_statuses FROM conversion_types`,
  alert_settings: 'SELECT telegram_bot_token, chat_ids, enabled FROM alert_settings WHERE id = 1',
};

export async function snapshot(db, entity, id = null) {
  const sql = SOURCES[entity];
  if (!sql) return null;
  if (sql.includes('$1') && !id) return null;
  const { rows } = await db.query(`SELECT to_jsonb(x) AS row FROM (${sql}) x`, sql.includes('$1') ? [id] : []);
  return rows[0]?.row ?? null;
}

export async function insert(db, { userId, email, ip, entity, entityId, action, diff }) {
  await db.query(
    `INSERT INTO audit_log (user_id, user_email, ip, entity, entity_id, action, diff) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [userId, email, ip, entity, entityId === null || entityId === undefined ? null : String(entityId), action, JSON.stringify(diff)],
  );
}

export async function list(db, { userId, entity, from, to, tz, page }) {
  const where = [];
  const params = [];
  const eq = (col, v) => {
    params.push(v);
    where.push(`${col} = $${params.length}`);
  };
  if (userId) eq('user_id', userId);
  if (entity) eq('entity', entity);
  dateRangeSql('at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT id, at, user_id, user_email, host(ip) AS ip, entity, entity_id, action, diff FROM audit_log
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}

export async function prune(db) {
  const { rowCount } = await db.query(`DELETE FROM audit_log WHERE at < now() - make_interval(months => $1)`, [AUDIT_MONTHS]);
  return rowCount;
}
