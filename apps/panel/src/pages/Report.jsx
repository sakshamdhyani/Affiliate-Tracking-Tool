import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { DataTable, ErrorBox, PageHeader, inputClass } from '../components/ui.jsx';

/** Money is totalled per currency until v0.4 converts to INR. */
function Money({ money, field }) {
  const entries = Object.entries(money ?? {});
  if (!entries.length) return '—';
  return (
    <div>
      {entries.map(([cur, m]) => (
        <div key={cur} className="whitespace-nowrap">{m[field]} {cur}</div>
      ))}
    </div>
  );
}

const cr = (r) => (r.clicks ? `${(((r.leads + r.sales + r.rejected + r.trash) / r.clicks) * 100).toFixed(1)}%` : '—');

export default function Report() {
  const [group, setGroup] = useState('campaign');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useQuery({ queryKey: ['report-daily', group, from, to], queryFn: () => api(`/reports/daily${qs({ group, from, to })}`) });

  const columns = [
    { key: 'date', label: 'Date', render: (r) => r.date ?? 'Total' },
    { key: 'key_name', label: group === 'campaign' ? 'Campaign' : 'Affiliate', render: (r) => r.key_name ?? '' },
    { key: 'clicks', label: 'Clicks' },
    { key: 'unique_clicks', label: 'Unique' },
    { key: 'leads', label: 'Leads' },
    { key: 'sales', label: 'Sales' },
    { key: 'rejected', label: 'Rejected' },
    { key: 'trash', label: 'Trash' },
    { key: 'cr', label: 'CR', render: cr },
    { key: 'revenue', label: 'Revenue (confirmed / hold)', render: (r) => (
      <div>
        {Object.entries(r.money ?? {}).map(([cur, m]) => <div key={cur} className="whitespace-nowrap">{m.revenue_confirmed} / {m.revenue_hold} {cur}</div>)}
        {!Object.keys(r.money ?? {}).length && '—'}
      </div>
    ) },
    { key: 'payout', label: 'Payout', render: (r) => <Money money={r.money} field="payout" /> },
    { key: 'profit', label: 'Profit', render: (r) => <Money money={r.money} field="profit" /> },
  ];
  const rows = q.data ? [...q.data.items, { ...q.data.totals, date: null, key_name: '', key_id: 'total' }] : [];

  return (
    <div>
      <PageHeader title="Daily report" />
      <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <select aria-label="Group by" className={inputClass} value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="campaign">Group by campaign</option>
          <option value="source">Group by affiliate</option>
        </select>
        <input aria-label="From date" type="date" className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} />
        <input aria-label="To date" type="date" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Empty dates = last 7 days. Conversions count on the day they were first recorded, by current status. Profit = confirmed revenue − payable payout, per currency (no conversion to INR before v0.4).
      </p>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={rows} rowKey={(r, i) => `${r.date}-${r.key_id}-${i}`} empty="No data in this range." />
    </div>
  );
}
