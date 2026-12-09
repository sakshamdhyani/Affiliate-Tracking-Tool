import { pageArgs, pageResult } from '../helpers.js';

export async function insert(db, { method, query, body, ip, outcome, error }) {
  await db.query(
    `INSERT INTO postback_in_log (method, query, body, ip, outcome, error)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [method, JSON.stringify(query ?? {}), JSON.stringify(body ?? {}), ip, outcome, error ?? null],
  );
}

export async function list(db, { outcome, page }) {
  const where = [];
  const params = [];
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
