import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatTime } from '../format.js';
import { Button, DataTable, ErrorBox, Notice, PageHeader, Pagination, StatusBadge, inputClass } from '../components/ui.jsx';

export const attemptState = (a) => (a.ok ? 'sent' : a.will_retry ? 'pending' : 'failed');

export function ResendButton({ id }) {
  const qc = useQueryClient();
  const resend = useMutation({
    mutationFn: () => api(`/postbacks/out/${id}/resend`, { method: 'POST' }),
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ['postbacks-out'] }), 1500),
  });
  return (
    <span>
      <Button variant="secondary" disabled={resend.isPending} onClick={() => resend.mutate()}>
        {resend.isSuccess ? 'Queued' : 'Resend'}
      </Button>
      {resend.error && <span className="ml-2 text-xs text-red-700">{resend.error.message}</span>}
    </span>
  );
}

export const attemptColumns = [
  { key: 'sent_at', label: 'Time', render: (a) => formatTime(a.sent_at) },
  { key: 'state', label: 'Result', render: (a) => <StatusBadge status={attemptState(a)} /> },
  { key: 'http_status', label: 'HTTP', render: (a) => a.http_status ?? a.error ?? '—' },
  { key: 'attempt', label: 'Attempt' },
  { key: 'status', label: 'Status', render: (a) => a.status ?? '—' },
  { key: 'target_type', label: 'Target', render: (a) => `${a.target_type}${a.target_id ? ` #${a.target_id}` : ''}` },
  { key: 'url', label: 'Request', render: (a) => <span className="break-all text-xs">{a.method} {a.url}</span> },
  { key: 'response', label: 'Response', render: (a) => <span className="break-all text-xs">{a.response ?? ''}</span> },
];

export default function OutgoingLog() {
  const [state, setState] = useState('');
  const [target, setTarget] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['postbacks-out', state, target, page],
    queryFn: () => api(`/postbacks/out${qs({ state, target, page })}`),
    refetchInterval: 10_000,
  });
  const columns = [
    ...attemptColumns,
    { key: 'conversion_id', label: 'Conversion', render: (a) => (a.conversion_id ? <Link className="underline" to={`/conversions/${a.conversion_id}`}>#{a.conversion_id}</Link> : '—') },
    { key: 'resend', label: '', render: (a) => <ResendButton id={a.id} /> },
  ];
  return (
    <div>
      <PageHeader title="Outgoing postback log" />
      <Notice tone="warn">Failed postbacks retry by themselves (after 1 min, 5 min, 30 min, 2 h, 6 h). "Resend" sends the same request again as a new job.</Notice>
      <div className="mb-3 grid gap-2 sm:grid-cols-4">
        <select aria-label="Result" className={inputClass} value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}>
          <option value="">All results</option>
          <option value="sent">Sent</option>
          <option value="pending">Failed, will retry</option>
          <option value="failed">Failed, gave up</option>
        </select>
        <select aria-label="Target" className={inputClass} value={target} onChange={(e) => { setTarget(e.target.value); setPage(1); }}>
          <option value="">All targets</option>
          <option value="source">Affiliate (source)</option>
          <option value="campaign">Campaign postback</option>
          <option value="test">Test</option>
        </select>
      </div>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} rowKey={(a) => a.id} empty="No outgoing postbacks yet." />
      <Pagination data={q.data} page={page} setPage={setPage} />
    </div>
  );
}
