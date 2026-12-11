import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatTime } from '../format.js';
import { DataTable, ErrorBox, PageHeader, Pagination, inputClass } from '../components/ui.jsx';

const ENTITIES = [
  'campaign', 'flow', 'flow_order', 'campaign_postback', 'offer', 'landing', 'source', 'payout_rule', 'domain', 'user',
  'monitor', 'bot_ip', 'bot_user_agent', 'saved_report', 'settings', 'currency_rates', 'conversion_types', 'alert_settings', 'conversion',
];

const show = (v) => (v === null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function Diff({ diff }) {
  const rows = Object.entries(diff ?? {});
  if (!rows.length) return <span className="text-slate-500">no field changed</span>;
  return (
    <details>
      <summary className="cursor-pointer text-sm">{rows.map(([k]) => k).slice(0, 4).join(', ')}{rows.length > 4 && ` +${rows.length - 4}`}</summary>
      <ul className="mt-1 space-y-1 text-xs">
        {rows.map(([field, [before, after]]) => (
          <li key={field} className="break-all">
            <b>{field}</b>: <span className="text-red-700">{show(before)}</span> → <span className="text-green-700">{show(after)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function Audit() {
  const [filters, setFilters] = useState({ user_id: '', entity: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api('/users') });
  const q = useQuery({ queryKey: ['audit', filters, page], queryFn: () => api(`/audit${qs({ ...filters, page })}`) });
  const set = (k) => (e) => {
    setFilters({ ...filters, [k]: e.target.value });
    setPage(1);
  };

  const columns = [
    { key: 'at', label: 'Time', render: (r) => formatTime(r.at) },
    { key: 'user_email', label: 'Who' },
    { key: 'ip', label: 'IP' },
    { key: 'entity', label: 'What', render: (r) => `${r.entity.replaceAll('_', ' ')}${r.entity_id ? ` #${r.entity_id}` : ''}` },
    { key: 'action', label: 'Action' },
    { key: 'diff', label: 'Before → after', render: (r) => <Diff diff={r.diff} /> },
  ];

  return (
    <div>
      <PageHeader title="Audit log" />
      <div className="mb-3 grid gap-2 sm:grid-cols-4">
        <select aria-label="User" className={inputClass} value={filters.user_id} onChange={set('user_id')}>
          <option value="">Anyone</option>
          {users.data?.items.map((u) => (
            <option key={u.id} value={u.id}>{u.email}</option>
          ))}
        </select>
        <select aria-label="What" className={inputClass} value={filters.entity} onChange={set('entity')}>
          <option value="">Everything</option>
          {ENTITIES.map((e) => (
            <option key={e} value={e}>{e.replaceAll('_', ' ')}</option>
          ))}
        </select>
        <input aria-label="From date" type="date" className={inputClass} value={filters.from} onChange={set('from')} />
        <input aria-label="To date" type="date" className={inputClass} value={filters.to} onChange={set('to')} />
      </div>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} rowKey={(r) => r.id} empty="Nothing logged yet." />
      <Pagination data={q.data} page={page} setPage={setPage} />
      <p className="mt-2 text-xs text-slate-500">Kept for 12 months. Passwords, bot tokens and the postback key are hidden.</p>
    </div>
  );
}
