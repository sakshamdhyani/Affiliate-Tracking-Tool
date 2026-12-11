// Release v1.2, daily roll-up (T-1201 … T-1208).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM, reportBuilder, stats } from '@tracker/db';
import { checkSummaries } from '../../apps/worker/src/jobs.js';
import { createTestEnv } from './helpers.js';

const quiet = { log() {}, error() {}, warn() {} };
const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 86_400_000));
const COUNTS = ['clicks', 'unique_clicks', 'bots', 'lp_clicks', 'leads', 'sales', 'rejected', 'trash',
  'revenue_hold_inr', 'revenue_confirmed_inr', 'revenue_rejected_inr', 'payout_inr', 'cost_inr'];

describe('v1.2 daily roll-up', () => {
  let env;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(() => env.reset());

  /** Hourly summary rows for days 12 … 1 ago (IST): two campaigns, a few countries and hours, one NULL sub_id_1. */
  async function seed() {
    for (let d = 12; d >= 1; d--) {
      for (const hour of [1, 9, 14, 23]) {
        for (const [campaign, country, sub] of [[1, 'IN', 'a'], [1, 'NP', null], [2, 'IN', 'b']]) {
          const n = d + hour;
          await env.pool.query(
            `INSERT INTO stats_hourly (bucket, campaign_id, source_id, country, device_type, sub_id_1,
                                       clicks, unique_clicks, bots, lp_clicks, leads, sales, revenue_confirmed_inr, revenue_hold_inr, payout_inr, cost_inr)
             VALUES ((($1::date + $2::int * interval '1 hour') AT TIME ZONE 'Asia/Kolkata'), $3, $4, $5, 'mobile', $6, $7, $8, 1, 2, 3, 1, $9, $10, $11, $12)`,
            [day(-d), hour, campaign, campaign, country, sub, n * 10, n * 7, n * 100, n * 5, n * 20, n * 3],
          );
        }
      }
    }
  }
  const run = (def, rollup) => reportBuilder.query(env.pool, SYSTEM, { from: day(-12), to: day(0), ...def, rollup });
  const same = async (def) => {
    const fast = await run(def);
    const slow = await run(def, 'off');
    expect(fast.items).toEqual(slow.items);
    expect(fast.totals).toEqual(slow.totals);
    return fast;
  };

  it('T-1201: roll-up rows equal the hourly summaries, day by day', async () => {
    await seed();
    const result = await stats.rollup(env.pool);
    expect(result.days).toBe(10); // 12 … 3 days ago; today and the two days before stay hourly
    const { rows } = await env.pool.query('SELECT through::text FROM stats_rollup_state');
    expect(rows[0].through).toBe(day(-2));
    expect(await stats.rollupDifferences(env.pool)).toEqual([]);
    const { rows: [n] } = await env.pool.query('SELECT (SELECT count(*) FROM stats_daily)::int AS daily, (SELECT count(*) FROM stats_hourly)::int AS hourly');
    expect(n.daily).toBe(10 * 3); // 3 combinations a day; the 4 hours collapse
    expect(n.hourly).toBe(12 * 4 * 3);
    expect(await stats.rollup(env.pool)).toMatchObject({ days: 0, rows: 0 }); // nothing to do the second time
  });

  it('T-1202: a report over rolled-up days equals the hourly report and says it used the roll-up', async () => {
    await seed();
    await stats.rollup(env.pool);
    for (const def of [
      { group_by: [] },
      { group_by: ['day'] },
      { group_by: ['campaign_id', 'country'] },
      { group_by: ['day', 'campaign_id', 'sub_id_1'] },
      { group_by: ['country'], filters: [{ field: 'campaign_id', values: ['1'] }] },
      { group_by: ['device_type', 'source_id'], filters: [{ field: 'sub_id_1', values: ['a', 'b'] }] },
    ]) {
      const r = await same(def);
      expect(r.source).toBe('summary');
      expect(r.rollup_to).toBe(day(-3));
    }
    expect((await run({ group_by: ['day'] }, 'off')).rollup_to).toBe(null);
    // A range that only holds rolled-up days.
    const old = await same({ from: day(-10), to: day(-5), group_by: ['day'] });
    expect(old.rollup_to).toBe(day(-5));
    expect(old.items).toHaveLength(6);
  });

  it('T-1203: a late conversion is in the next report at once, and in the roll-up after the job', async () => {
    await seed();
    await stats.rollup(env.pool);
    const before = await run({ group_by: [] });
    // What a sale arriving for an old click does: it adds to that click's hour.
    await env.pool.query(
      `UPDATE stats_hourly SET sales = sales + 1, revenue_confirmed_inr = revenue_confirmed_inr + 500
        WHERE bucket = (($1::date + interval '9 hour') AT TIME ZONE 'Asia/Kolkata') AND campaign_id = 1 AND country = 'IN'`,
      [day(-8)],
    );
    expect((await env.pool.query('SELECT day::text FROM stats_dirty_days')).rows).toEqual([{ day: day(-8) }]);
    const now = await same({ group_by: ['day'] });
    expect(now.totals.sales).toBe(before.totals.sales + 1);
    expect(now.totals.revenue_confirmed_inr).toBe(before.totals.revenue_confirmed_inr + 500);
    expect(now.rollup_to).toBe(day(-9)); // the marked day and the days after it come from the hourly rows
    expect((await stats.rollupDifferences(env.pool)).length).toBe(0); // marked days are not compared

    await stats.rollup(env.pool);
    expect((await env.pool.query('SELECT count(*)::int AS n FROM stats_dirty_days')).rows[0].n).toBe(0);
    const after = await same({ group_by: ['day'] });
    expect(after.rollup_to).toBe(day(-3));
    expect(after.totals.sales).toBe(before.totals.sales + 1);
    expect(await stats.rollupDifferences(env.pool)).toEqual([]);
  });

  it('T-1204: today and the two days before it are never read from the roll-up', async () => {
    await seed();
    await env.pool.query(
      `INSERT INTO stats_hourly (bucket, campaign_id, clicks) VALUES (now(), 1, 7), (now() - interval '25 hours', 1, 5)`,
    );
    await stats.rollup(env.pool);
    expect((await env.pool.query('SELECT max(day)::text AS d FROM stats_daily')).rows[0].d).toBe(day(-3));
    const r = await same({ group_by: ['day'] });
    expect(r.rollup_to).toBe(day(-3));
    expect(r.items.map((i) => i.keys[0]).filter((d) => d >= day(-2)).length).toBeGreaterThan(0);
    expect(r.totals.clicks).toBe((await run({ group_by: [] }, 'off')).totals.clicks);
    // After the job, a write to a closed day by hand is not allowed to hide: the check sees it.
    await env.pool.query('ALTER TABLE stats_hourly DISABLE TRIGGER stats_hourly_dirty_ins_upd');
    await env.pool.query(`UPDATE stats_hourly SET clicks = clicks + 1 WHERE bucket = (($1::date + interval '1 hour') AT TIME ZONE 'Asia/Kolkata') AND country = 'NP'`, [day(-6)]);
    await env.pool.query('ALTER TABLE stats_hourly ENABLE TRIGGER stats_hourly_dirty_ins_upd');
    const check = await checkSummaries(env.pool, { log: quiet });
    expect(check.rollup_differences).toBe(1);
  });

  it('T-1205: another reporting time zone rebuilds the roll-up', async () => {
    await seed();
    await stats.rollup(env.pool);
    await env.pool.query("UPDATE settings SET value = 'UTC' WHERE key = 'report_timezone'");
    try {
      // Until the job runs the roll-up (built for IST) must not be read.
      expect(await stats.rollupDailyTo(env.pool, { from: day(-12), to: day(0) })).toBe(null);
      const result = await stats.rollup(env.pool);
      expect(result.rebuilt).toBe(true);
      expect((await env.pool.query('SELECT tz FROM stats_rollup_state')).rows[0].tz).toBe('UTC');
      const r = await same({ group_by: ['day'] });
      expect(r.rollup_to).not.toBe(null);
      expect(await stats.rollupDifferences(env.pool)).toEqual([]);
    } finally {
      await env.pool.query("UPDATE settings SET value = 'Asia/Kolkata' WHERE key = 'report_timezone'");
    }
  });

  it('T-1206: reports by hour, by a raw-click field, by raw source or by conversion date do not use the roll-up', async () => {
    await seed();
    await stats.rollup(env.pool);
    expect((await run({ group_by: ['hour'] })).rollup_to).toBe(null);
    expect((await run({ group_by: ['browser'] })).source).toBe('raw');
    expect((await run({ group_by: ['browser'] })).rollup_to).toBe(null);
    expect((await run({ group_by: ['day'], source: 'raw' })).rollup_to).toBe(null);
    expect((await run({ group_by: ['day'], date_basis: 'conversion' })).rollup_to).toBe(null);
    // The same hourly report as a summary still equals itself with the roll-up off.
    await same({ group_by: ['hour', 'campaign_id'] });
  });

  it('T-1207: the check reports a rolled-up day that differs from the hourly rows', async () => {
    await seed();
    await stats.rollup(env.pool);
    expect((await checkSummaries(env.pool, { log: quiet })).rollup_differences).toBe(0);
    await env.pool.query('UPDATE stats_daily SET clicks = clicks + 3 WHERE day = $1 AND campaign_id = 2', [day(-5)]);
    const messages = [];
    const check = await checkSummaries(env.pool, { log: { ...quiet, error: (m) => messages.push(m) } });
    expect(check.rollup_differences).toBe(1);
    expect(messages.join('\n')).toContain(`roll-up differs`);
    expect((await stats.rollupDifferences(env.pool))[0].day).toBe(day(-5));
  });

  it('rebuilding old hourly rows marks their days, and the job brings the roll-up back in step', async () => {
    await seed();
    await stats.rollup(env.pool);
    await env.pool.query('DELETE FROM stats_hourly WHERE bucket < now() - interval \'200 hours\'');
    expect((await env.pool.query('SELECT count(*)::int AS n FROM stats_dirty_days')).rows[0].n).toBeGreaterThan(0);
    await stats.rollup(env.pool);
    expect(await stats.rollupDifferences(env.pool)).toEqual([]);
    expect((await run({ group_by: ['day'] })).items.length).toBe((await run({ group_by: ['day'] }, 'off')).items.length);
  });

  it('with no data the job only sets its state, and a report works', async () => {
    expect(await stats.rollup(env.pool)).toMatchObject({ days: 0, rows: 0 });
    const r = await run({ group_by: ['day'] });
    expect(r.items).toEqual([]);
    expect(COUNTS.every((c) => r.totals[c] === 0)).toBe(true);
  });

  it('the report API still answers (the roll-up is invisible to callers)', async () => {
    await seed();
    await stats.rollup(env.pool);
    const agent = await env.loggedInAgent();
    const body = (await agent.post('/api/reports/query').send({ from: day(-12), to: day(0), group_by: ['day'] }).expect(200)).body;
    expect(body.source).toBe('summary');
    expect(body.rollup_to).toBe(day(-3));
    expect(body.items.length).toBe(12);
  });
});
