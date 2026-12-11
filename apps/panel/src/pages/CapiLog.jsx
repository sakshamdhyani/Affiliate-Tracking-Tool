import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatTime } from '../format.js';
import { DataTable, ErrorBox, PageHeader, Pagination, inputClass } from '../components/ui.jsx';

const result = (r) => {
  if (r.skipped) return `Skipped: ${r.skipped}`;
  if (r.ok) return 'Sent';
  return `Failed (try ${r.attempt}): ${r.error ?? r.http_status}`;
};

export default function CapiLog() {
  const [filter, setFilter] = useState({ campaign_id: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const query = qs({ ...filter, page });
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const log = useQuery({ queryKey: ['capi-log', query], queryFn: () => api(`/capi/log${query}`) });
  const set = (k) => (e) => {
    setFilter({ ...filter, [k]: e.target.value });
    setPage(1);
  };

  return (
    <div>
      <PageHeader title="Facebook events (CAPI)" />
      <div className="mb-3 flex flex-wrap gap-2">
        <select aria-label="Campaign" className={`${inputClass} sm:!w-56`} value={filter.campaign_id} onChange={set('campaign_id')}>
          <option value="">All campaigns</option>
          {campaigns.data?.items.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <input aria-label="From date" type="date" className={`${inputClass} sm:!w-44`} value={filter.from} onChange={set('from')} />
        <input aria-label="To date" type="date" className={`${inputClass} sm:!w-44`} value={filter.to} onChange={set('to')} />
      </div>
      <ErrorBox error={log.error} />
      <DataTable
        rows={log.data?.items}
        rowKey={(r) => r.id}
        empty="No events sent yet. Turn them on in a campaign's Conversions API section."
        columns={[
          { key: 'sent_at', label: 'When', render: (r) => formatTime(r.sent_at) },
          { key: 'campaign_name', label: 'Campaign' },
          { key: 'event_name', label: 'Event' },
          { key: 'event_id', label: 'Event ID', render: (r) => <code className="text-xs">{r.event_id}</code> },
          { key: 'result', label: 'Result', render: result },
          {
            key: 'request',
            label: 'Details',
            render: (r) =>
              r.request ? (
                <details>
                  <summary className="cursor-pointer text-xs underline">Show</summary>
                  <pre className="max-w-md overflow-x-auto text-left text-xs">{JSON.stringify(r.request, null, 2)}</pre>
                  {r.response && <div className="break-all text-xs">Answer: {r.response}</div>}
                </details>
              ) : (
                '—'
              ),
          },
        ]}
      />
      <Pagination data={log.data} page={page} setPage={setPage} />
    </div>
  );
}
