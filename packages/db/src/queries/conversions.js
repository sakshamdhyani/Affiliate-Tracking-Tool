import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';

/** Locks and returns the conversion for (subid, tid), or null. Use inside a transaction. */
export async function getForUpdate(client, subid, tid) {
  const { rows } = await client.query(
    `SELECT id, subid, tid, status, payout, currency
       FROM conversions WHERE subid = $1 AND tid = $2 FOR UPDATE`,
    [subid, tid],
  );
  return rows[0] ?? null;
}

/**
 * Inserts a new conversion. Returns the row, or null if a concurrent request
 * inserted the same (subid, tid) first.
 */
export async function insertIfAbsent(client, c) {
  const { rows } = await client.query(
    `INSERT INTO conversions (subid, tid, status, payout, currency, campaign_id, offer_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (subid, tid) DO NOTHING
     RETURNING id, status`,
    [c.subid, c.tid, c.status, c.payout, c.currency, c.campaignId, c.offerId],
  );
  return rows[0] ?? null;
}

/** Updates status and, when given, payout/currency. */
export async function update(client, id, { status, payout, currency }) {
  await client.query(
    `UPDATE conversions
        SET status = $2,
            payout = COALESCE($3, payout),
            currency = COALESCE($4, currency),
            updated_at = now()
      WHERE id = $1`,
    [id, status, payout, currency],
  );
}

export async function list(db, { campaignId, status, from, to, tz, page }) {
  const where = [];
  const params = [];
  if (campaignId) {
    params.push(campaignId);
    where.push(`v.campaign_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`v.status = $${params.length}`);
  }
  dateRangeSql('v.created_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT v.id, v.subid, v.tid, v.status, v.payout, v.currency, v.campaign_id,
            c.name AS campaign_name, v.offer_id, v.created_at, v.updated_at
       FROM conversions v
       LEFT JOIN campaigns c ON c.id = v.campaign_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY v.created_at DESC, v.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}
