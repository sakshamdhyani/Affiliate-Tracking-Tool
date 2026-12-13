import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, download } from '../api.js';
import { num, rupees, today } from '../format.js';
import { Button, Card, ErrorBox, Notice, PageHeader, inputClass } from '../components/ui.jsx';
import { useUser } from '../components/user.js';

const FIELDS = {
  day: 'Date', hour: 'Hour', campaign_id: 'Campaign', source_id: 'Affiliate', offer_id: 'Offer', landing_id: 'Landing',
  flow_id: 'Flow', country: 'Country', device_type: 'Device', sub_id_1: 'sub_id_1',
  // Only in raw clicks (last 2 months):
  region: 'Region', city: 'City', isp: 'ISP', os: 'OS', browser: 'Browser', language: 'Language', keyword: 'Keyword',
  creative_id: 'Creative (ad)', ad_campaign_id: 'Ad / Facebook campaign', adset_id: 'Ad set', source: 'source parameter',
  external_id: 'Click ID', subid: 'subid', utm_source: 'utm_source', utm_medium: 'utm_medium', utm_campaign: 'utm_campaign',
  utm_content: 'utm_content', utm_term: 'utm_term',
  ...Object.fromEntries(Array.from({ length: 29 }, (_, i) => [`sub_id_${i + 2}`, `sub_id_${i + 2}`])),
  sub_id_10: 'sub_id_10 (placement)',
};

const percent = (v) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
const orDash = (v) => (v === null ? '—' : rupees(v));
const METRICS = {
  clicks: ['Clicks', num], unique_clicks: ['Unique', num], bots: ['Bots', num], lp_clicks: ['LP clicks', num],
  leads: ['Leads', num], sales: ['Sales', num], rejected: ['Rejected', num], trash: ['Trash', num],
  conversions: ['Conversions', num], cr: ['CR', percent], epc: ['EPC', orDash],
  revenue_hold_inr: ['Revenue hold', rupees], revenue_confirmed_inr: ['Revenue confirmed', rupees],
  revenue_rejected_inr: ['Revenue rejected', rupees], payout_inr: ['Payout', rupees], cost_inr: ['Cost', rupees],
  profit_inr: ['Profit', rupees], roi: ['ROI', percent], cpa: ['CPA', orDash], cpl: ['CPL', orDash],
};
const DEFAULT_METRICS = ['clicks', 'unique_clicks', 'leads', 'sales', 'cr', 'revenue_confirmed_inr', 'revenue_hold_inr', 'payout_inr', 'cost_inr', 'profit_inr'];
const REVENUE = /revenue|profit|^roi$|^epc$/;
const SOURCE_LABEL = { summary: 'summary', raw: 'raw (last 2 months)', conversions: 'by conversion date' };
const COUNTS = ['clicks', 'unique_clicks', 'bots', 'lp_clicks', 'leads', 'sales', 'rejected', 'trash',
  'revenue_hold_inr', 'revenue_confirmed_inr', 'revenue_rejected_inr', 'payout_inr', 'cost_inr'];

/** Subtotal of rows, with the ratios worked out again from the sums. */
function total(rows) {
  const t = Object.fromEntries(COUNTS.map((c) => [c, rows.reduce((s, r) => s + r[c], 0)]));
  t.conversions = t.leads + t.sales;
  t.profit_inr = t.revenue_confirmed_inr - t.cost_inr;
  t.cr = t.unique_clicks ? t.conversions / t.unique_clicks : null;
  t.epc = t.clicks ? t.revenue_confirmed_inr / t.clicks : null;
  t.roi = t.cost_inr ? t.profit_inr / t.cost_inr : null;
  t.cpa = t.cost_inr && t.conversions ? t.cost_inr / t.conversions : null;
  const leadsIn = t.leads + t.sales + t.rejected;
  t.cpl = t.cost_inr && leadsIn ? t.cost_inr / leadsIn : null;
  return t;
}

