// Release v1.5 — the pure helpers behind the dashboard and the stats lists (T-1501 … T-1506).
import { describe, expect, it } from 'vitest';
import { addDays, mergeStats, periodRange, sortRows, toCsv, totalsOf, withDerived } from './stats.js';

const stat = (id, extra = {}) => ({ keys: [id], names: [`#${id}`], clicks: 100, unique_clicks: 80, lp_clicks: 10, leads: 4, sales: 1, rejected: 1, trash: 0, conversions: 5, revenue_confirmed_inr: 500, cost_inr: 250, profit_inr: 250, cr: 0.0625, cpa: 50, cpl: 41.6667, roi: 1, epc: 5, ...extra });

describe('v1.5 panel helpers', () => {
  it('T-1501: periods give the right dates', () => {
    expect(periodRange('today', '2026-12-13')).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(periodRange('yesterday', '2026-12-13')).toEqual({ from: '2026-12-12', to: '2026-12-12' });
    expect(periodRange('last7', '2026-12-13')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(periodRange('last30', '2026-12-13')).toEqual({ from: '2026-11-14', to: '2026-12-13' });
    expect(periodRange('month', '2026-12-13')).toEqual({ from: '2026-12-01', to: '2026-12-13' });
    expect(periodRange('yesterday', '2026-01-01')).toEqual({ from: '2025-12-31', to: '2025-12-31' }); // across a year
    expect(periodRange('last7', '2024-03-03')).toEqual({ from: '2024-02-26', to: '2024-03-03' }); // leap day
    expect(periodRange('custom', '2026-12-13', { from: '2026-12-01', to: '2026-12-05' })).toEqual({ from: '2026-12-01', to: '2026-12-05' });
    // A bad or reversed custom range falls back to today.
    expect(periodRange('custom', '2026-12-13', { from: '2026-12-05', to: '2026-12-01' })).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(periodRange('custom', '2026-12-13', { from: 'x', to: '2026-12-01' })).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('T-1502: merging keeps entities with no traffic as zeros and ignores stats of unknown IDs', () => {
    const items = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }];
    const report = { items: [stat(2), stat(99)], totals: stat(0) };
    const merged = mergeStats(items, report.items, report.totals);
    expect(merged.map((m) => m.id)).toEqual([1, 2, 3]);
    expect(merged[1]).toMatchObject({ name: 'B', clicks: 100, sales: 1 });
    expect(merged[0]).toMatchObject({ name: 'A', clicks: 0, cost_inr: 0, revenue_confirmed_inr: 0, cr: null, roi: null, cpa: null });
    expect(merged.some((m) => m.keys)).toBe(false);
    // Hidden money stays hidden: no revenue in the totals means no revenue on a zero row either.
    const noMoney = { clicks: 5, unique_clicks: 4, leads: 1, sales: 0, cr: 0.25 };
    const hidden = mergeStats([{ id: 1 }], [], noMoney);
    expect(hidden[0]).toEqual({ id: 1, clicks: 0, unique_clicks: 0, leads: 0, sales: 0, cr: null });
  });

  it('T-1503: derived columns are right and null when the base is zero', () => {
    expect(withDerived({ clicks: 200, cost_inr: 50, lp_clicks: 30 })).toMatchObject({ cpc: 0.25, lp_ctr: 0.15 });
    expect(withDerived({ clicks: 0, cost_inr: 50, lp_clicks: 0 })).toMatchObject({ cpc: null, lp_ctr: null });
    expect('cpc' in withDerived({ clicks: 5 })).toBe(false); // no cost field (hidden): no CPC
    const t = totalsOf([stat(1), stat(2, { leads: 0, sales: 0, rejected: 0, cost_inr: 100 })]);
    expect(t.cpl).toBe(Math.round((350 / 6) * 10_000) / 10_000); // 350 cost ÷ (4+1+1 leads that came in)
    expect(t.cpa).toBe(70); // 350 ÷ (leads + sales = 5)
    expect(totalsOf([stat(1, { leads: 0, sales: 0, rejected: 0 })]).cpl).toBeNull();
  });

  it('T-1504: sorting is numeric for numbers, text-aware for names, stable, missing last', () => {
    const rows = [{ n: 'a10', v: 5 }, { n: 'a2', v: 100 }, { n: 'A1', v: null }, { n: 'b', v: 5 }];
    expect(sortRows(rows, 'v', 'desc').map((r) => r.n)).toEqual(['a2', 'a10', 'b', 'A1']);
    expect(sortRows(rows, 'v', 'asc').map((r) => r.n)).toEqual(['a10', 'b', 'a2', 'A1']);
    expect(sortRows(rows, 'n', 'asc').map((r) => r.n)).toEqual(['A1', 'a2', 'a10', 'b']);
    const input = [{ id: 1, v: 1 }, { id: 2, v: 1 }, { id: 3, v: 1 }];
    expect(sortRows(input, 'v', 'desc').map((r) => r.id)).toEqual([1, 2, 3]); // equal keys keep their order
    expect(sortRows(input, 'v', 'asc')).not.toBe(input); // the input is not changed
  });

  it('T-1505: totals equal the sum of the rows, with ratios worked out from the sums', () => {
    const t = totalsOf([stat(1), stat(2, { clicks: 300, unique_clicks: 120, cost_inr: 50, revenue_confirmed_inr: 100 })]);
    expect(t).toMatchObject({ clicks: 400, unique_clicks: 200, cost_inr: 300, revenue_confirmed_inr: 600, conversions: 10, profit_inr: 300 });
    expect(t.cr).toBe(0.05);
    expect(t.roi).toBe(1);
    expect(t.epc).toBe(1.5);
    expect(t.cpc).toBe(0.75);
    // Without money fields there are none in the totals.
    const plain = totalsOf([{ clicks: 3, unique_clicks: 2, leads: 1, sales: 0 }]);
    expect(Object.keys(plain)).not.toContain('revenue_confirmed_inr');
    expect(Object.keys(plain)).not.toContain('profit_inr');
    expect(Object.keys(plain)).not.toContain('cost_inr');
  });

  it('T-1506: CSV export of the shown rows quotes formulas, commas and quotes', () => {
    const csv = toCsv([{ key: 'name', label: 'Name' }, { key: 'clicks', label: 'Clicks' }, { key: 'cr', label: 'CR' }], [
      { name: '=HYPERLINK("x")', clicks: 5, cr: null },
      { name: 'Hello, "world"', clicks: 0, cr: 0.5 },
      { name: '-5', clicks: 1, cr: 1 }, // a number stays a number
      { name: '+cmd', clicks: 1, cr: 1 },
    ]);
    expect(csv.split('\n')).toEqual(['Name,Clicks,CR', `"'=HYPERLINK(""x"")",5,`, '"Hello, ""world""",0,0.5', '-5,1,1', "'+cmd,1,1", '']);
  });
});

import { rollUp } from './stats.js';
import { axisOf, trendSeries } from './trends.js';

describe('v1.7 panel helpers', () => {
  it('T-1709: trends keep the top 5 by clicks and fill missing days with zeros', () => {
    const item = (day, key, name, clicks, extra = {}) => ({ keys: [day, key], names: [day, name], clicks, conversions: clicks / 10, ...extra });
    const items = [
      item('2026-12-01', 1, 'A', 10), item('2026-12-03', 1, 'A', 5),
      ...[2, 3, 4, 5, 6, 7].map((k) => item('2026-12-02', k, `N${k}`, k)),
    ];
    const t = trendSeries(items, { by: 'day', from: '2026-12-01', to: '2026-12-03', metric: 'clicks' });
    expect(t.axis).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect(t.series.map((s) => s.name)).toEqual(['A', 'N7', 'N6', 'N5', 'N4']);
    expect(t.series[0].values).toEqual([10, 0, 5]);
    expect(t.series[1].values).toEqual([0, 7, 0]);
    expect(trendSeries(items, { by: 'day', from: '2026-12-01', to: '2026-12-03', metric: 'conversions', top: 1 }).series[0].values).toEqual([1, 0, 0.5]);
    expect(axisOf('hour').length).toBe(24);
    // Rows outside the period and rows the label drops are left out.
    const mapped = trendSeries(items, { by: 'day', from: '2026-12-01', to: '2026-12-01', metric: 'clicks', label: (k) => (k === 1 ? 'Net' : null) });
    expect(mapped.series).toEqual([{ name: 'Net', values: [10] }]);
  });

  it('T-1711: rolling offers up to their network sums the rows and works the ratios out from the sums', () => {
    const row = (network_id, clicks, unique_clicks, leads) => ({ network_id, clicks, unique_clicks, leads, sales: 0 });
    const r = rollUp([row(1, 100, 80, 4), row(1, 100, 20, 0), row(null, 5, 5, 1)], (x) => x.network_id);
    expect(r.get(1)).toMatchObject({ clicks: 200, unique_clicks: 100, conversions: 4, cr: 0.04 });
    expect(r.get(null)).toMatchObject({ clicks: 5, conversions: 1 });
    expect([...r.keys()]).toEqual([1, null]);
  });
});
