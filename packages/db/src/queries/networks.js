// Affiliate networks and groups (release plan v1.7).
export const GROUP_ENTITIES = ['campaign', 'offer', 'landing', 'source'];

const COLS = 'id, name, offer_parameters, notes, created_at, updated_at';

export async function list(db) {
  const { rows } = await db.query(
    `SELECT n.id, n.name, n.offer_parameters, n.notes, n.created_at, n.updated_at,
            (SELECT count(*)::int FROM offers o WHERE o.network_id = n.id) AS offer_count
       FROM networks n ORDER BY n.id DESC`,
  );
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM networks WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function create(db, d) {
  const { rows } = await db.query(
    `INSERT INTO networks (name, offer_parameters, notes) VALUES ($1, $2, $3) RETURNING ${COLS}`,
    [d.name, d.offer_parameters ?? '', d.notes ?? ''],
  );
  return rows[0];
}

export async function update(db, id, d) {
  const { rows } = await db.query(
    `UPDATE networks SET name = $2, offer_parameters = $3, notes = $4, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, d.name, d.offer_parameters ?? '', d.notes ?? ''],
  );
  return rows[0] ?? null;
}

export async function remove(db, id) {
  const { rowCount } = await db.query('DELETE FROM networks WHERE id = $1', [id]);
  return rowCount > 0;
}

/** Every group assignment: [{entity, entity_id, name}]. Rows of deleted records are harmless and simply never matched. */
export async function listGroups(db) {
  const { rows } = await db.query('SELECT entity, entity_id, name FROM entity_groups ORDER BY entity, entity_id');
  return rows;
}

/** Sets a group; an empty name removes it. */
export async function setGroup(db, entity, id, name) {
  if (!name) {
    await db.query('DELETE FROM entity_groups WHERE entity = $1 AND entity_id = $2', [entity, id]);
    return null;
  }
  await db.query(
    `INSERT INTO entity_groups (entity, entity_id, name) VALUES ($1, $2, $3)
     ON CONFLICT (entity, entity_id) DO UPDATE SET name = EXCLUDED.name`,
    [entity, id, name],
  );
  return name;
}

/** Does the record exist? Used before a group is set. */
export async function exists(db, entity, id) {
  const table = { campaign: 'campaigns', offer: 'offers', landing: 'landings', source: 'sources' }[entity];
  if (!table) return false;
  const { rowCount } = await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
  return rowCount > 0;
}
