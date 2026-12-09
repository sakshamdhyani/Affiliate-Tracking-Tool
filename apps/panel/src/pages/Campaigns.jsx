import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, CopyButton, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

function CampaignForm({ initial, domains, offers, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const tracking = domains.filter((d) => !d.is_admin);
  const [form, setForm] = useState({
    name: initial?.name ?? '',
    domain_id: initial?.domain_id ?? tracking[0]?.id ?? '',
    alias: initial?.alias ?? '',
    offer_id: initial?.offer_id ?? offers[0]?.id ?? '',
    status: initial?.status ?? 'active',
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, domain_id: Number(form.domain_id), offer_id: Number(form.offer_id) };
      return editing ? api(`/campaigns/${initial.id}`, { method: 'PUT', body }) : api('/campaigns', { method: 'POST', body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      onDone();
    },
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{editing ? `Edit campaign #${initial.id}` : 'New campaign'}</h2>
      <ErrorBox error={save.error} />
      {tracking.length === 0 && (
        <Notice tone="warn">
          No tracking domain yet. On the server run <code>npm run domain:add -- track.yourdomain.com</code>.
        </Notice>
      )}
      {offers.length === 0 && <Notice tone="warn">Create an offer first.</Notice>}
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Name">
          <input className={inputClass} required value={form.name} onChange={set('name')} />
        </Field>
        <Field label="Alias" hint="The path of the link: https://domain/alias">
          <input className={inputClass} required value={form.alias} onChange={set('alias')} />
        </Field>
        <Field label="Domain">
          <select className={inputClass} required value={form.domain_id} onChange={set('domain_id')}>
            {tracking.map((d) => (
              <option key={d.id} value={d.id}>
                {d.host}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Offer (all traffic goes here)">
          <select className={inputClass} required value={form.offer_id} onChange={set('offer_id')}>
            {offers.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} ({o.type})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Status">
          <select className={inputClass} value={form.status} onChange={set('status')}>
            <option value="active">Active</option>
            <option value="paused">Paused (link answers 404)</option>
          </select>
        </Field>
        <div className="flex items-end gap-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function Campaigns() {
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const domains = useQuery({ queryKey: ['domains'], queryFn: () => api('/domains') });
  const [editing, setEditing] = useState(null);

  const ready = offers.data && domains.data;
  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'name', label: 'Name' },
    { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
    { key: 'offer_name', label: 'Offer' },
    {
      key: 'tracking_url',
      label: 'Tracking link',
      render: (c) => (
        <div className="flex flex-wrap items-center justify-end gap-2 sm:justify-start">
          <code className="break-all text-xs">{c.tracking_url}</code>
          <CopyButton text={c.tracking_url} />
        </div>
      ),
    },
    { key: 'created_at', label: 'Created', render: (c) => formatTime(c.created_at) },
    {
      key: 'actions',
      label: '',
      render: (c) => (
        <Button variant="secondary" onClick={() => setEditing(c)}>
          Edit
        </Button>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Campaigns">
        <Button disabled={!ready} onClick={() => setEditing('new')}>
          New campaign
        </Button>
      </PageHeader>
      <ErrorBox error={campaigns.error ?? offers.error ?? domains.error} />
      {editing && ready && (
        <CampaignForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          domains={domains.data.items}
          offers={offers.data.items}
          onDone={() => setEditing(null)}
        />
      )}
      <DataTable columns={columns} rows={campaigns.data?.items} rowKey={(c) => c.id} empty="No campaigns yet." />
    </div>
  );
}
