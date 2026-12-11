import { pageArgs, pageResult } from '../helpers.js';
import { trafficWhere } from '../scope.js';

export async function insert(db, { method, query, body, ip, outcome, error }) {
  await db.query(
    `INSERT INTO postback_in_log (method, query, body, ip, outcome, error)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [method, JSON.stringify(query ?? {}), JSON.stringify(body ?? {}), ip, outcome, error ?? null],
  );
}

export async function list(db, scope, { outcome, page }) {
  const where = [];
  const params = [];
  // The log has no campaign: a buyer sees the postbacks that belong to their conversions.
  const own = trafficWhere(scope, 'v', params);
  if (own) where.push(`COALESCE(query->>'subid', body->>'subid') IN (SELECT v.subid FROM conversions v WHERE ${own})`);
  if (outcome === 'error') {
    where.push(`outcome = 'error'`);
  } else if (outcome === 'ok') {
    where.push(`outcome <> 'error'`);
  } else if (outcome) {
    params.push(outcome);
    where.push(`outcome = $${params.length}`);
  }
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT id, received_at, method, query, body, host(ip) AS ip, outcome, error
       FROM postback_in_log
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY received_at DESC, id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}