/** Flat rows → visible lines of the drill-down: a group line, then its children when opened. */
function lines(items, depth, levels, open, path = '') {
  const groups = new Map();
  for (const item of items) {
    const key = String(item.keys[depth]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups].flatMap(([key, rows]) => {
    const id = `${path}/${key}`;
    const leaf = depth === levels - 1;
    const line = { id, depth, leaf, name: rows[0].names[depth] || '(empty)', values: leaf ? rows[0] : total(rows) };
    return !leaf && open.has(id) ? [line, ...lines(rows, depth + 1, levels, open, id)] : [line];
  });
}

function Table({ result, metrics }) {
  const [open, setOpen] = useState(new Set());
  const levels = result.group_by.length;
  const body = levels ? lines(result.items, 0, levels, open) : [];
  const toggle = (id) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  const cells = (values) =>
    metrics.map((m) => (
      <td key={m} className="whitespace-nowrap px-3 py-1.5 text-right">
        {METRICS[m][1](values[m])}
      </td>
    ));
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-100 text-xs uppercase text-slate-600">
          <tr>
            <th className="px-3 py-2">{result.group_by.map((g) => FIELDS[g]).join(' → ') || 'Total'}</th>
            {metrics.map((m) => (
              <th key={m} className="px-3 py-2 text-right">
                {METRICS[m][0]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {body.map((line) => (
            <tr key={line.id}>
              <td className="px-3 py-1.5" style={{ paddingLeft: `${0.75 + line.depth * 1.25}rem` }}>
                {line.leaf ? (
                  line.name
                ) : (
                  <button type="button" className="text-left" onClick={() => toggle(line.id)}>
                    {open.has(line.id) ? '▾' : '▸'} {line.name}
                  </button>
                )}
              </td>
              {cells(line.values)}
            </tr>
          ))}
          <tr className="bg-slate-50 font-semibold">
            <td className="px-3 py-1.5">Total</td>
            {cells(result.totals)}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

const initial = () => ({ from: today(-6), to: today(), group_by: ['day'], filters: [], date_basis: 'click', metrics: DEFAULT_METRICS });

export default function Reports() {
  const qc = useQueryClient();
  const { can_see_revenue: revenue } = useUser();
  const allowed = (m) => revenue || !REVENUE.test(m);
  const [def, setDef] = useState(initial);
  const [filter, setFilter] = useState({ field: 'country', text: '' });
  const [applied, setApplied] = useState(initial);
  const [name, setName] = useState('');

  const result = useQuery({ queryKey: ['report', applied], queryFn: () => api('/reports/query', { method: 'POST', body: applied }) });
  const saved = useQuery({ queryKey: ['saved-reports'], queryFn: () => api('/reports/saved') });
  const refreshSaved = () => qc.invalidateQueries({ queryKey: ['saved-reports'] });
  const save = useMutation({
    mutationFn: () => api('/reports/saved', { method: 'POST', body: { name, definition: def } }),
    onSuccess: () => {
      setName('');
      refreshSaved();
    },
  });
  const remove = useMutation({ mutationFn: (id) => api(`/reports/saved/${id}`, { method: 'DELETE' }), onSuccess: refreshSaved });
  // Exports the report on screen, not changes in the form that have not been run yet.
  const exportCsv = useMutation({ mutationFn: () => download('/reports/export', applied, `report-${applied.from}-${applied.to}.csv`) });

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
  const load = (report) => {
    const next = { ...initial(), ...report.definition };
    setDef(next);
    setApplied(next);
  };
  const options = Object.entries(FIELDS).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));

  return (
    <div>
      <PageHeader title="Reports">
        {result.data && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{SOURCE_LABEL[result.data.source]}</span>
        )}
        <Button variant="secondary" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
          {exportCsv.isPending ? 'Exporting…' : 'Export CSV'}
        </Button>
      </PageHeader>

      <Card className="mb-3 space-y-3">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(def);
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <input aria-label="From date" type="date" required className={inputClass} value={def.from} onChange={(e) => set({ from: e.target.value })} />
            <input aria-label="To date" type="date" required className={inputClass} value={def.to} onChange={(e) => set({ to: e.target.value })} />
            <select aria-label="Count conversions by" className={inputClass} value={def.date_basis} onChange={(e) => set({ date_basis: e.target.value })}>
              <option value="click">By click date</option>
              <option value="conversion">By conversion date</option>
            </select>
            {[0, 1, 2].map((i) => (
              <select key={i} aria-label={`Group ${i + 1}`} className={inputClass} value={def.group_by[i] ?? ''} onChange={(e) => setGroup(i, e.target.value)}>
                <option value="">{i === 0 ? 'No grouping' : 'Then by…'}</option>
                {options}
              </select>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Filter field" className={`${inputClass} sm:!w-40`} value={filter.field} onChange={(e) => setFilter({ ...filter, field: e.target.value })}>
              {options}
            </select>
            <input
              aria-label="Filter values"
              className={`${inputClass} sm:!w-64`}
              placeholder="Values, comma separated (IDs for campaigns…)"
              value={filter.text}
              onChange={(e) => setFilter({ ...filter, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault(); // add the filter, do not run the report without it
                addFilter();
              }}
            />
            <Button variant="secondary" onClick={addFilter}>
              Add filter
            </Button>
            {def.filters.map((f) => (
              <button
                key={f.field}
                type="button"
                className="rounded-full bg-slate-200 px-3 py-1 text-xs"
                onClick={() => set({ filters: def.filters.filter((x) => x.field !== f.field) })}
              >
                {FIELDS[f.field]}: {f.values.join(', ')} ✕
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {Object.entries(METRICS).filter(([key]) => allowed(key)).map(([key, [label]]) => (
              <label key={key} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={def.metrics.includes(key)}
                  onChange={(e) =>
                    set({ metrics: Object.keys(METRICS).filter((m) => (m === key ? e.target.checked : def.metrics.includes(m))) })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <Button type="submit">Run report</Button>
        </form>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <input aria-label="Report name" className={`${inputClass} sm:!w-56`} placeholder="Name to save this setup" value={name} onChange={(e) => setName(e.target.value)} />
          <Button variant="secondary" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
          {saved.data?.items.map((r) => (
            <span key={r.id} className="rounded-full bg-slate-100 px-3 py-1 text-xs">
              <button type="button" className="underline" onClick={() => load(r)}>
                {r.name}
              </button>
              <button type="button" aria-label={`Delete ${r.name}`} className="ml-2" onClick={() => window.confirm(`Delete saved report "${r.name}"?`) && remove.mutate(r.id)}>
                ✕
              </button>
            </span>
          ))}
        </div>
      </Card>

      <p className="mb-3 text-xs text-slate-500">
        Money is in INR.{revenue && ' Revenue, EPC and profit count confirmed (sale) money; profit is that revenue minus cost.'} Cost follows each campaign's cost mode; today's Facebook cost is provisional. Bot clicks are shown separately.
      </p>
      <ErrorBox error={result.error ?? exportCsv.error ?? save.error ?? remove.error} />
      {result.data?.limited_from && <Notice tone="warn">Raw clicks are only kept from {result.data.limited_from}; earlier days are not included.</Notice>}
      {result.data?.truncated && <Notice tone="warn">Only the first rows are shown. Export CSV for the full report.</Notice>}
      {result.isPending && <div className="text-slate-500">Loading…</div>}
      {result.data && <Table key={JSON.stringify(applied)} result={result.data} metrics={(applied.metrics ?? DEFAULT_METRICS).filter(allowed)} />}
    </div>
  );
}
