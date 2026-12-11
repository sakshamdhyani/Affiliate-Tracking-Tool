import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { num } from '../format.js';
import { Card, ErrorBox, PageHeader } from '../components/ui.jsx';
import { money } from './format.js';

const PERIODS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['month', 'This month']];
const COUNTS = [['clicks', 'Clicks'], ['leads', 'Leads'], ['sales', 'Sales'], ['rejected', 'Rejected'], ['trash', 'Trash']];

export default function Overview() {
  const q = useQuery({ queryKey: ['portal-overview'], queryFn: () => api('/portal/overview'), refetchInterval: 60_000 });
  return (
    <div>
      <PageHeader title="Overview" />
      <ErrorBox error={q.error} />
      {q.isPending && <div className="text-slate-500">Loading…</div>}
      {q.data && (
        <div className="grid gap-3 sm:grid-cols-3">
          {PERIODS.map(([key, label]) => (
            <Card key={key}>
              <h2 className="text-xs uppercase text-slate-500">{label}</h2>
              <div className="mb-2 text-xl font-semibold">{money(q.data[key].payout)}</div>
              <dl className="text-sm">
                {COUNTS.map(([field, name]) => (
                  <div key={field} className="flex justify-between border-b border-slate-100 py-0.5">
                    <dt className="text-slate-500">{name}</dt>
                    <dd>{num(q.data[key][field])}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
