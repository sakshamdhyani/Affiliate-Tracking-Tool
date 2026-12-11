// Today against yesterday up to the same hour, from the hourly summaries (release plan v0.4).
import { ALL_COUNTS } from './stats.js';
import { withMetrics } from './reportBuilder.js';

const SUMS = ALL_COUNTS.map((c) => `COALESCE(sum(${c}), 0)::float AS ${c}`).join(', ');
const BASE = `
  WITH t AS (SELECT date_trunc('day', $1::timestamptz AT TIME ZONE report_tz()) AS today)`;

export async function get(db, { now = new Date() } = {}) {
  const local = '(s.bucket AT TIME ZONE report_tz())';
  const hours = await db.query(
    `${BASE}
     SELECT CASE WHEN ${local} >= t.today THEN 'today' ELSE 'yesterday' END AS day,
            extract(hour FROM ${local})::int AS hour, ${SUMS}
       FROM stats_hourly s, t
      WHERE s.bucket >= (t.today - interval '1 day') AT TIME ZONE report_tz()
        AND s.bucket < (t.today + interval '1 day') AT TIME ZONE report_tz()
      GROUP BY 1, 2 ORDER BY 1, 2`,
    [now],
  );
  const currentHour = (
    await db.query('SELECT extract(hour FROM $1::timestamptz AT TIME ZONE report_tz())::int AS h', [now])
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
        `${BASE}
         SELECT s.${column} AS id, x.name, ${SUMS}
           FROM stats_hourly s JOIN ${table} x ON x.id = s.${column}, t
          WHERE s.bucket >= t.today AT TIME ZONE report_tz()
          GROUP BY s.${column}, x.name ORDER BY sum(s.clicks) DESC, sum(s.leads) + sum(s.sales) DESC LIMIT 5`,
        [now],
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
