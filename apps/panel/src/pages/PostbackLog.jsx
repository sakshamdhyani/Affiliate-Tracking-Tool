import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatJson, formatTime } from '../format.js';
import { DataTable, ErrorBox, PageHeader, Pagination, StatusBadge, inputClass } from '../components/ui.jsx';

export default function PostbackLog() {
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['postbacks-in', outcome, page],
    queryFn: () => api(`/postbacks/in${qs({ outcome, page })}`),
    refetchInterval: 15_000,
  });

  const columns = [
    { key: 'received_at', label: 'Time', render: (r) => formatTime(r.received_at) },
    { key: 'method', label: 'Method' },
    {
      key: 'request',
      label: 'Request',
      render: (r) => <span className="break-all text-xs">{formatJson({ ...r.query, ...r.body })}</span>,
    },
    { key: 'ip', label: 'IP' },
    { key: 'outcome', label: 'Outcome', render: (r) => <StatusBadge status={r.outcome} /> },
    { key: 'error', label: 'Reason', render: (r) => r.error ?? '' },
  ];

  return (
    <div>
      <PageHeader title="Incoming postback log" />
      <div className="mb-3 max-w-xs">
        <select
          aria-label="Outcome"
          className={inputClass}
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All requests</option>
          <option value="ok">Accepted only</option>
          <option value="error">Errors only</option>
        </select>
      </div>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} rowKey={(r) => r.id} empty="No postbacks received yet." />
      <Pagination data={q.data} page={page} setPage={setPage} />
    </div>
  );
}
