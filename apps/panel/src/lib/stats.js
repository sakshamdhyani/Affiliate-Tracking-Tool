// Pure helpers for the stats lists and the dashboard (release plan v1.5). No React in here, so they are unit-tested.

export const PERIODS = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['last7', 'Last 7 days'],
  ['last30', 'Last 30 days'],
  ['month', 'This month'],
  ['custom', 'Custom'],
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD plus n days (calendar arithmetic in UTC, so no time zone or DST surprises). */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The from/to dates (inclusive) of a named period. `now` is today's date in the reporting time zone.
 * "custom" takes its dates from `custom`; a bad or reversed custom range falls back to today.
 */
export function periodRange(name, now, custom = {}) {
  switch (name) {
    case 'yesterday': return { from: addDays(now, -1), to: addDays(now, -1) };
    case 'last7': return { from: addDays(now, -6), to: now };
    case 'last30': return { from: addDays(now, -29), to: now };
    case 'month': return { from: `${now.slice(0, 8)}01`, to: now };
    case 'custom':
      if (DAY.test(custom.from ?? '') && DAY.test(custom.to ?? '') && custom.from <= custom.to) return { from: custom.from, to: custom.to };
      return { from: now, to: now };
    default: return { from: now, to: now };
  }
}

const RATIOS = new Set(['cr', 'epc', 'roi', 'cpa', 'cpl', 'cpc', 'lp_ctr']);
const ratio = (a, b) => (b ? Math.round((a / b) * 10_000) / 10_000 : null);

/** CPC and LP CTR are not in the report; the others are, and are worked out again only when missing. */
export function withDerived(row) {
  const out = { ...row };
  out.cpc = 'cost_inr' in row ? ratio(row.cost_inr, row.clicks) : undefined;
  out.lp_ctr = 'lp_clicks' in row ? ratio(row.lp_clicks, row.clicks) : undefined;
  if (out.cpc === undefined) delete out.cpc;
  if (out.lp_ctr === undefined) delete out.lp_ctr;
  return out;
}

/** A row of zeros with the same fields as the report's totals (so hidden money stays hidden). */
export const zeroRow = (totals) => Object.fromEntries(Object.keys(totals).filter((k) => typeof totals[k] === 'number' || totals[k] === null).map((k) => [k, RATIOS.has(k) ? null : 0]));

/**
 * The entity list with the stats of a period. Entities without traffic get zeros; stats of an ID that is
 * not in the list (a deleted campaign) are left out. `stats` is the report's `items`, grouped by that ID.
 */
export function mergeStats(items, stats, totals, idOf = (it) => it.id) {
  const byId = new Map((stats ?? []).map((s) => [String(s.keys[0]), s]));
  const zero = zeroRow(totals ?? {});
  return items.map((it) => {
    const s = byId.get(String(idOf(it)));
    const metrics = s ? Object.fromEntries(Object.entries(s).filter(([k]) => !['keys', 'names'].includes(k))) : zero;
    return withDerived({ ...it, ...metrics });
  });
}

const SUMS = [
  'clicks', 'unique_clicks', 'bots', 'lp_clicks', 'leads', 'sales', 'rejected', 'trash',
  'revenue_hold_inr', 'revenue_confirmed_inr', 'revenue_rejected_inr', 'payout_inr', 'cost_inr',
];

/** Sum of the shown rows, with the ratios worked out again from the sums. Money fields only if the rows have them. */
export function totalsOf(rows) {
  const t = {};
  for (const k of SUMS) if (rows.some((r) => k in r)) t[k] = rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  t.conversions = (t.leads ?? 0) + (t.sales ?? 0);
  if ('revenue_confirmed_inr' in t) {
    t.profit_inr = t.revenue_confirmed_inr - (t.cost_inr ?? 0);
    t.epc = ratio(t.revenue_confirmed_inr, t.clicks);
    t.roi = ratio(t.profit_inr, t.cost_inr);
  }
  t.cr = ratio(t.conversions, t.unique_clicks);
  if ('cost_inr' in t) {
    t.cpa = ratio(t.cost_inr, t.conversions);
    t.cpl = ratio(t.cost_inr, (t.leads ?? 0) + (t.sales ?? 0) + (t.rejected ?? 0));
  }
  return withDerived(t);
}

/** Stable sort. Numbers numerically, text with digits in order ("a2" before "a10"), missing values last either way. */
export function sortRows(rows, key, dir = 'desc') {
  const sign = dir === 'asc' ? 1 : -1;
  const missing = (v) => v === null || v === undefined || v === '';
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => {
      const x = a.row[key];
      const y = b.row[key];
      if (missing(x) || missing(y)) return missing(x) && missing(y) ? a.i - b.i : missing(x) ? 1 : -1;
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true, sensitivity: 'base' });
      return c ? c * sign : a.i - b.i;
    })
    .map((e) => e.row);
}

/** Quotes a CSV cell; text a spreadsheet would run as a formula is prefixed with '. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text))) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** columns: [{key, label}] → CSV text of the rows (raw values, not the formatted ones on screen). */
export function toCsv(columns, rows) {
  const lines = [columns.map((c) => csvCell(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c.key])).join(','));
  return `${lines.join('\n')}\n`;
}

/** Rows summed per key (for example offers per network). Rows with no key go under `null`. Totals use the same ratios as totalsOf. */
export function rollUp(rows, keyOf) {
  const groups = new Map();
  for (const r of rows) {
    const k = keyOf(r) ?? null;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return new Map([...groups].map(([k, list]) => [k, totalsOf(list)]));
}
