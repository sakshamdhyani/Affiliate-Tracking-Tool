import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';
import { useUser } from '../components/user.js';

function RuleForm({ initial, sources, offers, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const [form, setForm] = useState({
    source_id: initial?.source_id ?? sources[0]?.id ?? '',
    offer_id: initial?.offer_id ?? '',
    country: initial?.country ?? '',
    model: initial?.model ?? 'CPL',
    amount: initial?.amount ?? '',
    currency: initial?.currency ?? 'INR',
    valid_from: '',
    active: initial?.active ?? true,
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        source_id: Number(form.source_id),
        offer_id: form.offer_id ? Number(form.offer_id) : null,
        country: form.country.trim() || null,
        amount: Number(form.amount),
        valid_from: form.valid_from || null,
      };
      return editing ? api(`/payout-rules/${initial.id}`, { method: 'PUT', body }) : api('/payout-rules', { method: 'POST', body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['payout-rules'] });
      onDone();
    },
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{editing ? `Edit rule #${initial.id}` : 'New payout rule'}</h2>
      {editing && <Notice tone="warn">A change applies to new conversions only. Existing conversions keep the amount they were created with.</Notice>}
      <ErrorBox error={save.error} />
      <form
        className="grid gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Affiliate (source)">
          <select className={inputClass} required value={form.source_id} onChange={set('source_id')}>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Offer (optional)">
          <select className={inputClass} value={form.offer_id} onChange={set('offer_id')}>
            <option value="">Any offer</option>
            {offers.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Country (optional)" hint="2 letters. Matched against the visitor's country (needs the GeoLite2 files).">
          <input className={inputClass} maxLength={2} placeholder="IN" value={form.country} onChange={set('country')} />
        </Field>
        <Field label="Model" hint="CPL pays per lead (also if it becomes a sale or is rejected; not if trash). CPA pays on sale only.">
          <select className={inputClass} value={form.model} onChange={set('model')}>
            <option value="CPL">CPL</option>
            <option value="CPA">CPA</option>
          </select>
        </Field>
        <Field label="Amount">
          <input className={inputClass} required type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} />
        </Field>
        <Field label="Currency">
          <input className={inputClass} required maxLength={10} value={form.currency} onChange={set('currency')} />
        </Field>
        <Field label="Valid from (optional)" hint="Empty = now (or unchanged when editing)">
          <input className={inputClass} type="date" value={form.valid_from} onChange={set('valid_from')} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active
        </label>
        <div className="flex items-end gap-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

export default function PayoutRules() {
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ['payout-rules'], queryFn: () => api('/payout-rules') });
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api('/sources') });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const [editing, setEditing] = useState(null);
  const remove = useMutation({
    mutationFn: (id) => api(`/payout-rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['payout-rules'] }),
  });
  const ready = sources.data && offers.data;
  const admin = useUser().role === 'admin';

  const columns = [
    { key: 'source_name', label: 'Affiliate' },
    { key: 'offer_name', label: 'Offer', render: (r) => r.offer_name ?? 'Any' },
    { key: 'country', label: 'Country', render: (r) => r.country ?? 'Any' },
    { key: 'model', label: 'Model' },
    { key: 'amount', label: 'Amount', render: (r) => `${r.amount} ${r.currency}` },
    { key: 'valid_from', label: 'Valid from', render: (r) => formatTime(r.valid_from) },
    { key: 'active', label: 'Status', render: (r) => <StatusBadge status={r.active ? 'active' : 'paused'} /> },
    {
      key: 'actions',
      label: '',
      render: (r) => (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(r)}>Edit</Button>
          <Button variant="danger" onClick={() => window.confirm('Delete this rule? Existing conversions keep their payout.') && remove.mutate(r.id)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Payout rules">
        {admin && <Button disabled={!ready || sources.data.items.length === 0} onClick={() => setEditing('new')}>New rule</Button>}
      </PageHeader>
      <p className="mb-3 text-sm text-slate-600">The most specific active rule wins (offer and country count as more specific). A conversion with no matching rule has no payout.</p>
      <ErrorBox error={rules.error ?? sources.error ?? offers.error ?? remove.error} />
      {sources.data?.items.length === 0 && <Notice tone="warn">Create a source (affiliate) first.</Notice>}
      {editing && ready && (
        <RuleForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} sources={sources.data.items} offers={offers.data.items} onDone={() => setEditing(null)} />
      )}
      <DataTable columns={admin ? columns : columns.filter((c) => c.key !== 'actions')} rows={rules.data?.items} rowKey={(r) => r.id} empty="No payout rules yet." />
    </div>
  );
}
