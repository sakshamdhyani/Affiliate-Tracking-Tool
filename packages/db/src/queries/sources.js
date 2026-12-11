import { requireScope, seesAll } from '../scope.js';

const COLS = `id, name, type, mapping, postback_url, postback_method, postback_statuses, active, created_at, updated_at`;

// An affiliate's postback URL can carry their secrets: only the admin and that affiliate see it.
const forScope = (scope, row) => (row && !seesAll(scope) && scope.sourceId !== row.id ? { ...row, postback_url: null } : row);

export async function list(db, scope) {
  const own = requireScope(scope).role === 'affiliate';
  const { rows } = await db.query(
    `SELECT ${COLS} FROM sources ${own ? 'WHERE id = $1' : ''} ORDER BY id DESC`,
    own ? [scope.sourceId] : [],
  );
  return rows.map((r) => forScope(scope, r));
}

export async function get(db, scope, id) {
  if (requireScope(scope).role === 'affiliate' && id !== scope.sourceId) return null;
  const { rows } = await db.query(`SELECT ${COLS} FROM sources WHERE id = $1`, [id]);
  return forScope(scope, rows[0] ?? null);
}

/** An affiliate's own postback settings: the source always comes from the scope, never from the request. */
export async function updatePostback(db, scope, { url, method, statuses }) {
  const { rows } = await db.query(
    `UPDATE sources SET postback_url = $2, postback_method = $3, postback_statuses = $4, updated_at = now()
      WHERE id = $1 RETURNING ${COLS}`,
    [requireScope(scope).sourceId, url, method, statuses],
  );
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
