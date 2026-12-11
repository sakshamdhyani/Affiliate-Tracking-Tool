import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { DataTable, ErrorBox, PageHeader } from '../components/ui.jsx';

// The same rules the tracker pays by (CPL and CPA).
const PAYS = { CPL: 'Each lead (also if later rejected; not trash)', CPA: 'Each sale' };

export default function Rates() {
  const q = useQuery({ queryKey: ['portal-rates'], queryFn: () => api('/portal/rates') });
  const columns = [
    { key: 'offer_name', label: 'Offer', render: (r) => r.offer_name ?? 'Any offer' },
    { key: 'country', label: 'Country', render: (r) => r.country ?? 'Any' },
    { key: 'amount', label: 'You get', render: (r) => `${r.amount} ${r.currency}` },
    { key: 'model', label: 'For', render: (r) => PAYS[r.model] ?? r.model },
    { key: 'valid_from', label: 'Since', render: (r) => (r.upcoming ? `Starts ${formatTime(r.valid_from)}` : formatTime(r.valid_from)) },
  ];
  return (
    <div>
      <PageHeader title="Your rates" />
      <p className="mb-3 text-sm text-slate-600">
        When more than one line fits a conversion, the one that names the offer or country wins. A change applies to new conversions only.
      </p>
      <ErrorBox error={q.error} />
      {q.isPending && <div className="text-slate-500">Loading…</div>}
      {q.data && <DataTable columns={columns} rows={q.data.items} empty="No rates are set yet. Ask your manager." />}
    </div>
  );
}
