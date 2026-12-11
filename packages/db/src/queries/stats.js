// Writing clicks and keeping stats_hourly in step (release plan v0.4).
// Conversions update the summaries through database triggers (migration 0004).
import { withTransaction } from '../helpers.js';

export const STATS_KEYS = [
  'campaign_id', 'flow_id', 'source_id', 'offer_id', 'landing_id', 'country', 'device_type', 'sub_id_1',
];
const CLICK_COUNTS = ['clicks', 'unique_clicks', 'bots', 'lp_clicks'];
// What click rows add to a summary: the counts, plus the cost the clicks carry (manual or Facebook).
const CLICK_COLUMNS = [...CLICK_COUNTS, 'cost_inr'];

/**
 * The reporting time zone, looked up once per query. A bare report_tz() call is evaluated
 * for every row, which made reports over millions of rows many times slower.
 */
export const TZ = '(SELECT report_tz())';
/** Same as the stats_bucket() database function, for use in queries over many rows. */
const BUCKET = (col) => `date_trunc('hour', ${col} AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}`;

const ADD_CLICKS = CLICK_COLUMNS.map((c) => `${c} = s.${c} + EXCLUDED.${c}`).join(', ');
const KEY_LIST = STATS_KEYS.join(', ');

/** The click counters of a set of click rows (`from`), grouped into summary rows. Bots count only as bots. */
export const clickCountsSql = (from) => `
  SELECT ${BUCKET('created_at')} AS bucket, ${KEY_LIST},
         count(*) FILTER (WHERE NOT is_bot) AS clicks,
         count(*) FILTER (WHERE NOT is_bot AND is_unique_campaign) AS unique_clicks,
         count(*) FILTER (WHERE is_bot) AS bots,
         count(*) FILTER (WHERE NOT is_bot AND lp_clicked_at IS NOT NULL) AS lp_clicks,
         sum(cost_inr) AS cost_inr
    FROM ${from}
   GROUP BY 1, ${STATS_KEYS.map((_, i) => i + 2).join(', ')}`;

// "manual" mode: the cost= of the link (with currency=, else the campaign's), or the fixed CPC.
const LINK_COST = "r.extra_params->>'cost' ~ '^[0-9]{1,6}([.][0-9]{1,8})?$'";
const MANUAL_COST = `
  CASE WHEN c.cost_mode = 'manual' AND NOT COALESCE(r.is_bot, false) THEN
    COALESCE(round(
      CASE WHEN ${LINK_COST} THEN (r.extra_params->>'cost')::numeric ELSE c.manual_cpc END
      * fx_rate_for(
          CASE WHEN ${LINK_COST} THEN COALESCE(NULLIF(upper(r.extra_params->>'currency'), ''), c.manual_cpc_currency)
               ELSE c.manual_cpc_currency END,
          (r.created_at AT TIME ZONE ${TZ})::date), 4), 0)
  ELSE 0 END`;

/**
 * Inserts click rows (keys are column names) and adds them to the summaries in one statement.
 * A row that was already written is skipped and not counted again.
 */
export async function insertClickRows(db, columns, rows) {
  if (!rows.length) return 0;
  const cols = columns.join(', ');
  const values = columns.map((c) => `r.${c}`).join(', ');
  const { rows: result } = await db.query(
    `WITH ins AS (
       INSERT INTO clicks (${cols}, cost_mode, cost_inr)
       SELECT ${values}, c.cost_mode, ${MANUAL_COST}
         FROM jsonb_populate_recordset(NULL::clicks, $1::jsonb) r LEFT JOIN campaigns c ON c.id = r.campaign_id
       ON CONFLICT (subid, created_at) DO NOTHING
       RETURNING *
     ), summed AS (
       INSERT INTO stats_hourly AS s (bucket, ${KEY_LIST}, ${CLICK_COLUMNS.join(', ')})
       ${clickCountsSql('ins')} ORDER BY 1, ${STATS_KEYS.map((_, i) => i + 2).join(', ')}
       ON CONFLICT ON CONSTRAINT stats_hourly_key DO UPDATE SET ${ADD_CLICKS}
     )
     SELECT count(*)::int AS n FROM ins`,
    [JSON.stringify(rows)],
  );
  return result[0].n;
}

async function addToStats(tx, click, delta) {
  const values = [click.created_at, ...STATS_KEYS.map((k) => click[k]), ...CLICK_COLUMNS.map((c) => delta[c] ?? 0)];
  const marks = values.map((_, i) => (i === 0 ? 'stats_bucket($1::timestamptz)' : `$${i + 1}`)).join(', ');
  await tx.query(
    `INSERT INTO stats_hourly AS s (bucket, ${KEY_LIST}, ${CLICK_COLUMNS.join(', ')}) VALUES (${marks})
     ON CONFLICT ON CONSTRAINT stats_hourly_key DO UPDATE SET ${ADD_CLICKS}`,
    values,
  );
}

