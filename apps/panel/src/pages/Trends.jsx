// Trends: one metric over time for the top values of a dimension (release plan v1.7).
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { num, rupees, today } from '../format.js';
import { PERIODS, periodRange } from '../lib/stats.js';
import { TREND_DIMENSIONS, trendSeries } from '../lib/trends.js';
import { ErrorBox, PageHeader, inputClass } from '../components/ui.jsx';

const COLORS = ['#2196f3', '#4caf50', '#ff9800', '#e91e63', '#9c27b0'];
const METRICS = [['clicks', 'Clicks', num], ['unique_clicks', 'UC', num], ['conversions', 'Conversions', num], ['cost_inr', 'Cost', rupees], ['revenue_confirmed_inr', 'Revenue', rupees], ['profit_inr', 'Profit/Loss', rupees]];

export default function Trends() {
  const [period, setPeriod] = useState('last7');
  const [custom, setCustom] = useState({ from: today(-6), to: today() });
  const [dim, setDim] = useState('campaign_id');
  const [metric, setMetric] = useState('clicks');
  const [by, setBy] = useState('day');
  const range = periodRange(period, today(), custom);
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers'), enabled: dim === 'network' });
  const field = dim === 'network' ? 'offer_id' : dim;
  const q = useQuery({
    queryKey: ['trends', by, field, range.from, range.to],
    queryFn: () => api('/reports/query', { method: 'POST', body: { ...range, group_by: [by, field] } }),
  });
  const nets = useQuery({ queryKey: ['networks'], queryFn: () => api('/networks'), enabled: dim === 'network' });

  const available = METRICS.filter(([k]) => !q.data || k in q.data.totals);
  const fmt = (METRICS.find(([k]) => k === metric) ?? METRICS[0])[2];
  let trend = null;
  if (q.data && (dim !== 'network' || (offers.data && nets.data))) {
    const netOfOffer = new Map((offers.data?.items ?? []).map((o) => [String(o.id), o.network_id]));
    const netName = new Map((nets.data?.items ?? []).map((n) => [n.id, n.name]));
    const label = dim === 'network' ? (key) => netName.get(netOfOffer.get(String(key))) ?? null : undefined;
    trend = trendSeries(q.data.items, { by, ...range, metric: available.some(([k]) => k === metric) ? metric : 'clicks', label });
  }
  const max = trend ? Math.max(1, ...trend.series.flatMap((s) => s.values)) : 1;
  const W = 960, H = 220;
  const x = (i) => (trend.axis.length > 1 ? (i / (trend.axis.length - 1)) * W : W / 2);
  const y = (v) => H - (Math.max(0, v) / max) * (H - 10) - 2;

  return (
    <div>
      <PageHeader title="Trends">
        <select aria-label="Period" className={`${inputClass} !w-36`} value={period} onChange={(e) => setPeriod(e.target.value)}>
          {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {period === 'custom' && (
          <>
            <input aria-label="From" type="date" className={`${inputClass} !w-40`} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <input aria-label="To" type="date" className={`${inputClass} !w-40`} value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
        <select aria-label="Show" className={`${inputClass} !w-40`} value={dim} onChange={(e) => setDim(e.target.value)}>
          {TREND_DIMENSIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Metric" className={`${inputClass} !w-40`} value={metric} onChange={(e) => setMetric(e.target.value)}>
          {available.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="By" className={`${inputClass} !w-32`} value={by} onChange={(e) => setBy(e.target.value)}>
          <option value="day">By day</option>
          <option value="hour">By hour</option>
        </select>
      </PageHeader>
      <ErrorBox error={q.error ?? offers.error ?? nets.error} />
      {!trend ? <div className="text-slate-500">Loading…</div> : !trend.series.length ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">No traffic in this period.</div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <svg viewBox={`0 0 ${W} ${H}`} className="h-56 w-full" preserveAspectRatio="none" role="img" aria-label="Trend">
              {trend.series.map((s, k) => (
                <polyline key={s.name} fill="none" stroke={COLORS[k]} strokeWidth="2" vectorEffect="non-scaling-stroke" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}><title>{s.name}</title></polyline>
              ))}
            </svg>
            <div className="mt-1 flex justify-between text-xs text-slate-500"><span>{trend.axis[0]}</span><span>{trend.axis[trend.axis.length - 1]}</span></div>
            <div className="mt-2 flex flex-wrap gap-4 text-sm">
              {trend.series.map((s, k) => <span key={s.name} style={{ color: COLORS[k] }}>● {s.name}</span>)}
            </div>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-100 text-xs uppercase text-slate-600">
                <tr><th className="px-3 py-2 font-medium">{by === 'hour' ? 'Hour' : 'Day'}</th>{trend.series.map((s) => <th key={s.name} className="px-3 py-2 font-medium">{s.name}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {trend.axis.map((a, i) => (
                  <tr key={a}><td className="px-3 py-1">{a}</td>{trend.series.map((s) => <td key={s.name} className="px-3 py-1 tabular-nums">{fmt(s.values[i])}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
