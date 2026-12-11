export async function list(db) {
  const { rows } = await db.query(
    `SELECT status, counts_conversion, revenue_bucket, next_statuses FROM conversion_types
      ORDER BY array_position(ARRAY['lead','sale','rejected','trash'], status), status`,
  );
  return rows;
}

/** status → row, the shape packages/core expects. */
export async function asMap(db) {
  return Object.fromEntries((await list(db)).map((r) => [r.status, r]));
}

export async function setNextStatuses(db, status, nextStatuses) {
  const { rowCount } = await db.query('UPDATE conversion_types SET next_statuses = $2 WHERE status = $1', [status, nextStatuses]);
  return rowCount > 0;
}
