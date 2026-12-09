import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';

export async function insert(db, click) {
  await db.query(
    `INSERT INTO clicks (subid, campaign_id, offer_id, ip, user_agent, referrer, params)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      click.subid,
      click.campaignId,
      click.offerId,
      click.ip,
      click.userAgent,
      click.referrer,
      JSON.stringify(click.params ?? {}),
    ],
  );
}

export async function findBySubid(db, subid) {
  const { rows } = await db.query(
    `SELECT subid, created_at, campaign_id, offer_id
       FROM clicks WHERE subid = $1
      ORDER BY created_at DESC LIMIT 1`,
    [subid],
  );
  return rows[0] ?? null;
}

/** Click log: 50 per page, newest first. */
export async function list(db, { campaignId, from, to, tz, page }) {
  const where = [];
  const params = [];
  if (campaignId) {
    params.push(campaignId);
    where.push(`k.campaign_id = $${params.length}`);
  }
  dateRangeSql('k.created_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT k.subid, k.created_at, k.campaign_id, c.name AS campaign_name, k.offer_id,
            host(k.ip) AS ip, k.user_agent, k.referrer, k.params
       FROM clicks k
       LEFT JOIN campaigns c ON c.id = k.campaign_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY k.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}
