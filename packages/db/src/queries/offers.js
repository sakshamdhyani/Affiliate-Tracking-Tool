import { canEdit, requireScope } from '../scope.js';

const COLS = `id, name, type, url, folder, created_by, monitor_down, default_revenue::float AS default_revenue, default_revenue_currency,
  cap_daily, cap_timezone, alt_offer_id, network_id, countries, redirect_type, created_at, updated_at`;

// Conversions counted against today's cap (the day in the offer's time zone): new ones that counted when created.
const CAP_TODAY = `
  SELECT count(*)::int FROM conversions v
    JOIN conversion_history h ON h.conversion_id = v.id AND h.from_status IS NULL
    JOIN conversion_types t ON t.status = h.to_status AND t.counts_conversion
   WHERE v.offer_id = o.id
     AND v.created_at >= date_trunc('day', now() AT TIME ZONE o.cap_timezone) AT TIME ZONE o.cap_timezone`;

/** Offers with a daily cap and how much of it is used today (the counters are rebuilt from this). */
export async function capUsage(db, id = null) {
  const { rows } = await db.query(
    `SELECT o.id, o.cap_daily, o.cap_timezone, (${CAP_TODAY}) AS used FROM offers o
      WHERE o.cap_daily IS NOT NULL AND ($1::int IS NULL OR o.id = $1)`,
    [id],
  );
  return rows;
}

/** Marks what the person may change; another buyer's offer is usable but its URL is not shown. */
const forScope = (scope, row) => {
  if (!row) return row;
  const editable = canEdit(scope, row.created_by);
  return { ...row, editable, url: editable ? row.url : null };
};

export async function list(db, scope) {
  requireScope(scope);
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.type, o.url, o.folder, o.created_at, o.updated_at, o.created_by, o.monitor_down,
            o.default_revenue::float AS default_revenue, o.default_revenue_currency, o.cap_daily, o.cap_timezone, o.alt_offer_id, o.network_id, o.countries, o.redirect_type,
            CASE WHEN o.cap_daily IS NULL THEN NULL ELSE (${CAP_TODAY}) END AS cap_today,
            (SELECT count(DISTINCT f.campaign_id)::int FROM flow_targets t JOIN flows f ON f.id = t.flow_id WHERE t.offer_id = o.id) AS campaign_count
       FROM offers o ORDER BY o.id DESC`,
  );
  return rows.map((r) => forScope(scope, r));
}

/** What routing needs of every offer (alternative offers of a cap need not be in any flow). */
export async function listForRouting(db) {
  // The click server adds the network's parameters to a redirect offer's URL when it sends the visitor.
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.type, o.url, o.folder, o.cap_daily, o.cap_timezone, o.alt_offer_id, o.monitor_down, o.redirect_type,
            n.offer_parameters AS network_parameters
       FROM offers o LEFT JOIN networks n ON n.id = o.network_id`,
  );
  return rows;
}

export async function get(db, scope, id) {
  requireScope(scope);
  const { rows } = await db.query(`SELECT ${COLS} FROM offers WHERE id = $1`, [id]);
  return forScope(scope, rows[0] ?? null);
}

const settingsValues = (d) => [
  d.default_revenue ?? null,
  d.default_revenue === null || d.default_revenue === undefined ? null : (d.default_revenue_currency ?? 'INR'),
  d.cap_daily ?? null,
  d.cap_timezone ?? 'Asia/Kolkata',
  d.alt_offer_id ?? null,
  d.network_id ?? null,
  d.countries ?? [],
  d.redirect_type ?? '302',
];

export async function create(db, scope, d) {
  requireScope(scope);
  const { rows } = await db.query(
    `INSERT INTO offers (name, type, url, default_revenue, default_revenue_currency, cap_daily, cap_timezone, alt_offer_id, network_id, countries, redirect_type, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${COLS}`,
    [d.name, d.type, d.type === 'redirect' ? d.url : null, ...settingsValues(d), scope.userId],
  );
  return forScope(scope, rows[0]);
}

// The three changes below are only called after get() has shown the offer is editable.
export async function update(db, id, d) {
  const { rows } = await db.query(
    `UPDATE offers
        SET name = $2, type = $3, url = $4,
            folder = CASE WHEN $3 = 'local' THEN folder ELSE NULL END,
            default_revenue = $5, default_revenue_currency = $6, cap_daily = $7, cap_timezone = $8, alt_offer_id = $9, network_id = $10, countries = $11, redirect_type = $12,
            updated_at = now()
      WHERE id = $1
      RETURNING ${COLS}`,
    [id, d.name, d.type, d.type === 'redirect' ? d.url : null, ...settingsValues(d)],
  );
  return rows[0] ?? null;
}

export async function setFolder(db, id, folder) {
  const { rows } = await db.query(
    `UPDATE offers SET folder = $2, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, folder],
  );
  return rows[0] ?? null;
}

export async function countCampaigns(db, id) {
  const { rows } = await db.query(`SELECT count(DISTINCT f.campaign_id)::int AS n FROM flow_targets t JOIN flows f ON f.id = t.flow_id WHERE t.offer_id = $1`, [id]);
  return rows[0].n;
}

/** Turns an offer switched off by page monitoring back on. */
export async function restore(db, id) {
  const { rowCount } = await db.query('UPDATE offers SET monitor_down = false, updated_at = now() WHERE id = $1', [id]);
  return rowCount > 0;
}

export async function remove(db, id) {
  const { rowCount } = await db.query(`DELETE FROM offers WHERE id = $1`, [id]);
  return rowCount > 0;
}
