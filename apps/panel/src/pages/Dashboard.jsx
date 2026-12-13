// Dashboard in the Keitaro style (release plan v1.5): period, coloured tiles, hourly chart, breakdown tables.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime, num, rupees, today } from '../format.js';
import { PERIODS, periodRange, totalsOf } from '../lib/stats.js';
import { Card, DataTable, ErrorBox, Notice, PageHeader, inputClass } from '../components/ui.jsx';

const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(2)}%`);
// [key, label, format, tile colour, chart line colour]
const TILES = [
  ['clicks', 'Clicks', num, '#2196f3'],
  ['unique_clicks', 'UC', num, '#00acc1'],
  ['conversions', 'Conv.', num, '#7e57c2'],
  ['cost_inr', 'Cost', rupees, '#ef6c00'],
  ['revenue_confirmed_inr', 'Revenue (confirmed)', rupees, '#43a047'],
  ['profit_inr', 'Profit/Loss', rupees, '#00897b'],
  ['roi', 'ROI', pct, '#546e7a'],
];

/** Lines per hour of the day; the legend switches series on and off. */
function HourChart({ rows, tiles }) {
  const [off, setOff] = useState(['cost_inr', 'revenue_confirmed_inr', 'profit_inr']);
  const byHour = new Map(rows.map((r) => [Number(r.keys[0]), r]));
  const series = tiles.filter(([k]) => k !== 'roi');
  const active = series.filter(([k]) => !off.includes(k));
  const max = Math.max(1, ...active.flatMap(([k]) => Array.from({ length: 24 }, (_, h) => Math.max(0, byHour.get(h)?.[k] ?? 0))));
  const W = 960, H = 200;
  const pt = (h, v) => `${(h / 23) * W},${H - (Math.max(0, v) / max) * (H - 10) - 2}`;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-3 text-sm">
        {series.map(([k, label, , color]) => (
          <label key={k} className="flex items-center gap-1">
            <input type="checkbox" checked={!off.includes(k)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== k) : [...off, k])} />
            <span style={{ color }}>{label}</span>
          </label>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-48 w-full" preserveAspectRatio="none" role="img" aria-label="By hour">
        {active.map(([k, label, , color]) => (
          <polyline key={k} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke"
            points={Array.from({ length: 24 }, (_, h) => pt(h, byHour.get(h)?.[k] ?? 0)).join(' ')}>
            <title>{label}</title>
          </polyline>
        ))}
      </svg>
      <div className="flex justify-between text-xs text-slate-500"><span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div>
    </div>
  );
}

function Health({ health }) {
  const items = [
    ['Worker', health.worker_alive ? 'running' : 'not running'],
    ['Clicks waiting', health.click_queue ?? '?'],
    ['Postbacks waiting', health.postback_queue ?? '?'],
    ['Disk used', health.disk_used_percent === null ? '?' : `${health.disk_used_percent}%`],
    ['Failed outgoing (24 h)', health.outgoing_failed_24h],
    ['Last backup', health.last_backup ? `${health.last_backup.ok ? 'ok' : 'failed'}, ${formatTime(health.last_backup.at)}` : 'none yet'],
    ['Restore checked', formatTime(health.last_backup?.restore_checked_at) || '—'],
  ];
  return (
    <Card>
      <h2 className="mb-2 font-medium">Health</h2>
      {health.warnings.map((w) => (
        <Notice key={w} tone="warn">
          {w}
        </Notice>
      ))}
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {items.map(([label, value]) => (
          <div key={label}>
            <span className="text-slate-500">{label}:</span> {value}
          </div>
        ))}
      </div>
      {health.postback_errors.length > 0 && (
        <ul className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-600">
          {health.postback_errors.map((e, i) => (
            <li key={i}>
              {formatTime(e.received_at)} — {e.error}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Dashboard() {
  const [period, setPeriod] = useState('today');
  const [custom, setCustom] = useState({ from: today(), to: today() });
  const range = periodRange(period, today(), custom);
  const report = (group_by) => ({ queryKey: ['dash', group_by, range.from, range.to], queryFn: () => api('/reports/query', { method: 'POST', body: { ...range, group_by } }), refetchInterval: 30_000 });
  const all = useQuery(report([]));
  const hours = useQuery(report(['hour']));
  const health = useQuery({ queryKey: ['dashboard'], queryFn: () => api('/dashboard'), refetchInterval: 30_000 });
  const recent = useQuery({ queryKey: ['clicks', 'recent'], queryFn: () => api('/clicks'), refetchInterval: 15_000 });
  const err = all.error ?? hours.error ?? health.error;
  const totals = all.data?.totals ? totalsOf([all.data.totals]) : null;
  const tiles = TILES.filter(([k]) => !totals || k in totals || k === 'conversions');

  return (
    <div className="space-y-4">
      <PageHeader title="Dashboard">
        <select aria-label="Period" className={`${inputClass} !w-40`} value={period} onChange={(e) => setPeriod(e.target.value)}>
          {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {period === 'custom' && (
          <>
            <input aria-label="From" type="date" className={`${inputClass} !w-40`} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <input aria-label="To" type="date" className={`${inputClass} !w-40`} value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
      </PageHeader>
      <ErrorBox error={err} />
      {totals && (
        <div className="grid gap-3 sm:grid-cols-4 xl:grid-cols-7">
          {tiles.map(([k, label, f, color]) => (
            <div key={k} className="rounded-lg px-3 py-3 text-[#fff]" style={{ background: color }}>
              <div className="text-xs uppercase opacity-90">{label}</div>
              <div className="text-xl font-semibold">{f(totals[k] ?? 0)}</div>
            </div>
          ))}
        </div>
      )}
      {hours.data && (
        <Card>
          <h2 className="mb-2 font-medium">By hour</h2>
          <HourChart rows={hours.data.items} tiles={tiles} />
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {[['campaign_id', 'Campaign'], ['landing_id', 'Landing page'], ['offer_id', 'Offer'], ['source_id', 'Source']].map(([g, label]) => (
          <Breakdown key={g} group={g} label={label} range={range} tiles={tiles} />
        ))}
      </div>
      <Card>
        <h2 className="mb-2 font-medium">Recent clicks</h2>
        <DataTable
          rows={recent.data?.items?.slice(0, 10)}
          rowKey={(c) => c.subid}
          empty="No clicks yet."
          columns={[
            { key: 'created_at', label: 'Time', render: (c) => formatTime(c.created_at) },
            { key: 'campaign_name', label: 'Campaign', render: (c) => c.campaign_name ?? `#${c.campaign_id}` },
            { key: 'geo', label: 'Location', render: (c) => [c.country, c.city].filter(Boolean).join(' / ') || '—' },
            { key: 'device', label: 'Device', render: (c) => c.device_type ?? '—' },
            { key: 'subid', label: 'Subid', render: (c) => <code>{c.subid}</code> },
          ]}
        />
      </Card>
      {health.data?.health && <Health health={health.data.health} />}
    </div>
  );
}

