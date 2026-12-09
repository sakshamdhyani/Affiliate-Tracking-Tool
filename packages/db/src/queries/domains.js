export async function list(db) {
  const { rows } = await db.query(
    `SELECT id, host, is_admin, created_at FROM domains ORDER BY is_admin, host`,
  );
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT id, host, is_admin, created_at FROM domains WHERE id = $1`, [id]);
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
     RETURNING id, host, is_admin, created_at`,
    [host, isAdmin],
  );
  return rows[0];
}
