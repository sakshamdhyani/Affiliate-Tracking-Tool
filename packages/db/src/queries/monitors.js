// Page monitors (release plan v0.5). A buyer has the monitors of their own flows and offers.
import { requireScope, seesAll } from '../scope.js';

const SELECT = `
  SELECT m.id, m.flow_id, f.name AS flow_name, f.campaign_id, c.name AS campaign_name, f.active AS flow_active,
         m.offer_id, o.name AS offer_name, o.monitor_down AS offer_down, m.url, m.check_type, m.check_value,
         m.interval_min, m.action, m.webhook_url, m.active, m.fail_count, m.last_status, m.last_checked_at,
         (SELECT r.ms FROM monitor_results r WHERE r.monitor_id = m.id ORDER BY r.at DESC LIMIT 1) AS last_ms
    FROM monitors m
    LEFT JOIN flows f ON f.id = m.flow_id
    LEFT JOIN campaigns c ON c.id = f.campaign_id
    LEFT JOIN offers o ON o.id = m.offer_id`;

function ownWhere(scope, params) {
  if (seesAll(scope)) return null;
  if (requireScope(scope).role !== 'buyer') return 'false';
  params.push(scope.userId);
  return `(c.owner_user_id = $${params.length} OR o.created_by = $${params.length})`;
}

export async function list(db, scope) {
  const params = [];
  const own = ownWhere(scope, params);
  const { rows } = await db.query(`${SELECT} ${own ? `WHERE ${own}` : ''} ORDER BY m.id`, params);
  return rows;
}

export async function get(db, scope, id) {
  const params = [id];
  const own = ownWhere(scope, params);
  const { rows } = await db.query(`${SELECT} WHERE m.id = $1 ${own ? `AND ${own}` : ''}`, params);
  return rows[0] ?? null;
}

const values = (m) => [
  m.flow_id ?? null, m.offer_id ?? null, m.url, m.check_type, m.check_type === 'status_200' ? null : m.check_value,
  m.interval_min, m.action, m.webhook_url ?? null, m.active,
];

export async function create(db, m) {
  const { rows } = await db.query(
    `INSERT INTO monitors (flow_id, offer_id, url, check_type, check_value, interval_min, action, webhook_url, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    values(m),
  );
  return rows[0].id;
}

/** A changed monitor starts again: its next check is due at once. */
export async function update(db, id, m) {
  await db.query(
    `UPDATE monitors SET flow_id = $2, offer_id = $3, url = $4, check_type = $5, check_value = $6, interval_min = $7,
            action = $8, webhook_url = $9, active = $10, fail_count = 0, last_status = NULL, last_checked_at = NULL
      WHERE id = $1`,
    [id, ...values(m)],
  );
}

export async function remove(db, id) {
  await db.query('DELETE FROM monitors WHERE id = $1', [id]);
}

export async function results(db, id, limit = 100) {
  const { rows } = await db.query(
    'SELECT at, ok, http_status, ms, error FROM monitor_results WHERE monitor_id = $1 ORDER BY at DESC LIMIT $2',
    [id, limit],
  );
  return rows;
}

export async function due(db, now = new Date()) {
  const { rows } = await db.query(
    `${SELECT} WHERE m.active AND (m.last_checked_at IS NULL
       OR m.last_checked_at <= $1::timestamptz - make_interval(mins => m.interval_min) + interval '10 seconds')
     ORDER BY m.last_checked_at NULLS FIRST`,
    [now],
  );
  return rows;
}

export async function record(db, id, { ok, httpStatus, ms, error, failCount, status }, now = new Date()) {
  await db.query(
    `INSERT INTO monitor_results (monitor_id, at, ok, http_status, ms, error) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, now, ok, httpStatus, ms, error],
  );
  await db.query('UPDATE monitors SET fail_count = $2, last_status = $3, last_checked_at = $4 WHERE id = $1', [id, failCount, status, now]);
}

export async function turnFlowOff(db, flowId) {
  await db.query('UPDATE flows SET active = false, updated_at = now() WHERE id = $1', [flowId]);
}

export async function switchOfferOff(db, offerId) {
  await db.query('UPDATE offers SET monitor_down = true, updated_at = now() WHERE id = $1', [offerId]);
}

/** Results are kept 2 months, like other logs. */
export async function prune(db) {
  await db.query(`DELETE FROM monitor_results WHERE at < now() - interval '2 months'`);
}
