const COLS = 'id, host, is_admin, index_campaign_id, catch_404, dns_status, ssl_status, last_checked_at, created_at';

export async function list(db) {
  const { rows } = await db.query(`SELECT ${COLS} FROM domains ORDER BY is_admin, host`);
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM domains WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function findByHost(db, host) {
  const { rows } = await db.query(`SELECT ${COLS} FROM domains WHERE host = lower($1)`, [host]);
  return rows[0] ?? null;
}

/** First tracking (non-admin) domain, used for previews and the postback URL. */
export async function firstTracking(db) {
  const { rows } = await db.query(
    `SELECT id, host FROM domains WHERE NOT is_admin ORDER BY id LIMIT 1`,
  );
  return rows[0] ?? null;
}

export async function upsert(db, { host, isAdmin = false }) {
  const { rows } = await db.query(
    `INSERT INTO domains (host, is_admin) VALUES (lower($1), $2)
     ON CONFLICT (host) DO UPDATE SET is_admin = EXCLUDED.is_admin
     RETURNING ${COLS}`,
    [host, isAdmin],
  );
  return rows[0];
}

export async function create(db, { host, indexCampaignId = null, catch404 = false }) {
  const { rows } = await db.query(
    `INSERT INTO domains (host, index_campaign_id, catch_404) VALUES (lower($1), $2, $3) RETURNING ${COLS}`,
    [host, indexCampaignId, catch404],
  );
  return rows[0];
}

/** Changing the host resets the DNS and SSL status until the next check. */
export async function update(db, id, { host, indexCampaignId = null, catch404 = false }) {
  const { rows } = await db.query(
    `UPDATE domains SET host = lower($2), index_campaign_id = $3, catch_404 = $4,
            dns_status = CASE WHEN host = lower($2) THEN dns_status ELSE 'waiting' END,
            ssl_status = CASE WHEN host = lower($2) THEN ssl_status ELSE 'pending' END,
            last_checked_at = CASE WHEN host = lower($2) THEN last_checked_at END
      WHERE id = $1 RETURNING ${COLS}`,
    [id, host, indexCampaignId, catch404],
  );
  return rows[0] ?? null;
}

export async function setStatus(db, id, { dnsStatus, sslStatus }) {
  const { rows } = await db.query(
    `UPDATE domains SET dns_status = $2, ssl_status = $3, last_checked_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, dnsStatus, sslStatus],
  );
  return rows[0] ?? null;
}

export async function remove(db, id) {
  const { rowCount } = await db.query('DELETE FROM domains WHERE id = $1', [id]);
  return rowCount > 0;
}
