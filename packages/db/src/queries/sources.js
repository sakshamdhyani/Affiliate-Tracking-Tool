const COLS = `id, name, type, mapping, postback_url, postback_method, postback_statuses, active, created_at, updated_at`;

export async function list(db) {
  const { rows } = await db.query(`SELECT ${COLS} FROM sources ORDER BY id DESC`);
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM sources WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function create(db, s) {
  const { rows } = await db.query(
    `INSERT INTO sources (name, type, mapping, postback_url, postback_method, postback_statuses, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLS}`,
    [s.name, s.type, JSON.stringify(s.mapping), s.postbackUrl, s.postbackMethod, s.postbackStatuses, s.active],
  );
  return rows[0];
}

export async function update(db, id, s) {
  const { rows } = await db.query(
    `UPDATE sources SET name = $2, type = $3, mapping = $4, postback_url = $5, postback_method = $6,
            postback_statuses = $7, active = $8, updated_at = now()
      WHERE id = $1 RETURNING ${COLS}`,
    [id, s.name, s.type, JSON.stringify(s.mapping), s.postbackUrl, s.postbackMethod, s.postbackStatuses, s.active],
  );
  return rows[0] ?? null;
}

export async function remove(db, id) {
  const { rowCount } = await db.query('DELETE FROM sources WHERE id = $1', [id]);
  return rowCount > 0;
}