/**
 * Landing → offer: stores the first LP click time and the offer shown, and moves the click
 * to the new offer in the summaries. Returns false if the click is not in the database yet.
 */
export async function applyLandingClick(db, { subid, offerId, at }) {
  return withTransaction(db, async (tx) => {
    const { rows } = await tx.query(
      `SELECT created_at, ${KEY_LIST}, is_bot, is_unique_campaign, lp_clicked_at, cost_inr::float AS cost_inr
         FROM clicks WHERE subid = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [subid],
    );
    const click = rows[0];
    if (!click) return false;
    await tx.query(
      `UPDATE clicks SET lp_clicked_at = COALESCE(lp_clicked_at, $2), offer_id = $3 WHERE subid = $1`,
      [subid, at, offerId],
    );
    const human = click.is_bot ? 0 : 1;
    const own = {
      clicks: human,
      unique_clicks: human && click.is_unique_campaign ? 1 : 0,
      bots: click.is_bot ? 1 : 0,
      lp_clicks: human && click.lp_clicked_at ? 1 : 0,
      cost_inr: click.cost_inr, // the cost moves with the click
    };
    const moved = click.offer_id !== offerId;
    if (moved) {
      await addToStats(tx, click, Object.fromEntries(Object.entries(own).map(([k, v]) => [k, -v])));
    }
    const first = human && !click.lp_clicked_at ? 1 : 0;
    const add = moved ? { ...own, lp_clicks: own.lp_clicks + first } : { lp_clicks: first };
    if (moved || first) await addToStats(tx, { ...click, offer_id: offerId }, add);
    return true;
  });
}

// ── Rebuild, check and retention ────────────────────────────────────────────

export const CONVERSION_COUNTS = [
  'leads', 'sales', 'rejected', 'trash', 'revenue_hold_inr', 'revenue_confirmed_inr', 'revenue_rejected_inr', 'payout_inr',
];
export const ALL_COUNTS = [...CLICK_COUNTS, ...CONVERSION_COUNTS, 'cost_inr'];

/** In "payout" mode the payable payout of a conversion is its cost. */
export const CONVERSION_COST = "COALESCE(sum(v.payout_inr) FILTER (WHERE v.payable AND v.cost_mode = 'payout'), 0) AS cost_inr";

/** Aggregates over conversions `v` joined to conversion_types `t`, in the order of CONVERSION_COUNTS. */
export const CONVERSION_SUMS = `
  count(*) FILTER (WHERE v.status = 'lead') AS leads, count(*) FILTER (WHERE v.status = 'sale') AS sales,
  count(*) FILTER (WHERE v.status = 'rejected') AS rejected, count(*) FILTER (WHERE v.status = 'trash') AS trash,
  COALESCE(sum(v.revenue_inr) FILTER (WHERE t.revenue_bucket = 'hold'), 0) AS revenue_hold_inr,
  COALESCE(sum(v.revenue_inr) FILTER (WHERE t.revenue_bucket = 'confirmed'), 0) AS revenue_confirmed_inr,
  COALESCE(sum(v.revenue_inr) FILTER (WHERE t.revenue_bucket = 'rejected'), 0) AS revenue_rejected_inr,
  COALESCE(sum(v.payout_inr) FILTER (WHERE v.payable), 0) AS payout_inr`;

// $1, $2 = first and last day (YYYY-MM-DD) in the reporting time zone.
export const IN_RANGE = (col, tz = TZ) => `${col} >= ($1::date)::timestamp AT TIME ZONE ${tz}
  AND ${col} < ($2::date + 1)::timestamp AT TIME ZONE ${tz}`;

/**
 * The reporting time zone as a quoted SQL text. A report puts it straight into its query: only
 * then can the database tell how many rows the date range holds, and plan for them.
 */
export async function timeZoneLiteral(db) {
  return (await db.query('SELECT quote_literal(report_tz()) AS tz')).rows[0].tz;
}

/** The summaries as they should be for the range, computed from raw clicks and conversions. */
const RAW_SQL = `
  SELECT bucket, ${KEY_LIST}, clicks, unique_clicks, bots, lp_clicks,
         ${CONVERSION_COUNTS.map((c) => `0 AS ${c}`).join(', ')}, cost_inr
    FROM (${clickCountsSql(`(SELECT * FROM clicks WHERE ${IN_RANGE('created_at')}) k`)}) c
  UNION ALL
  SELECT v.click_bucket, ${STATS_KEYS.map((k) => `v.${k}`).join(', ')}, 0, 0, 0, 0, ${CONVERSION_SUMS}, ${CONVERSION_COST}
    FROM conversions v JOIN conversion_types t ON t.status = v.status
   WHERE ${IN_RANGE('v.click_bucket')}
   GROUP BY 1, ${STATS_KEYS.map((_, i) => i + 2).join(', ')}`;

/** First day whose raw clicks are all still kept; summaries before it must not be recomputed. */
export async function oldestRawDay(db) {
  const { rows } = await db.query(
    `SELECT to_char(to_date(substr(min(c.relname), 8), 'YYYY_MM') + 1, 'YYYY-MM-DD') AS day
       FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'clicks'::regclass AND c.relname ~ '^clicks_\\d{4}_\\d{2}$'`,
  );
  return rows[0].day;
}

/** Recomputes the summaries of whole days from the raw data. Returns the number of summary rows. */
export async function rebuild(db, { from, to }) {
  const oldest = await oldestRawDay(db);
  const start = from < oldest ? oldest : from;
  if (start > to) throw new Error(`Raw clicks are only kept from ${oldest}; the summaries before that cannot be rebuilt`);
  return withTransaction(db, async (tx) => {
    await tx.query('LOCK TABLE stats_hourly IN SHARE ROW EXCLUSIVE MODE'); // writers wait until the days are rewritten
    // The per-row triggers that mark days for the daily roll-up would run once per rewritten row (millions);
    // the days are marked here instead, in one statement. Both the switch and the marks end with this transaction.
    await tx.query('ALTER TABLE stats_hourly DISABLE TRIGGER stats_hourly_dirty_ins_upd, DISABLE TRIGGER stats_hourly_dirty_del');
    await tx.query(
      `INSERT INTO stats_dirty_days (day) SELECT d::date FROM generate_series($1::date, $2::date, interval '1 day') d
       ON CONFLICT (day) DO UPDATE SET marked_at = clock_timestamp()`,
      [start, to],
    );
    await tx.query(`DELETE FROM stats_hourly WHERE ${IN_RANGE('bucket')}`, [start, to]);
    const { rowCount } = await tx.query(
      `INSERT INTO stats_hourly (bucket, ${KEY_LIST}, ${ALL_COUNTS.join(', ')})
       SELECT bucket, ${KEY_LIST}, ${ALL_COUNTS.map((c) => `sum(${c})`).join(', ')}
         FROM (${RAW_SQL}) x GROUP BY bucket, ${KEY_LIST}`,
      [start, to],
    );
    await tx.query('ALTER TABLE stats_hourly ENABLE TRIGGER stats_hourly_dirty_ins_upd, ENABLE TRIGGER stats_hourly_dirty_del');
    return rowCount;
  });
}

/** Summary rows that disagree with the raw data (empty = all good). */
export async function differences(db, { from, to }) {
  const { rows } = await db.query(
    `SELECT bucket, ${KEY_LIST}, ${ALL_COUNTS.map((c) => `sum(${c})::float AS ${c}`).join(', ')}
       FROM (
         SELECT bucket, ${KEY_LIST}, ${ALL_COUNTS.join(', ')} FROM (${RAW_SQL}) raw
         UNION ALL
         SELECT bucket, ${KEY_LIST}, ${ALL_COUNTS.map((c) => `-${c}`).join(', ')}
           FROM stats_hourly WHERE ${IN_RANGE('bucket')}
       ) x
      GROUP BY bucket, ${KEY_LIST}
     HAVING ${ALL_COUNTS.map((c) => `sum(${c}) <> 0`).join(' OR ')}
      LIMIT 100`,
    [from, to],
  );
  return rows;
}

/** Creates the coming partitions and removes raw clicks and logs past the retention period. */
export async function maintainPartitions(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT m.action, m.partition
       FROM maintain_partitions($1, COALESCE((SELECT value::int FROM settings WHERE key = 'retention_months'), 2)) m`,
    [now],
  );
  return rows;
}


// ── Daily roll-up (release v1.2) ────────────────────────────────────────────

const ROLLUP_CHUNK_DAYS = 31;
const DAILY_COLUMNS = `day, ${KEY_LIST}, ${ALL_COUNTS.join(', ')}`;

/** Day rows rebuilt from the hourly rows of the days `from` … `to` (YYYY-MM-DD, reporting time zone). */
async function rollDays(client, tz, from, to) {
  await client.query('DELETE FROM stats_daily WHERE day >= $1::date AND day <= $2::date', [from, to]);
  const { rowCount } = await client.query(
    `INSERT INTO stats_daily (${DAILY_COLUMNS})
     SELECT (bucket AT TIME ZONE ${tz})::date, ${KEY_LIST}, ${ALL_COUNTS.map((c) => `sum(${c})`).join(', ')}
       FROM stats_hourly WHERE ${IN_RANGE('bucket', tz)}
      GROUP BY 1, ${STATS_KEYS.map((_, i) => i + 2).join(', ')}`,
    [from, to],
  );
  return rowCount;
}

/**
 * Brings stats_daily up to date: rebuilds days marked dirty and rolls up the days that have closed
 * (everything before today − 2). One repeatable-read transaction: it sees a write and that write's
 * dirty mark together or neither, so a mark is only removed together with the data it stands for.
 * @returns {Promise<{days:number, rows:number, rebuilt:boolean, skipped?:boolean}>}
 */
export async function rollup(db, { now = new Date() } = {}) {
  const client = await db.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const { rows } = await client.query(
      `SELECT tz, through::text, report_tz() AS current_tz,
              ((($1::timestamptz AT TIME ZONE report_tz())::date) - 2)::text AS new_through
         FROM stats_rollup_state FOR UPDATE`,
      [now],
    );
    const st = rows[0];
    const tz = client.escapeLiteral(st.current_tz);
    let through = st.through;
    let rebuilt = false;
    if (through && st.tz !== st.current_tz) { // other time zone: every day boundary moved
      await client.query('DELETE FROM stats_daily');
      through = null;
      rebuilt = true;
    }
    if (!through) {
      through = (await client.query(`SELECT (min(bucket) AT TIME ZONE ${tz})::date::text AS d FROM stats_hourly`)).rows[0].d ?? st.new_through;
    }
    let days = 0;
    let count = 0;
    // Marked days that were already rolled up (the rest of them are covered by the forward pass).
    const dirty = through > st.new_through ? [] : (
      await client.query('SELECT day::text FROM stats_dirty_days WHERE day < $1::date ORDER BY day', [through])
    ).rows.map((r) => r.day);
    for (const day of dirty) { count += await rollDays(client, tz, day, day); days += 1; }
    // Newly closed days, a month at a time.
    for (let from = through; from < st.new_through;) {
      const { rows: next } = await client.query('SELECT LEAST(($1::date + $2::int - 1), ($3::date - 1))::text AS to_day', [from, ROLLUP_CHUNK_DAYS, st.new_through]);
      const to = next[0].to_day;
      count += await rollDays(client, tz, from, to);
      days += (await client.query('SELECT ($2::date - $1::date + 1)::int AS n', [from, to])).rows[0].n;
      from = (await client.query('SELECT ($1::date + 1)::text AS d', [to])).rows[0].d;
    }
    await client.query('DELETE FROM stats_dirty_days'); // only the marks this snapshot could see
    // A rebuild sets `through` exactly (the old one belongs to the old time zone).
    await client.query('UPDATE stats_rollup_state SET tz = $1, through = CASE WHEN $3 THEN $2::date ELSE GREATEST($2::date, COALESCE(through, $2::date)) END', [st.current_tz, st.new_through, rebuilt]);
    await client.query('COMMIT');
    return { days, rows: count, rebuilt };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '40001') return { days: 0, rows: 0, rebuilt: false, skipped: true }; // a write touched a mark: next run
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Last day of [from, to] that a report may read from stats_daily, or null. Only rolled-up days
 * qualify, and never a marked one: from the first marked day on, the hourly rows are read.
 */
export async function rollupDailyTo(db, { from, to }) {
  const { rows } = await db.query(
    `SELECT LEAST($2::date, s.through - 1,
                  COALESCE((SELECT min(day) FROM stats_dirty_days WHERE day >= $1::date) - 1, 'infinity'::date))::text AS daily_to
       FROM stats_rollup_state s
      WHERE s.through IS NOT NULL AND s.tz = report_tz()`,
    [from, to],
  );
  const last = rows[0]?.daily_to;
  return last && last >= from ? last : null;
}

/** Rolled-up days (the last 60) whose numbers differ from the hourly rows; marked days are skipped. */
export async function rollupDifferences(db) {
  const { rows } = await db.query(
    `WITH span AS (SELECT through - 60 AS first, through - 1 AS last FROM stats_rollup_state WHERE through IS NOT NULL AND tz = report_tz())
     SELECT day::text, ${ALL_COUNTS.map((c) => `sum(${c})::float AS ${c}`).join(', ')}
       FROM (
         SELECT day, ${ALL_COUNTS.join(', ')} FROM stats_daily, span WHERE day BETWEEN span.first AND span.last
         UNION ALL
         SELECT (bucket AT TIME ZONE ${TZ})::date, ${ALL_COUNTS.map((c) => `-${c}`).join(', ')}
           FROM stats_hourly, span
          WHERE bucket >= span.first::timestamp AT TIME ZONE ${TZ} AND bucket < (span.last + 1)::timestamp AT TIME ZONE ${TZ}
       ) x
      WHERE day NOT IN (SELECT day FROM stats_dirty_days)
      GROUP BY day HAVING ${ALL_COUNTS.map((c) => `sum(${c}) <> 0`).join(' OR ')} ORDER BY day LIMIT 100`,
  );
  return rows;
}
