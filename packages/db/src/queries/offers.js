const COLS = `id, name, type, url, folder, default_revenue::float AS default_revenue, default_revenue_currency,
  cap_daily, cap_timezone, alt_offer_id, created_at, updated_at`;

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

export async function list(db) {
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.type, o.url, o.folder, o.created_at, o.updated_at,
            o.default_revenue::float AS default_revenue, o.default_revenue_currency, o.cap_daily, o.cap_timezone, o.alt_offer_id,
            CASE WHEN o.cap_daily IS NULL THEN NULL ELSE (${CAP_TODAY}) END AS cap_today,
            (SELECT count(DISTINCT f.campaign_id)::int FROM flow_targets t JOIN flows f ON f.id = t.flow_id WHERE t.offer_id = o.id) AS campaign_count
       FROM offers o ORDER BY o.id DESC`,
  );
  return rows;
}

/** What routing needs of every offer (alternative offers of a cap need not be in any flow). */
export async function listForRouting(db) {
  const { rows } = await db.query('SELECT id, name, type, url, folder, cap_daily, cap_timezone, alt_offer_id FROM offers');
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM offers WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

const settingsValues = (d) => [
  d.default_revenue ?? null,
  d.default_revenue === null || d.default_revenue === undefined ? null : (d.default_revenue_currency ?? 'INR'),
  d.cap_daily ?? null,
  d.cap_timezone ?? 'Asia/Kolkata',
  d.alt_offer_id ?? null,
];

export async function create(db, d) {
  const { rows } = await db.query(
    `INSERT INTO offers (name, type, url, default_revenue, default_revenue_currency, cap_daily, cap_timezone, alt_offer_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLS}`,
    [d.name, d.type, d.type === 'redirect' ? d.url : null, ...settingsValues(d)],
  );
  return rows[0];
}

export async function update(db, id, d) {
  const { rows } = await db.query(
    `UPDATE offers
        SET name = $2, type = $3, url = $4,
            folder = CASE WHEN $3 = 'local' THEN folder ELSE NULL END,
            default_revenue = $5, default_revenue_currency = $6, cap_daily = $7, cap_timezone = $8, alt_offer_id = $9,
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

export async function remove(db, id) {
  const { rowCount } = await db.query(`DELETE FROM offers WHERE id = $1`, [id]);
  return rowCount > 0;
}
