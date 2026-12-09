import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatJson, formatTime } from '../format.js';
import Filters from '../components/Filters.jsx';
import { DataTable, ErrorBox, PageHeader, Pagination } from '../components/ui.jsx';

export default function Clicks() {
  const [filters, setFilters] = useState({ campaign_id: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['clicks', filters, page],
    queryFn: () => api(`/clicks${qs({ ...filters, page })}`),
    refetchInterval: 15_000,
  });

  const columns = [
    { key: 'created_at', label: 'Time', render: (c) => formatTime(c.created_at) },
    { key: 'subid', label: 'Subid', render: (c) => <code>{c.subid}</code> },
    { key: 'campaign_name', label: 'Campaign', render: (c) => c.campaign_name ?? `#${c.campaign_id}` },
    { key: 'ip', label: 'IP' },
    { key: 'user_agent', label: 'User agent', render: (c) => <span className="break-all text-xs">{c.user_agent}</span> },
    { key: 'params', label: 'Parameters', render: (c) => <span className="break-all text-xs">{formatJson(c.params)}</span> },
  ];

  return (
    <div>
      <PageHeader title="Click log" />
      <Filters
        value={filters}
        onChange={(v) => {
          setFilters(v);
          setPage(1);
        }}
      />
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} rowKey={(c) => c.subid} empty="No clicks match." />
      <Pagination data={q.data} page={page} setPage={setPage} />
    </div>
  );
}