/** One breakdown table: the groups with traffic in the period, biggest first, with a totals row. */
function Breakdown({ group, label, range, tiles }) {
  const q = useQuery({ queryKey: ['dash', [group], range.from, range.to], queryFn: () => api('/reports/query', { method: 'POST', body: { ...range, group_by: [group] } }), refetchInterval: 30_000 });
  if (!q.data) return <Card><h2 className="mb-2 font-medium">{label}</h2>{q.error ? <ErrorBox error={q.error} /> : <div className="text-sm text-slate-500">Loading…</div>}</Card>;
  const rows = q.data.items.filter((r) => r.keys[0] !== null && r.keys[0] !== '').map((r) => ({ ...r, name: r.names?.[0] ?? `#${r.keys[0]}` })).sort((a, b) => b.clicks - a.clicks).slice(0, 10);
  const cols = tiles.filter(([k]) => ['clicks', 'conversions', 'cost_inr', 'revenue_confirmed_inr', 'profit_inr', 'roi'].includes(k));
  const total = totalsOf(q.data.items);
  return (
    <Card>
      <h2 className="mb-2 font-medium">{label}</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500"><tr><th className="py-1 pr-2 font-medium">{label}</th>{cols.map(([k, l]) => <th key={k} className="px-2 py-1 font-medium">{l}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => <tr key={r.keys[0]}><td className="py-1 pr-2">{r.name}</td>{cols.map(([k, , f]) => <td key={k} className="px-2 py-1 tabular-nums">{f(r[k] ?? null)}</td>)}</tr>)}
            {!rows.length && <tr><td className="py-2 text-slate-500" colSpan={cols.length + 1}>No traffic in this period.</td></tr>}
            <tr className="font-medium"><td className="py-1 pr-2">Total</td>{cols.map(([k, , f]) => <td key={k} className="px-2 py-1 tabular-nums">{f(total[k] ?? null)}</td>)}</tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}
