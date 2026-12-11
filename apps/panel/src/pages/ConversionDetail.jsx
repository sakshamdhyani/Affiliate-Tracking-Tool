import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Card, DataTable, ErrorBox, PageHeader, StatusBadge } from '../components/ui.jsx';
import { ResendButton, attemptColumns } from './OutgoingLog.jsx';

const money = (amount, cur) => (amount === null || amount === undefined ? '—' : `${amount} ${cur ?? ''}`.trim());

export default function ConversionDetail() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['conversion', id], queryFn: () => api(`/conversions/${id}`) });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <div className="text-slate-500">Loading…</div>;
  const { conversion: c, history, outgoing } = q.data;

  const facts = [
    ['Subid', <code key="s">{c.subid}</code>],
    ['Status', <StatusBadge key="st" status={c.status} />],
    ['Tid', c.tid || '—'],
    ['Campaign', c.campaign_name ?? `#${c.campaign_id}`],
    ['Affiliate', c.source_name ?? '—'],
    ['Click ID (external_id)', c.external_id ?? '—'],
    ...('revenue' in c ? [['Revenue (from CRM)', money(c.revenue, c.revenue_currency)]] : []),
    ['Payout (to affiliate)', money(c.payout, c.payout_currency)],
    ['Payable now', c.payable ? 'yes' : 'no'],
    ['Payout rule used', c.payout_rule_id ? `#${c.payout_rule_id}: ${c.rule_model} ${c.rule_amount} ${c.rule_currency} (rule may have changed since)` : 'none'],
    ['Created', formatTime(c.created_at)],
    ['Updated', formatTime(c.updated_at)],
  ];

  return (
    <div>
      <PageHeader title={`Conversion #${c.id}`}>
        <Link className="text-sm underline" to="/conversions">← Conversion log</Link>
      </PageHeader>
      <Card className="mb-4">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {facts.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 border-b border-slate-100 py-1 text-sm">
              <dt className="text-slate-500">{k}</dt>
              <dd className="text-right">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <h2 className="mb-2 font-medium">Status history</h2>
      <div className="mb-4">
        <DataTable
          columns={[
            { key: 'at', label: 'Time', render: (h) => formatTime(h.at) },
            { key: 'from_status', label: 'From', render: (h) => h.from_status ?? '—' },
            { key: 'to_status', label: 'To', render: (h) => <StatusBadge status={h.to_status} /> },
            { key: 'via', label: 'Via' },
          ]}
          rows={history}
          rowKey={(h) => h.id}
        />
      </div>
      <h2 className="mb-2 font-medium">Outgoing postbacks</h2>
      <DataTable
        columns={[...attemptColumns, { key: 'resend', label: '', render: (a) => <ResendButton id={a.id} /> }]}
        rows={outgoing}
        rowKey={(a) => a.id}
        empty="Nothing was sent for this conversion."
      />
    </div>
  );
}
