export const PAGE_SIZE = 50;

/** Runs `fn(client)` inside BEGIN/COMMIT, rolling back on error. */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** page is 1-based; fetches one extra row to know if there is a next page. */
export function pageArgs(page) {
  const p = Math.max(1, Number.parseInt(page, 10) || 1);
  return { page: p, limit: PAGE_SIZE + 1, offset: (p - 1) * PAGE_SIZE };
}

export function pageResult(rows, page) {
  return {
    items: rows.slice(0, PAGE_SIZE),
    page,
    pageSize: PAGE_SIZE,
    hasMore: rows.length > PAGE_SIZE,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Adds `column >= from` / `column < to + 1 day` conditions where from/to are
 * calendar dates (YYYY-MM-DD) in the reporting time zone.
 * Mutates `where` and `params`.
 */
export function dateRangeSql(column, { from, to, tz }, where, params) {
  if (from && DATE_RE.test(from)) {
    params.push(from, tz);
    where.push(`${column} >= ($${params.length - 1}::date)::timestamp AT TIME ZONE $${params.length}`);
  }
  if (to && DATE_RE.test(to)) {
    params.push(to, tz);
    where.push(
      `${column} < (($${params.length - 1}::date + 1)::timestamp AT TIME ZONE $${params.length})`,
    );
  }
}
