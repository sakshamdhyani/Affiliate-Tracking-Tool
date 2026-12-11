// Today against yesterday up to the same hour, from the hourly summaries (release plan v0.4).
import { ALL_COUNTS, TZ } from './stats.js';
import { trafficFilter } from '../scope.js';
import { withMetrics } from './reportBuilder.js';

const SUMS = ALL_COUNTS.map((c) => `COALESCE(sum(${c}), 0)::float AS ${c}`).join(', ');
// Plain expressions of $1 (not a joined row), so the index on the bucket is used.
const TODAY = `date_trunc('day', $1::timestamptz AT TIME ZONE ${TZ})`;
const startOfDay = (offset) => `(${TODAY} + interval '${offset} day') AT TIME ZONE ${TZ}`;

export async function get(db, scope, { now = new Date() } = {}) {
  const params = [now];
  const narrow = trafficFilter(scope, params);
  const own = narrow('s') ? `AND ${narrow('s')}` : '';
  const local = `(s.bucket AT TIME ZONE ${TZ})`;
  const hours = await db.query(
    `SELECT CASE WHEN ${local} >= ${TODAY} THEN 'today' ELSE 'yesterday' END AS day,
            extract(hour FROM ${local})::int AS hour, ${SUMS}
       FROM stats_hourly s
      WHERE s.bucket >= ${startOfDay(-1)} AND s.bucket < ${startOfDay(1)} ${own}
      GROUP BY 1, 2 ORDER BY 1, 2`,
    params,
  );
  const currentHour = (
    await db.query(`SELECT extract(hour FROM $1::timestamptz AT TIME ZONE ${TZ})::int AS h`, [now])
  ).rows[0].h;

  const total = (rows) => {
    const sum = Object.fromEntries(ALL_COUNTS.map((c) => [c, 0]));
    for (const r of rows) for (const c of ALL_COUNTS) sum[c] += r[c];
    return withMetrics(sum);
  };
  const of = (day) => hours.rows.filter((r) => r.day === day);
  const series = (day) => of(day).map((r) => ({ hour: r.hour, clicks: r.clicks, conversions: r.leads + r.sales }));

  const top = async (column, table) =>
    (
      await db.query(
        `SELECT s.${column} AS id, x.name, ${SUMS}
           FROM stats_hourly s JOIN ${table} x ON x.id = s.${column}
          WHERE s.bucket >= ${startOfDay(0)} AND s.bucket < ${startOfDay(1)} ${own}
          GROUP BY s.${column}, x.name ORDER BY sum(s.clicks) DESC, sum(s.leads) + sum(s.sales) DESC LIMIT 5`,
        params,
      )
    ).rows.map(withMetrics);

  return {
    today: total(of('today')),
    yesterday: total(of('yesterday').filter((r) => r.hour <= currentHour)),
    hour: currentHour,
    by_hour: { today: series('today'), yesterday: series('yesterday') },
    top_campaigns: await top('campaign_id', 'campaigns'),
    top_sources: await top('source_id', 'sources'),
  };
}
