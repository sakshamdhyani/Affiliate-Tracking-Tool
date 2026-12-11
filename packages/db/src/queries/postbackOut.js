import { pageArgs, pageResult } from '../helpers.js';

export async function insertAttempt(db, a) {
  const { rows } = await db.query(
    `INSERT INTO postback_out_log
       (conversion_id, status, target_type, target_id, url, method, attempt, http_status, response, error, ok, will_retry)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [a.conversionId, a.status, a.targetType, a.targetId, a.url, a.method, a.attempt, a.httpStatus, a.response, a.error, a.ok, a.willRetry],
  );
  return rows[0].id;
}

export async function get(db, id) {
  const { rows } = await db.query('SELECT * FROM postback_out_log WHERE id = $1', [id]);
  return rows[0] ?? null;
}

const LIST_COLS = `l.id, l.conversion_id, l.status, l.target_type, l.target_id, l.url, l.method, l.attempt,
  l.http_status, l.response, l.error, l.ok, l.will_retry, l.sent_at`;

/** state: sent (2xx) | pending (failed, retry scheduled) | failed (failed, no more retries) */
export async function list(db, { state, target, conversionId, page }) {
  const where = [];
  const params = [];
  if (state === 'sent') where.push('l.ok');
  else if (state === 'pending') where.push('NOT l.ok AND l.will_retry');
  else if (state === 'failed') where.push('NOT l.ok AND NOT l.will_retry');
  if (target) {
    params.push(target);
    where.push(`l.target_type = $${params.length}`);
  }
  if (conversionId) {
    params.push(conversionId);
    where.push(`l.conversion_id = $${params.length}`);
  }
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT ${LIST_COLS} FROM postback_out_log l
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY l.sent_at DESC, l.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}

export async function forConversion(db, conversionId) {
  const { rows } = await db.query(
    `SELECT ${LIST_COLS} FROM postback_out_log l WHERE l.conversion_id = $1 ORDER BY l.sent_at, l.id`,
    [conversionId],
  );
  return rows;
}
