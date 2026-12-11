import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatJson, formatTime } from '../format.js';
import Filters from '../components/Filters.jsx';
import { DataTable, ErrorBox, PageHeader, Pagination, inputClass } from '../components/ui.jsx';

export default function Clicks() {
  const [filters, setFilters] = useState({ campaign_id: '', from: '', to: '', country: '', device_type: '', is_bot: '', is_unique: '' });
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
    { key: 'geo', label: 'Location', render: (c) => [c.country, c.city].filter(Boolean).join(' / ') || '—' },
    { key: 'isp', label: 'ISP', render: (c) => c.isp ?? '—' },
    { key: 'device', label: 'Device', render: (c) => `${c.device_type ?? ''} ${c.device_model ?? ''}`.trim() || '—' },
    { key: 'os', label: 'OS / browser', render: (c) => [c.os && `${c.os} ${c.os_version ?? ''}`, c.browser].filter(Boolean).join(' · ') || '—' },
    { key: 'language', label: 'Lang', render: (c) => c.language ?? '—' },
    { key: 'is_bot', label: 'Bot', render: (c) => (c.is_bot ? `yes (${c.bot_reason})` : 'no') },
    { key: 'flow_name', label: 'Flow', render: (c) => c.flow_name ?? '—' },
    { key: 'route_reason', label: 'Route', render: (c) => c.route_reason ?? '—' },
    { key: 'landing_name', label: 'Landing', render: (c) => (c.landing_id ? `${c.landing_name ?? c.landing_id}${c.lp_clicked_at ? ` ✔ ${formatTime(c.lp_clicked_at)}` : ''}` : '—') },
    { key: 'unique', label: 'Unique', render: (c) => [c.is_unique_campaign && 'campaign', c.is_unique_flow && 'flow', c.is_unique_global && 'global'].filter(Boolean).join(', ') || 'no' },
    { key: 'user_agent', label: 'User agent', render: (c) => <span className="break-all text-xs">{c.user_agent}</span> },
    { key: 'source_name', label: 'Affiliate', render: (c) => c.source_name ?? '—' },
    {
      key: 'fields',
      label: 'Tracking fields',
      render: (c) => (
        <div className="break-all text-xs">
          {Object.entries(c.fields ?? {}).map(([k, v]) => `${k}=${v}`).join('  ') || '—'}
          {c.unresolved_params?.length > 0 && (
            <div className="mt-1 rounded bg-amber-100 px-1 text-amber-900" title="The affiliate sent the macro name instead of a value">
              Unresolved macro: {c.unresolved_params.join(', ')}
            </div>
          )}
        </div>
      ),
    },
    { key: 'extra_params', label: 'Extra parameters', render: (c) => <span className="break-all text-xs">{formatJson(c.extra_params)}</span> },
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
      >
        <input aria-label="Country" className={inputClass} placeholder="Country (IN)" maxLength={2} value={filters.country} onChange={(e) => { setFilters({ ...filters, country: e.target.value.toUpperCase() }); setPage(1); }} />
        <select aria-label="Device type" className={inputClass} value={filters.device_type} onChange={(e) => { setFilters({ ...filters, device_type: e.target.value }); setPage(1); }}>
          <option value="">All devices</option>
          <option value="mobile">mobile</option>
          <option value="tablet">tablet</option>
          <option value="desktop">desktop</option>
        </select>
        <select aria-label="Bots" className={inputClass} value={filters.is_bot} onChange={(e) => { setFilters({ ...filters, is_bot: e.target.value }); setPage(1); }}>
          <option value="">Bots and humans</option>
          <option value="true">Bots only</option>
          <option value="false">No bots</option>
        </select>
        <select aria-label="Unique" className={inputClass} value={filters.is_unique} onChange={(e) => { setFilters({ ...filters, is_unique: e.target.value }); setPage(1); }}>
          <option value="">Unique and repeat</option>
          <option value="true">Unique in campaign</option>
        </select>
      </Filters>
      <ErrorBox error={q.error} />
      <DataTable columns={columns} rows={q.data?.items} rowKey={(c) => c.subid} empty="No clicks match." />
      <Pagination data={q.data} page={page} setPage={setPage} />
    </div>
  );
}
