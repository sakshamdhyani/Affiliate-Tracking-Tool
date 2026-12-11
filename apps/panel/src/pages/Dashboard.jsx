import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime, num, rupees } from '../format.js';
import { Card, DataTable, ErrorBox, Notice, PageHeader } from '../components/ui.jsx';

const CARDS = [
  ['clicks', 'Clicks', num],
  ['leads', 'Leads', num],
  ['sales', 'Sales', num],
  ['revenue_confirmed_inr', 'Revenue (confirmed)', rupees],
  ['payout_inr', 'Payout', rupees],
  ['cost_inr', 'Cost', rupees],
  ['profit_inr', 'Profit', rupees],
];

/** Clicks per hour: a solid bar for today beside a light one for yesterday. */
function HourChart({ byHour }) {
  const of = (rows) => new Map(rows.map((r) => [r.hour, r.clicks]));
  const today = of(byHour.today);
  const yesterday = of(byHour.yesterday);
  const max = Math.max(1, ...today.values(), ...yesterday.values());
  return (
    <div>
      <div className="flex h-32 items-end gap-0.5">
        {Array.from({ length: 24 }, (_, hour) => (
          <div key={hour} className="flex h-full flex-1 items-end gap-px" title={`${hour}:00 — today ${today.get(hour) ?? 0}, yesterday ${yesterday.get(hour) ?? 0}`}>
            <div className="flex-1 bg-slate-300" style={{ height: `${((yesterday.get(hour) ?? 0) / max) * 100}%` }} />
            <div className="flex-1 bg-slate-800" style={{ height: `${((today.get(hour) ?? 0) / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-slate-500">
        <span>0:00</span>
        <span>12:00</span>
        <span>23:00</span>
      </div>
      <div className="mt-1 text-xs text-slate-500">Dark = today, light = yesterday</div>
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
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api('/dashboard'), refetchInterval: 30_000 });
  if (q.isPending) return <div className="text-slate-500">Loading…</div>;
  if (q.isError) return <ErrorBox error={q.error} />;
  const d = q.data;
  const top = (label) => [
    { key: 'name', label },
    { key: 'clicks', label: 'Clicks', render: (r) => num(r.clicks) },
    { key: 'conversions', label: 'Conversions', render: (r) => num(r.conversions) },
    // The server leaves revenue and profit out for people who may not see them.
    ...('profit_inr' in d.today ? [{ key: 'profit_inr', label: 'Profit', render: (r) => rupees(r.profit_inr) }] : []),
  ];
  return (
    <div className="space-y-4">
      <PageHeader title="Dashboard" />
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-7">
        {CARDS.filter(([key]) => key in d.today).map(([key, label, format]) => (
          <Card key={key}>
            <div className="text-xs uppercase text-slate-500">{label}</div>
            <div className="text-xl font-semibold">{format(d.today[key])}</div>
            <div className="text-xs text-slate-500">Yesterday by now: {format(d.yesterday[key])}</div>
          </Card>
        ))}
      </div>
      <Card>
        <h2 className="mb-2 font-medium">Clicks by hour</h2>
        <HourChart byHour={d.by_hour} />
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <h2 className="mb-2 font-medium">Top campaigns today</h2>
          <DataTable columns={top('Campaign')} rows={d.top_campaigns} rowKey={(r) => r.id} empty="No traffic yet today." />
        </div>
        <div>
          <h2 className="mb-2 font-medium">Top affiliates today</h2>
          <DataTable columns={top('Affiliate')} rows={d.top_sources} rowKey={(r) => r.id} empty="No affiliate traffic yet today." />
        </div>
      </div>
      {d.health && <Health health={d.health} />}
    </div>
  );
}
