import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { STATUSES } from '../fields.js';
import { Button, Card, ErrorBox, Notice, PageHeader } from '../components/ui.jsx';

export default function Statuses() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['conversion-types'], queryFn: () => api('/conversion-types') });
  const [next, setNext] = useState(null);
  useEffect(() => {
    if (q.data) setNext(Object.fromEntries(q.data.items.map((t) => [t.status, t.next_statuses])));
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api('/conversion-types', { method: 'PUT', body: next }),
    onSuccess: (data) => qc.setQueryData(['conversion-types'], data),
  });
  const toggle = (from, to) =>
    setNext({ ...next, [from]: next[from].includes(to) ? next[from].filter((s) => s !== to) : [...next[from], to] });

  return (
    <div>
      <PageHeader title="Statuses">
        <Button disabled={!next || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </PageHeader>
      <p className="mb-3 text-sm text-slate-600">Which status a conversion may move to. A change that is not ticked is refused and logged as "status change not allowed".</p>
      <ErrorBox error={q.error ?? save.error} />
      {save.isSuccess && <Notice>Saved.</Notice>}
      {next && (
        <Card>
          <div className="space-y-3">
            {q.data.items.map((t) => (
              <div key={t.status} className="flex flex-wrap items-center gap-4 border-b border-slate-100 pb-3 last:border-0">
                <div className="w-24 font-medium">{t.status}</div>
                <div className="text-xs text-slate-500">{t.revenue_bucket === 'none' ? 'no revenue' : `revenue: ${t.revenue_bucket}`}</div>
                <div className="flex flex-wrap gap-3 text-sm">
                  <span className="text-slate-500">can become →</span>
                  {STATUSES.filter((s) => s !== t.status).map((s) => (
                    <label key={s} className="flex items-center gap-1">
                      <input type="checkbox" checked={next[t.status].includes(s)} onChange={() => toggle(t.status, s)} /> {s}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
