// Report builder (release plan v0.4). A report reads the hourly summaries when they hold every
// grouping and filter field; otherwise raw clicks joined to conversions (kept for 2 months).
// Money is in INR. Conversions count in their click's hour, or on their own date with basis "conversion".
import { ALL_COUNTS, CONVERSION_COUNTS, CONVERSION_COST, CONVERSION_SUMS, IN_RANGE, TZ, oldestRawDay, rollupDailyTo, timeZoneLiteral } from './stats.js';
import { trafficFilter } from '../scope.js';

// A date, not to_char(): much cheaper over millions of rows, and its text form is still YYYY-MM-DD.
const LOCAL_DAY = (col, tz) => `(${col} AT TIME ZONE ${tz})::date`;
const SUB_IDS = Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`);

// Fields held by the summaries; conversions keep their own copy of each.
const SUMMARY_FIELDS = ['campaign_id', 'flow_id', 'source_id', 'offer_id', 'landing_id', 'country', 'device_type', 'sub_id_1'];
const NAMED_BY = { campaign_id: 'campaigns', flow_id: 'flows', source_id: 'sources', offer_id: 'offers', landing_id: 'landings' };
// Fields only on the raw click.
const RAW_FIELDS = [
  'region', 'city', 'isp', 'os', 'browser', 'language', 'external_id', 'keyword', 'creative_id', 'ad_campaign_id',
  'adset_id', 'source', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'subid', ...SUB_IDS.slice(1),
];

export const REPORT_FIELDS = ['day', 'hour', ...SUMMARY_FIELDS, ...RAW_FIELDS];
const inSummary = (f) => f === 'day' || f === 'hour' || SUMMARY_FIELDS.includes(f);

/** SQL of a field on one of the three inputs: 'stats', 'click' or 'conversion'. */
export function column(field, input, basis, tz = TZ) {
  if (input === 'daily') return field === 'day' ? 's.day' : `s.${field}`; // stats_daily: whole days only
  const time = { stats: 's.bucket', click: 'k.created_at', conversion: basis === 'conversion' ? 'v.created_at' : 'v.click_bucket' }[input];
  if (field === 'day') return LOCAL_DAY(time, tz);
  if (field === 'hour') return `to_char(${time} AT TIME ZONE ${tz}, 'HH24')`;
  if (input === 'stats') return `s.${field}`;
  if (input === 'click') return `k.${field}`;
  // Conversion rows: their own copy where there is one, else the click's.
  return SUMMARY_FIELDS.includes(field) || field === 'subid' ? `v.${field}` : `k.${field}`;
}

/**
 * @param {object} def { from, to, group_by: [], filters: [{field, values}], date_basis: 'click'|'conversion', source: 'auto'|'raw',
 *   daily_to?: last day to read from stats_daily (set by query(), see rollupDailyTo) }
 * @returns {{sql:string, params:any[], groups:string[], source:'summary'|'raw'|'conversions'}}
 *   one row per group: g0, g1, g2 (the key), n0, n1, n2 (its name) and every counter.
 */
export function buildReport(scope, def, tz = TZ) {
  const between = (col) => IN_RANGE(col, tz);
  const { from, to, group_by: groups = [], filters = [], date_basis: basis = 'click' } = def;
  const fields = [...groups, ...filters.map((f) => f.field)];
  // Field names go into the SQL text, so only the known ones may pass.
  for (const f of fields) if (!REPORT_FIELDS.includes(f)) throw new Error(`unknown field "${f}"`);

  const params = [from, to, ...filters.map((f) => f.values.map(String))];
  const narrow = trafficFilter(scope, params);
  const scopeSql = (alias) => (narrow(alias) ? ` AND ${narrow(alias)}` : '');
  const filterSql = (input) =>
    filters.map((f, i) => ` AND COALESCE((${column(f.field, input, basis, tz)})::text, '') = ANY($${3 + i}::text[])`).join('');

  const select = (input) => groups.map((g, i) => `${column(g, input, basis, tz)} AS g${i}`);
  const groupBy = groups.length ? `GROUP BY ${groups.map((_, i) => i + 1).join(', ')}` : '';
  const list = (parts) => parts.join(', ');
  const needsClick = fields.some((f) => !inSummary(f) && f !== 'subid');

  const conversionInput = `
    SELECT ${list([...select('conversion'), '0 AS clicks', '0 AS unique_clicks', '0 AS bots', '0 AS lp_clicks', CONVERSION_SUMS, CONVERSION_COST])}
      FROM conversions v JOIN conversion_types t ON t.status = v.status
      ${needsClick ? 'LEFT JOIN LATERAL (SELECT * FROM clicks c WHERE c.subid = v.subid ORDER BY c.created_at DESC LIMIT 1) k ON true' : ''}
     WHERE ${between(basis === 'conversion' ? 'v.created_at' : 'v.click_bucket')}${filterSql('conversion')}${scopeSql('v')}
     ${groupBy}`;

  let source;
  let inner;
  if (basis === 'conversion') {
    source = 'conversions';
    inner = conversionInput;
  } else if (def.source !== 'raw' && fields.every(inSummary)) {
    source = 'summary';
    const counts = ALL_COUNTS.map((c) => `s.${c}`);
    const hourly = (extra) => `
      SELECT ${list([...select('stats'), ...counts])}
        FROM stats_hourly s WHERE ${extra}${filterSql('stats')}${scopeSql('s')}`;
    const dailyTo = fields.includes('hour') ? null : def.daily_to;
    if (dailyTo && !/^\d{4}-\d{2}-\d{2}$/.test(dailyTo)) throw new Error('daily_to must be a day');
    if (dailyTo) {
      // Rolled-up days from stats_daily, the days after them from the hourly rows.
      inner = `
      SELECT ${list([...select('daily'), ...counts])}
        FROM stats_daily s WHERE s.day >= $1::date AND s.day <= DATE '${dailyTo}'${filterSql('daily')}${scopeSql('s')}
      UNION ALL ${hourly(`s.bucket >= (DATE '${dailyTo}' + 1)::timestamp AT TIME ZONE ${tz} AND s.bucket < ($2::date + 1)::timestamp AT TIME ZONE ${tz}`)}`;
    } else {
      inner = hourly(between('s.bucket'));
    }
  } else {
    source = 'raw';
    inner = `
      SELECT ${list([
        ...select('click'),
        'count(*) FILTER (WHERE NOT k.is_bot) AS clicks',
        'count(*) FILTER (WHERE NOT k.is_bot AND k.is_unique_campaign) AS unique_clicks',
        'count(*) FILTER (WHERE k.is_bot) AS bots',
        'count(*) FILTER (WHERE NOT k.is_bot AND k.lp_clicked_at IS NOT NULL) AS lp_clicks',
        ...CONVERSION_COUNTS.map((c) => `0 AS ${c}`),
        'COALESCE(sum(k.cost_inr), 0) AS cost_inr',
      ])}
        FROM clicks k WHERE ${between('k.created_at')}${filterSql('click')}${scopeSql('k')}
        ${groupBy}
      UNION ALL ${conversionInput}`;
  }

  const sums = ALL_COUNTS.map((c) => `COALESCE(sum(x.${c}), 0)::float AS ${c}`);
  if (!groups.length) return { sql: `SELECT ${list(sums)} FROM (${inner}) x`, params, groups, source };

  // Grouped first, names looked up after: a lookup inside the grouping would keep the database
  // from sharing the work between processor cores.
  const keys = groups.map((_, i) => `x.g${i}`);
  const grouped = `
    SELECT ${list([...keys, ...sums])} FROM (${inner}) x
     GROUP BY ${list(keys)}
    HAVING ${ALL_COUNTS.map((c) => `sum(x.${c}) <> 0`).join(' OR ')}`;
  const textKeys = groups.map((_, i) => `y.g${i}::text AS g${i}`);
  const names = groups.map((g, i) =>
    NAMED_BY[g] ? `(SELECT name FROM ${NAMED_BY[g]} WHERE id = y.g${i}) AS n${i}` : `y.g${i}::text AS n${i}`,
  );
  const dateKeys = groups.map((g, i) => (g === 'day' || g === 'hour' ? `y.g${i}` : null)).filter(Boolean);
  const order = [...dateKeys, 'y.clicks DESC', ...groups.map((_, i) => `y.g${i}`)];
  const sql = `SELECT ${list([...textKeys, ...names, ...ALL_COUNTS.map((c) => `y.${c}`)])} FROM (${grouped}) y ORDER BY ${list(order)}`;
  return { sql, params, groups, source };
}

const ratio = (a, b) => (b ? Math.round((a / b) * 10_000) / 10_000 : null);

/**
 * Adds conversions, profit, CR, EPC, ROI, CPA and CPL. Revenue and profit count confirmed money only.
 * Cost follows each campaign's cost mode; in "payout" mode it is the payable payout.
 */
export function withMetrics(row) {
  const conversions = row.leads + row.sales;
  const revenue = row.revenue_confirmed_inr;
  const profit = Math.round((revenue - row.cost_inr) * 10_000) / 10_000;
  return {
    ...row,
    conversions,
    profit_inr: profit,
    cr: ratio(conversions, row.unique_clicks),
    epc: ratio(revenue, row.clicks),
    roi: ratio(profit, row.cost_inr),
    cpa: row.cost_inr ? ratio(row.cost_inr, conversions) : null,
    // Every lead that came in, also when it later became a sale or was rejected; not trash.
    cpl: row.cost_inr ? ratio(row.cost_inr, row.leads + row.sales + row.rejected) : null,
  };
}

export const toItem = (groups, row) => {
  const item = { keys: [], names: [] };
  groups.forEach((_, i) => {
    item.keys.push(row[`g${i}`]);
    item.names.push(row[`n${i}`] ?? (row[`g${i}`] === null ? '' : `#${row[`g${i}`]}`));
  });
  for (const c of ALL_COUNTS) item[c] = row[c];
  return withMetrics(item);
};

