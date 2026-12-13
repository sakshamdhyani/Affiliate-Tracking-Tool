// Trends: one metric over days (or hours of the day) for the top values of one dimension (release plan v1.7).
import { addDays } from './stats.js';

export const TREND_DIMENSIONS = [
  ['campaign_id', 'Campaign'],
  ['offer_id', 'Offer'],
  ['landing_id', 'Landing page'],
  ['source_id', 'Source'],
  ['country', 'Country'],
  ['network', 'Network'],
];

/** Every day from..to (inclusive), or hours 00..23. */
export function axisOf(by, from, to) {
  if (by === 'hour') return Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
  const days = [];
  for (let d = from; d <= to && days.length < 400; d = addDays(d, 1)) days.push(d);
  return days;
}

/**
 * items: report rows grouped by [day|hour, dimension] ({keys, names, ...metrics}). `label` turns a dimension key into a name
 * (and may map it to something else, like an offer to its network: return null to leave the row out).
 * Returns { axis, series: [{ name, values }] }: the `top` values by total clicks, each with one number per day; missing days are 0.
 */
export function trendSeries(items, { by, from, to, metric, top = 5, label = (key, name) => name ?? String(key) }) {
  const axis = axisOf(by, from, to);
  const index = new Map(axis.map((a, i) => [a, i]));
  const byName = new Map();
  for (const it of items) {
    const at = index.get(String(it.keys[0]));
    const name = label(it.keys[1], it.names?.[1]);
    if (at === undefined || name === null || name === undefined) continue;
    if (!byName.has(name)) byName.set(name, { name, clicks: 0, values: axis.map(() => 0) });
    const s = byName.get(name);
    s.clicks += it.clicks ?? 0;
    s.values[at] += it[metric] ?? 0;
  }
  const series = [...byName.values()].sort((a, b) => b.clicks - a.clicks || a.name.localeCompare(b.name)).slice(0, top).map(({ name, values }) => ({ name, values }));
  return { axis, series };
}
