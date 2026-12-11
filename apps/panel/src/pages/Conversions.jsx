import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, qs } from '../api.js';
import { STATUSES } from '../fields.js';
import { formatTime } from '../format.js';
import Filters from '../components/Filters.jsx';
import { useUser } from '../components/user.js';
import { DataTable, ErrorBox, PageHeader, Pagination, StatusBadge, inputClass } from '../components/ui.jsx';

export default function Conversions() {
  const [filters, setFilters] = useState({ campaign_id: '', from: '', to: '', status: '' });
  const [page, setPage] = useState(1);
  const { can_see_revenue: revenue } = useUser();
  const q = useQuery({
    queryKey: ['conversions', filters, page],
    queryFn: () => api(`/conversions${qs({ ...filters, page })}`),
    refetchInterval: 15_000,
  });

  const money = (v, cur) => (v === null ? '—' : `${v} ${cur ?? ''}`.trim());
  const columns = [
    { key: 'created_at', label: 'Time', render: (c) => formatTime(c.created_at) },
    { key: 'subid', label: 'Subid', render: (c) => <Link className="underline" to={`/conversions/${c.id}`}><code>{c.subid}</code></Link> },
    { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
    ...(revenue ? [{ key: 'revenue', label: 'Revenue', render: (c) => money(c.revenue, c.revenue_currency) }] : []),
    { key: 'payout', label: 'Payout', render: (c) => (c.payout === null ? '—' : `${money(c.payout, c.payout_currency)}${c.payable ? '' : ' (not payable)'}`) },
    { key: 'source_name', label: 'Affiliate', render: (c) => c.source_name ?? '—' },
    { key: 'external_id', label: 'Click ID', render: (c) => c.external_id ?? '—' },
    { key: 'tid', label: 'Tid', render: (c) => c.tid || '—' },
    { key: 'campaign_name', label: 'Campaign', render: (c) => c.campaign_name ?? `#${c.campaign_id}` },
    { key: 'updated_at', label: 'Updated', render: (c) => formatTime(c.updated_at) },
  ];

  return (
    <div>
      <PageHeader title="Conversion log" />
      <Filters
        value={filters}
        onChange={(v) => {
          setFilters(v);
          setPage(1);
        }}
      >
        <select
          aria-label="Status"
          className={inputClass}
          value={filters.status}
          onChange={(e) => {
            setFilters({ ...filters, status: e.target.value });
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {STATUSES.map((st) => (
            <option key={st} value={st}>{st}</option>
          ))}
        </select>
      </Filters>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} rowKey={(c) => c.id} empty="No conversions match." />
      <Pagination data={q.data} page={page} setPage={setPage} />
    </div>
  );
}
