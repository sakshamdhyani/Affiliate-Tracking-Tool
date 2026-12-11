import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, download } from '../api.js';
import { num, today } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Notice, PageHeader, inputClass } from '../components/ui.jsx';
import { money, percent } from './format.js';

const FIELDS = {
  day: 'Date', campaign_id: 'Link', offer_id: 'Offer', country: 'Country', device_type: 'Device',
  ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`sub_id_${i + 1}`, `sub_id_${i + 1}`])),
};
// Links and offers are picked by grouping; the other fields can also be filtered by value.
const FILTERABLE = Object.entries(FIELDS).filter(([f]) => !['day', 'campaign_id', 'offer_id'].includes(f));

const initial = () => ({ from: today(-6), to: today(), group_by: ['day'], filters: [] });

export default function Stats() {
  const [def, setDef] = useState(initial);
  const [applied, setApplied] = useState(initial);
  const [filter, setFilter] = useState({ field: 'country', text: '' });
  const result = useQuery({ queryKey: ['portal-report', applied], queryFn: () => api('/portal/reports/query', { method: 'POST', body: applied }) });
  const exportCsv = useMutation({ mutationFn: () => download('/portal/reports/export', applied, `stats-${applied.from}-${applied.to}.csv`) });

  const set = (patch) => setDef((d) => ({ ...d, ...patch }));
  const setGroup = (i, value) => {
    const next = [0, 1, 2].map((n) => (n === i ? value : (def.group_by[n] ?? '')));
    set({ group_by: [...new Set(next.filter(Boolean))] });
  };
  const addFilter = () => {
    const values = filter.text.split(',').map((v) => v.trim()).filter(Boolean);
    if (!values.length) return;
    set({ filters: [...def.filters.filter((f) => f.field !== filter.field), { field: filter.field, values }] });
    setFilter({ ...filter, text: '' });
  };

  const data = result.data;
  const rows = data ? [...data.items, ...(data.group_by.length ? [{ total: true, names: [], ...data.totals }] : [data.totals])] : [];
  const columns = data
    ? [
        ...data.group_by.map((g, i) => ({ key: g, label: FIELDS[g], render: (r) => (r.total ? (i === 0 ? <b>Total</b> : '') : r.names[i] || '(empty)') })),
        ...[['clicks', 'Clicks'], ['unique_clicks', 'Unique'], ['leads', 'Leads'], ['sales', 'Sales'], ['rejected', 'Rejected'], ['trash', 'Trash']].map(
          ([key, label]) => ({ key, label, render: (r) => num(r[key]) }),
        ),
        { key: 'cr', label: 'CR', render: (r) => percent(r.cr) },
        { key: 'payout', label: 'Payout', render: (r) => money(r.payout) },
        { key: 'payout_per_click', label: 'Per click', render: (r) => money(r.payout_per_click) },
      ]
    : [];

  return (
    <div>
      <PageHeader title="Stats">
        <Button variant="secondary" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
          {exportCsv.isPending ? 'Exporting…' : 'Export CSV'}
        </Button>
      </PageHeader>
      <Card className="mb-3">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(def);
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <input aria-label="From date" type="date" required className={inputClass} value={def.from} onChange={(e) => set({ from: e.target.value })} />
            <input aria-label="To date" type="date" required className={inputClass} value={def.to} onChange={(e) => set({ to: e.target.value })} />
            {[0, 1, 2].map((i) => (
              <select key={i} aria-label={`Group ${i + 1}`} className={inputClass} value={def.group_by[i] ?? ''} onChange={(e) => setGroup(i, e.target.value)}>
                <option value="">{i === 0 ? 'No grouping' : 'Then by…'}</option>
                {Object.entries(FIELDS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Filter field" className={`${inputClass} sm:!w-40`} value={filter.field} onChange={(e) => setFilter({ ...filter, field: e.target.value })}>
              {FILTERABLE.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
            <input
              aria-label="Filter values"
              className={`${inputClass} sm:!w-64`}
              placeholder="Values, comma separated"
              value={filter.text}
              onChange={(e) => setFilter({ ...filter, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                addFilter();
              }}
            />
            <Button variant="secondary" onClick={addFilter}>Add filter</Button>
            {def.filters.map((f) => (
              <button key={f.field} type="button" className="rounded-full bg-slate-200 px-3 py-1 text-xs" onClick={() => set({ filters: def.filters.filter((x) => x.field !== f.field) })}>
                {FIELDS[f.field]}: {f.values.join(', ')} ✕
              </button>
            ))}
          </div>
          <Button type="submit">Show</Button>
        </form>
      </Card>
      <ErrorBox error={result.error ?? exportCsv.error} />
      {data?.limited_from && <Notice tone="warn">Details are only kept from {data.limited_from}; earlier days are not included.</Notice>}
      {result.isPending && <div className="text-slate-500">Loading…</div>}
      {data && <DataTable columns={columns} rows={rows} />}
    </div>
  );
}
