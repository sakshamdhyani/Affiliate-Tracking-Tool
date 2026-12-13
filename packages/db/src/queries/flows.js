import { withTransaction } from '../helpers.js';

const FLOW_COLS = `id, campaign_id, name, type, position, weight, match_all, filters, schema, redirect_url, action, active`;

/** Attaches `targets` ([{id, weight, landing, offer}]) to each flow row. */
async function withTargets(db, flows) {
  if (!flows.length) return flows;
  const { rows } = await db.query(
    `SELECT t.id, t.flow_id, t.weight,
            CASE WHEN l.id IS NULL THEN NULL ELSE jsonb_build_object('id', l.id, 'name', l.name, 'type', l.type, 'url', l.url, 'folder', l.folder) END AS landing,
            CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'name', o.name, 'type', o.type, 'url', o.url, 'folder', o.folder,
                    'cap_daily', o.cap_daily, 'cap_timezone', o.cap_timezone, 'alt_offer_id', o.alt_offer_id,
                    'monitor_down', o.monitor_down, 'redirect_type', o.redirect_type, 'network_parameters', n.offer_parameters) END AS offer
       FROM flow_targets t
       LEFT JOIN landings l ON l.id = t.landing_id
       LEFT JOIN offers o ON o.id = t.offer_id
       LEFT JOIN networks n ON n.id = o.network_id
      WHERE t.flow_id = ANY($1::int[]) ORDER BY t.id`,
    [flows.map((f) => f.id)],
  );
  return flows.map((f) => ({
    ...f,
    targets: rows.filter((t) => t.flow_id === f.id).map(({ flow_id, ...t }) => t),
  }));
}

export async function listForCampaign(db, campaignId) {
  const { rows } = await db.query(
    `SELECT ${FLOW_COLS} FROM flows WHERE campaign_id = $1
      ORDER BY CASE type WHEN 'forced' THEN 0 WHEN 'regular' THEN 1 ELSE 2 END, position, id`,
    [campaignId],
  );
  return withTargets(db, rows);
}

/** Every flow with its targets, in routing order (for the click server's snapshot). */
export async function listAll(db) {
  const { rows } = await db.query(
    `SELECT ${FLOW_COLS} FROM flows ORDER BY CASE type WHEN 'forced' THEN 0 WHEN 'regular' THEN 1 ELSE 2 END, position, id`,
  );
  return withTargets(db, rows);
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT ${FLOW_COLS} FROM flows WHERE id = $1`, [id]);
  return (await withTargets(db, rows))[0] ?? null;
}

async function writeTargets(tx, flowId, targets) {
  await tx.query('DELETE FROM flow_targets WHERE flow_id = $1', [flowId]);
  for (const t of targets) {
    await tx.query(`INSERT INTO flow_targets (flow_id, landing_id, offer_id, weight) VALUES ($1, $2, $3, $4)`, [
      flowId, t.landing_id ?? null, t.offer_id ?? null, t.weight,
    ]);
  }
}

const values = (f) => [
  f.name, f.type, f.position, f.weight, f.match_all, JSON.stringify(f.filters), f.schema,
  f.schema === 'redirect' ? f.redirect_url : null,
  f.schema === 'action' ? JSON.stringify(f.action) : null,
  f.active,
];

export async function create(db, campaignId, f) {
  return withTransaction(db, async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO flows (campaign_id, name, type, position, weight, match_all, filters, schema, redirect_url, action, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [campaignId, ...values(f)],
    );
    await writeTargets(tx, rows[0].id, f.schema === 'targets' ? f.targets : []);
    return get(tx, rows[0].id);
  });
}

export async function update(db, id, f) {
  return withTransaction(db, async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE flows SET name = $2, type = $3, position = $4, weight = $5, match_all = $6, filters = $7,
              schema = $8, redirect_url = $9, action = $10, active = $11, updated_at = now() WHERE id = $1`,
      [id, ...values(f)],
    );
    if (!rowCount) return null;
    await writeTargets(tx, id, f.schema === 'targets' ? f.targets : []);
    return get(tx, id);
  });
}

export async function remove(db, id) {
  const { rowCount } = await db.query('DELETE FROM flows WHERE id = $1', [id]);
  return rowCount > 0;
}

/** Sets position = index for the listed flow ids (must all belong to the campaign). */
export async function reorder(db, campaignId, ids) {
  return withTransaction(db, async (tx) => {
    const { rows } = await tx.query('SELECT id FROM flows WHERE campaign_id = $1', [campaignId]);
    const own = new Set(rows.map((r) => r.id));
    if (ids.some((id) => !own.has(id))) return false;
    for (const [i, id] of ids.entries()) await tx.query('UPDATE flows SET position = $2 WHERE id = $1', [id, i]);
    return true;
  });
}

/** True if a flow action sends traffic to this campaign (used to refuse deleting it). */
export async function countActionsTargeting(db, campaignId) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM flows WHERE schema = 'action' AND action->>'type' = 'campaign' AND (action->>'campaign_id')::int = $1`,
    [campaignId],
  );
  return rows[0].n;
}