/** Raw reports only reach back as far as raw clicks are kept. */
async function clampToRetention(db, scope, def) {
  if (buildReport(scope, def).source !== 'raw') return { def, limitedFrom: null };
  const oldest = await oldestRawDay(db);
  return def.from < oldest ? { def: { ...def, from: oldest }, limitedFrom: oldest } : { def, limitedFrom: null };
}

/** Adds `daily_to` when part of the range may be read from the daily roll-up (`rollup: 'off'` forbids it). */
async function planRollup(db, def) {
  if (def.rollup === 'off' || def.source === 'raw' || def.date_basis === 'conversion') return { def };
  const daily_to = await rollupDailyTo(db, def);
  return { def: daily_to ? { ...def, daily_to } : def };
}

export const MAX_ROWS = 5000;

// Money has 4 decimals; rounding removes the noise of adding floating-point numbers.
const sumRows = (rows) =>
  Object.fromEntries(ALL_COUNTS.map((c) => [c, Math.round(rows.reduce((sum, r) => sum + r[c], 0) * 10_000) / 10_000]));

export async function query(db, scope, definition) {
  const clamped = await clampToRetention(db, scope, definition);
  const { limitedFrom } = clamped;
  const rolled = await planRollup(db, clamped.def);
  const def = rolled.def;
  const tz = await timeZoneLiteral(db);
  const { sql, params, groups, source } = buildReport(scope, def, tz);
  const { rows } = await db.query(`${sql} LIMIT ${MAX_ROWS + 1}`, params);
  const truncated = rows.length > MAX_ROWS;
  // The totals are the sum of the rows, so the data is read once. Only a cut-off or ungrouped
  // report needs its own query, which must read the same input as the rows.
  let totals = !truncated && groups.length ? sumRows(rows) : null;
  if (!totals) {
    const all = buildReport(scope, { ...def, group_by: [], source: source === 'raw' ? 'raw' : def.source }, tz);
    totals = (await db.query(all.sql, all.params)).rows[0];
  }
  return {
    source,
    limited_from: limitedFrom,
    rollup_to: source === 'summary' && !groups.includes('hour') ? def.daily_to ?? null : null,
    group_by: groups,
    items: rows.slice(0, MAX_ROWS).map((r) => toItem(groups, r)),
    truncated,
    totals: toItem([], totals),
  };
}

/**
 * Same report, batch by batch through a database cursor, so a large export uses little memory.
 * `write` is awaited, which lets a slow download pause the reading.
 */
export async function stream(pool, scope, definition, write, { batch = 2000 } = {}) {
  const { def } = await planRollup(pool, (await clampToRetention(pool, scope, definition)).def);
  const { sql, params, groups } = buildReport(scope, def, await timeZoneLiteral(pool));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DECLARE report_rows NO SCROLL CURSOR FOR ${sql}`, params);
    for (;;) {
      const { rows } = await client.query(`FETCH ${batch} FROM report_rows`);
      if (!rows.length) break;
      await write(rows.map((r) => toItem(groups, r)));
    }
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}
