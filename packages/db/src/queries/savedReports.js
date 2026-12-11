const COLS = 'id, name, definition, created_at';

export async function list(db, userId) {
  const { rows } = await db.query(`SELECT ${COLS} FROM saved_reports WHERE user_id = $1 ORDER BY name, id`, [userId]);
  return rows;
}

export async function create(db, userId, { name, definition }) {
  const { rows } = await db.query(
    `INSERT INTO saved_reports (user_id, name, definition) VALUES ($1, $2, $3) RETURNING ${COLS}`,
    [userId, name, JSON.stringify(definition)],
  );
  return rows[0];
}

export async function update(db, userId, id, { name, definition }) {
  const { rows } = await db.query(
    `UPDATE saved_reports SET name = $3, definition = $4 WHERE id = $2 AND user_id = $1 RETURNING ${COLS}`,
    [userId, id, name, JSON.stringify(definition)],
  );
  return rows[0] ?? null;
}

export async function remove(db, userId, id) {
  const { rowCount } = await db.query('DELETE FROM saved_reports WHERE id = $2 AND user_id = $1', [userId, id]);
  return rowCount > 0;
}
