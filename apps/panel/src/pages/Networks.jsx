// Affiliate networks: where offers come from. Numbers of a network are the sum of its offers (release plan v1.7).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { num, rupees, today } from '../format.js';
import { PERIODS, mergeStats, periodRange, rollUp } from '../lib/stats.js';
import { TabbedModal, Tab } from '../components/Modal.jsx';
import { Button, ErrorBox, Field, PageHeader, inputClass } from '../components/ui.jsx';
import { useUser } from '../components/user.js';

const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(2)}%`);

function NetworkForm({ initial, onDone }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: initial?.name ?? '', offer_parameters: initial?.offer_parameters ?? '', notes: initial?.notes ?? '' });
  const save = useMutation({
    mutationFn: () => (initial ? api(`/networks/${initial.id}`, { method: 'PUT', body: f }) : api('/networks', { method: 'POST', body: f })),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['networks'] }); onDone(); },
  });
  return (
    <TabbedModal title={initial ? `Edit network #${initial.id}` : 'New network'} names={['Main']} onClose={onDone}>
      <ErrorBox error={save.error} />
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Tab name="Main">
          <Field label="Name"><input className={inputClass} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <div className="sm:col-span-2">
            <Field label="Offer parameters" hint="Added to the end of the URL of every redirect offer of this network, with placeholders filled, e.g. subid={subid}&sub1={campaign_id}. No spaces.">
              <input className={inputClass} placeholder="subid={subid}" value={f.offer_parameters} onChange={(e) => setF({ ...f, offer_parameters: e.target.value })} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Notes"><textarea className={inputClass} rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          </div>
        </Tab>
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </TabbedModal>
  );
}

export default function Networks() {
  const qc = useQueryClient();
  const admin = useUser().role === 'admin';
  const [period, setPeriod] = useState('today');
  const [editing, setEditing] = useState(null);
  const range = periodRange(period, today());
  const nets = useQuery({ queryKey: ['networks'], queryFn: () => api('/networks') });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const stats = useQuery({ queryKey: ['stats', 'offer_id', range.from, range.to], queryFn: () => api('/reports/query', { method: 'POST', body: { ...range, group_by: ['offer_id'] } }) });
  const remove = useMutation({
    mutationFn: (id) => api(`/networks/${id}`, { method: 'DELETE' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['networks'] }); qc.invalidateQueries({ queryKey: ['offers'] }); },
  });

  const merged = offers.data && stats.data ? mergeStats(offers.data.items, stats.data.items, stats.data.totals) : null;
  const sums = merged ? rollUp(merged, (o) => o.network_id) : new Map();
  const money = stats.data && 'revenue_confirmed_inr' in stats.data.totals;
  const cost = stats.data && 'cost_inr' in stats.data.totals;
  const cell = (id, key, f) => <td className="whitespace-nowrap px-3 py-2 tabular-nums">{f(sums.get(id)?.[key] ?? (key === 'cr' || key === 'roi' ? null : 0))}</td>;

  return (
    <div>
      <PageHeader title="Affiliate networks">
        <select aria-label="Period" className={`${inputClass} !w-40`} value={period} onChange={(e) => setPeriod(e.target.value === 'custom' ? 'today' : e.target.value)}>
          {PERIODS.filter(([k]) => k !== 'custom').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {admin && <Button onClick={() => setEditing('new')}>New network</Button>}
      </PageHeader>
      <ErrorBox error={nets.error ?? offers.error ?? stats.error ?? remove.error} />
      {editing && <NetworkForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      {nets.data && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-100 text-xs uppercase tracking-wide text-slate-600">
              <tr>
                {['ID', 'Name', 'Offer parameters', 'Offers', 'Clicks', 'UC', 'Conv.', 'CR'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                {money && <th className="px-3 py-2 font-medium">Revenue</th>}
                {cost && <th className="px-3 py-2 font-medium">Cost</th>}
                {money && <th className="px-3 py-2 font-medium">Profit/Loss</th>}
                {money && <th className="px-3 py-2 font-medium">ROI</th>}
                {admin && <th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {nets.data.items.map((n) => (
                <tr key={n.id}>
                  <td className="px-3 py-2">{n.id}</td>
                  <td className="px-3 py-2">{n.name}</td>
                  <td className="px-3 py-2"><code className="break-all text-xs">{n.offer_parameters || '—'}</code></td>
                  <td className="px-3 py-2">{n.offer_count}</td>
                  {cell(n.id, 'clicks', num)}{cell(n.id, 'unique_clicks', num)}{cell(n.id, 'conversions', num)}{cell(n.id, 'cr', pct)}
                  {money && cell(n.id, 'revenue_confirmed_inr', rupees)}
                  {cost && cell(n.id, 'cost_inr', rupees)}
                  {money && cell(n.id, 'profit_inr', rupees)}
                  {money && cell(n.id, 'roi', pct)}
                  {admin && (
                    <td className="px-3 py-2">
                      <div className="flex gap-2">
                        <Button variant="secondary" onClick={() => setEditing(n)}>Edit</Button>
                        <Button variant="danger" disabled={remove.isPending} onClick={() => window.confirm(`Delete network "${n.name}"? Its offers stay, without a network.`) && remove.mutate(n.id)}>Delete</Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {!nets.data.items.length && <tr><td className="px-3 py-6 text-center text-slate-500" colSpan={12}>No networks yet.{admin ? ' Create one, then pick it on your offers.' : ''}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {sums.has(null) && <p className="mt-2 text-xs text-slate-500">Offers without a network: {num(sums.get(null).clicks)} clicks in this period.</p>}
    </div>
  );
}
