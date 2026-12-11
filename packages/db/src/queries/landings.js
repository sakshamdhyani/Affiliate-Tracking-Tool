const COLS = 'id, name, type, url, folder, created_at, updated_at';

export async function list(db) {
  const { rows } = await db.query(
    `SELECT l.id, l.name, l.type, l.url, l.folder, l.created_at, l.updated_at,
            (SELECT count(DISTINCT f.campaign_id)::int FROM flow_targets t JOIN flows f ON f.id = t.flow_id
              WHERE t.landing_id = l.id) AS campaign_count
       FROM landings l ORDER BY l.id DESC`,
  );
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM landings WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function create(db, { name, type, url = null }) {
  const { rows } = await db.query(
    `INSERT INTO landings (name, type, url) VALUES ($1, $2, $3) RETURNING ${COLS}`,
    [name, type, type === 'redirect' ? url : null],
  );
  return rows[0];
}

export async function update(db, id, { name, type, url }) {
  const { rows } = await db.query(
    `UPDATE landings SET name = $2, type = $3, url = $4,
            folder = CASE WHEN $3 = 'local' THEN folder ELSE NULL END, updated_at = now()
      WHERE id = $1 RETURNING ${COLS}`,
    [id, name, type, type === 'redirect' ? url : null],
  );
  return rows[0] ?? null;
}

export async function setFolder(db, id, folder) {
  const { rows } = await db.query(`UPDATE landings SET folder = $2, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, folder]);
  return rows[0] ?? null;
}

export async function remove(db, id) {
  const { rowCount } = await db.query('DELETE FROM landings WHERE id = $1', [id]);
  return rowCount > 0;
}
