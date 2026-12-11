const COLS = 'id, campaign_id, url, method, statuses, active';

export async function list(db, campaignId) {
  const { rows } = await db.query(`SELECT ${COLS} FROM campaign_postbacks WHERE campaign_id = $1 ORDER BY id`, [campaignId]);
  return rows;
}

export async function get(db, campaignId, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM campaign_postbacks WHERE campaign_id = $1 AND id = $2`, [campaignId, id]);
  return rows[0] ?? null;
}

export async function create(db, campaignId, p) {
  const { rows } = await db.query(
    `INSERT INTO campaign_postbacks (campaign_id, url, method, statuses, active)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [campaignId, p.url, p.method, p.statuses, p.active],
  );
  return rows[0];
}

export async function update(db, campaignId, id, p) {
  const { rows } = await db.query(
    `UPDATE campaign_postbacks SET url = $3, method = $4, statuses = $5, active = $6
      WHERE campaign_id = $1 AND id = $2 RETURNING ${COLS}`,
    [campaignId, id, p.url, p.method, p.statuses, p.active],
  );
  return rows[0] ?? null;
}

export async function remove(db, campaignId, id) {
  const { rowCount } = await db.query('DELETE FROM campaign_postbacks WHERE campaign_id = $1 AND id = $2', [campaignId, id]);
  return rowCount > 0;
}
