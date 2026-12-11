// Report speed on generated clicks (release v1.2). Uses a scratch database whose name ends in _bench:
//   createdb tracker_bench   (as the tracker user, or any owner)
//   DATABASE_URL=postgres://tracker:tracker@localhost:5432/tracker_bench npm run migrate
//   DATABASE_URL=postgres://tracker:tracker@localhost:5432/tracker_bench node tests/load/report-bench.mjs [clicks=3000000] [days=30]
// Generates clicks over the last <days> days, builds the hourly summaries and the daily roll-up, then times
// each report with the roll-up off and on (median of 3).
import { createPool, reportBuilder, SYSTEM, stats } from '@tracker/db';

const url = process.env.DATABASE_URL ?? '';
if (!/_bench$/.test(new URL(url).pathname.slice(1))) {
  console.error('Set DATABASE_URL to a scratch database whose name ends in _bench (it is filled with generated clicks).');
  process.exit(2);
}
const total = Number(process.argv[2] ?? 3_000_000);
const days = Number(process.argv[3] ?? 30);
const pool = createPool(url, { max: 2 });
const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 86_400_000));

await pool.query('SELECT maintain_partitions(now() - interval \'45 days\', 2)');
await pool.query('SELECT maintain_partitions(now(), 2)');
await pool.query('TRUNCATE clicks, stats_hourly, stats_daily, stats_dirty_days');
await pool.query('UPDATE stats_rollup_state SET tz = NULL, through = NULL');
console.log(`Generating ${total} clicks over ${days} days …`);
for (let done = 0; done < total; done += 500_000) {
  await pool.query(
    `INSERT INTO clicks (subid, created_at, campaign_id, offer_id, source_id, flow_id, landing_id, country, device_type, browser, os, sub_id_1, sub_id_2, is_bot, is_unique_campaign, lp_clicked_at)
     SELECT md5(random()::text || g::text), now() - random() * $2::int * interval '1 day',
            1 + (random() * 19)::int, 1 + (random() * 9)::int, 1 + (random() * 7)::int, 1 + (random() * 3)::int, NULLIF((random() * 4)::int, 0),
            (ARRAY['IN','NP','BD','PK','LK','AE','US','GB'])[1 + (random() * 7)::int],
            (ARRAY['mobile','mobile','mobile','desktop','tablet'])[1 + (random() * 4)::int],
            (ARRAY['Chrome','Safari','Firefox','Edge','Samsung Browser'])[1 + (random() * 4)::int],
            (ARRAY['Android','iOS','Windows','macOS'])[1 + (random() * 3)::int],
            'sub' || (random() * 300)::int, 'x' || (random() * 50)::int,
            random() < 0.03, random() < 0.7, CASE WHEN random() < 0.2 THEN now() END
       FROM generate_series(1, $1::int) g`,
    [Math.min(500_000, total - done), days],
  );
}
await pool.query('ANALYZE clicks');
console.log('Building the hourly summaries …');
await stats.rebuild(pool, { from: day(-days - 1), to: day(0) });
console.log('Rolling up …', await stats.rollup(pool));
await pool.query('ANALYZE stats_hourly');
await pool.query('ANALYZE stats_daily');
const count = async (t) => (await pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
console.log(`stats_hourly rows ${await count('stats_hourly')}, stats_daily rows ${await count('stats_daily')}`);

const REPORTS = {
  'Campaign + affiliate': ['campaign_id', 'source_id'],
  'Day + campaign + country': ['day', 'campaign_id', 'country'],
  'Affiliate + country + device': ['source_id', 'country', 'device_type'],
  'Day + campaign + sub_id_1': ['day', 'campaign_id', 'sub_id_1'],
  'Day + campaign (30 days)': ['day', 'campaign_id'],
  'Hour of day + campaign (hourly rows)': ['hour', 'campaign_id'],
  'Day + campaign + browser (raw clicks)': ['day', 'campaign_id', 'browser'],
};
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function time(group_by, rollup) {
  const runs = [];
  let result;
  for (let i = 0; i < 3; i++) {
    const t = process.hrtime.bigint();
    result = await reportBuilder.query(pool, SYSTEM, { from: day(-days + 1), to: day(0), group_by, rollup });
    runs.push(Number(process.hrtime.bigint() - t) / 1e9);
  }
  return { seconds: median(runs), result };
}
console.log('\nReport'.padEnd(42), 'roll-up off'.padStart(12), 'roll-up on'.padStart(12), '  same numbers');
for (const [name, group_by] of Object.entries(REPORTS)) {
  const off = await time(group_by, 'off');
  const on = await time(group_by);
  const same = JSON.stringify(off.result.items) === JSON.stringify(on.result.items);
  console.log(name.padEnd(41), `${off.seconds.toFixed(2)} s`.padStart(12), `${on.seconds.toFixed(2)} s`.padStart(12), '  ', same ? 'yes' : 'NO', on.result.rollup_to ? '' : '(no roll-up used)');
}
await pool.end();
