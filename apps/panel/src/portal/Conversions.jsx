import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { STATUSES } from '../fields.js';
import { formatTime } from '../format.js';
import { DataTable, ErrorBox, PageHeader, Pagination, StatusBadge, inputClass } from '../components/ui.jsx';

export default function Conversions() {
  const [filters, setFilters] = useState({ click_id: '', status: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['portal-conversions', filters, page], queryFn: () => api(`/portal/conversions${qs({ ...filters, page })}`) });
  const set = (k) => (e) => {
    setFilters({ ...filters, [k]: e.target.value });
    setPage(1);
  };

  const columns = [
    { key: 'created_at', label: 'Time', render: (c) => formatTime(c.created_at) },
    { key: 'click_id', label: 'Your click ID', render: (c) => <code className="break-all text-xs">{c.click_id ?? '—'}</code> },
    { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
    { key: 'payout', label: 'Payout', render: (c) => `${c.payout} ${c.payout_currency ?? ''}`.trim() },
    { key: 'link', label: 'Link' },
    { key: 'offer_name', label: 'Offer' },
    { key: 'country', label: 'Country', render: (c) => c.country ?? '—' },
    { key: 'subs', label: 'Sub IDs', render: (c) => [1, 2, 3, 4, 5].map((i) => c[`sub_id_${i}`]).filter(Boolean).join(', ') || '—' },
  ];

  return (
    <div>
      <PageHeader title="Conversions" />
      <div className="mb-3 grid gap-2 sm:grid-cols-4">
        <input aria-label="Click ID" className={inputClass} placeholder="Search your click ID" value={filters.click_id} onChange={set('click_id')} />
        <select aria-label="Status" className={inputClass} value={filters.status} onChange={set('status')}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <input aria-label="From date" type="date" className={inputClass} value={filters.from} onChange={set('from')} />
        <input aria-label="To date" type="date" className={inputClass} value={filters.to} onChange={set('to')} />
      </div>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} empty="No conversions match." />
      <Pagination data={q.data} page={page} setPage={setPage} />
    </div>
  );
}
