import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { PLACEHOLDER_HELP, STATUSES } from '../fields.js';
import MappingEditor from '../components/MappingEditor.jsx';
import { Button, Card, CopyButton, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

function CampaignPostbacks({ campaignId }) {
  const qc = useQueryClient();
  const key = ['campaign-postbacks', campaignId];
  const list = useQuery({ queryKey: key, queryFn: () => api(`/campaigns/${campaignId}/postbacks`) });
  const [draft, setDraft] = useState({ url: '', method: 'GET', statuses: ['sale'], active: true });
  const add = useMutation({
    mutationFn: () => api(`/campaigns/${campaignId}/postbacks`, { method: 'POST', body: draft }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      setDraft({ ...draft, url: '' });
    },
  });
  const remove = useMutation({
    mutationFn: (id) => api(`/campaigns/${campaignId}/postbacks/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const toggle = (s) =>
    setDraft({ ...draft, statuses: draft.statuses.includes(s) ? draft.statuses.filter((x) => x !== s) : [...draft.statuses, s] });

  return (
    <div className="mt-4 border-t border-slate-200 pt-3">
      <h3 className="mb-1 font-medium">Extra postbacks (Telegram, CRM webhook …)</h3>
      <p className="mb-2 text-xs text-slate-500">Sent when a conversion of this campaign reaches one of the ticked statuses. Placeholders: {PLACEHOLDER_HELP}</p>
      <ErrorBox error={list.error ?? add.error ?? remove.error} />
      <ul className="mb-3 space-y-1 text-sm">
        {list.data?.items.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1">
            <span className="break-all"><b>{p.method}</b> {p.url} <span className="text-slate-500">[{p.statuses.join(', ')}]</span></span>
            <Button variant="danger" onClick={() => remove.mutate(p.id)}>Delete</Button>
          </li>
        ))}
        {list.data?.items.length === 0 && <li className="text-slate-500">None yet.</li>}
      </ul>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
        <input aria-label="Postback URL" className={inputClass} placeholder="https://api.telegram.org/bot<token>/sendMessage?chat_id=…&text={campaign_name} {status} {revenue}" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} />
        <select aria-label="Method" className={inputClass} value={draft.method} onChange={(e) => setDraft({ ...draft, method: e.target.value })}>
          <option>GET</option>
          <option>POST</option>
        </select>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
        {STATUSES.map((st) => (
          <label key={st} className="flex items-center gap-1">
            <input type="checkbox" checked={draft.statuses.includes(st)} onChange={() => toggle(st)} /> {st}
          </label>
        ))}
        <Button variant="secondary" disabled={!draft.url || add.isPending} onClick={() => add.mutate()}>Add postback</Button>
      </div>
    </div>
  );
}

function CampaignForm({ initial, domains, offers, sources, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const tracking = domains.filter((d) => !d.is_admin);
  const [form, setForm] = useState({
    name: initial?.name ?? '',
    domain_id: initial?.domain_id ?? tracking[0]?.id ?? '',
    alias: initial?.alias ?? '',
    offer_id: initial?.offer_id ?? offers[0]?.id ?? '',
    source_id: initial?.source_id ?? '',
    mapping: initial?.mapping ?? [],
    status: initial?.status ?? 'active',
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        domain_id: Number(form.domain_id),
        offer_id: Number(form.offer_id),
        source_id: form.source_id ? Number(form.source_id) : null,
        mapping: form.mapping.filter((m) => m.param.trim()),
      };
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
        <Field label="Source (affiliate)" hint="Its parameter mapping and postback URL apply to this campaign.">
          <select className={inputClass} value={form.source_id} onChange={set('source_id')}>
            <option value="">No source</option>
            {sources.map((src) => (
              <option key={src.id} value={src.id}>{src.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Status">
          <select className={inputClass} value={form.status} onChange={set('status')}>
            <option value="active">Active</option>
            <option value="paused">Paused (link answers 404)</option>
          </select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Mapping override (optional)" hint="Wins over the source's mapping for the same parameter.">
            <MappingEditor value={form.mapping} onChange={(mapping) => setForm({ ...form, mapping })} />
          </Field>
        </div>
        <div className="flex items-end gap-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
      {editing && <CampaignPostbacks campaignId={initial.id} />}
    </Card>
  );
}

export default function Campaigns() {
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const domains = useQuery({ queryKey: ['domains'], queryFn: () => api('/domains') });
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api('/sources') });
  const [editing, setEditing] = useState(null);

  const ready = offers.data && domains.data && sources.data;
  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'name', label: 'Name' },
    { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
    { key: 'offer_name', label: 'Offer' },
    { key: 'source_name', label: 'Source', render: (c) => c.source_name ?? '—' },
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
      <ErrorBox error={campaigns.error ?? offers.error ?? domains.error ?? sources.error} />
      {editing && ready && (
        <CampaignForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          domains={domains.data.items}
          offers={offers.data.items}
          sources={sources.data.items}
          onDone={() => setEditing(null)}
        />
      )}
      <DataTable columns={columns} rows={campaigns.data?.items} rowKey={(c) => c.id} empty="No campaigns yet." />
    </div>
  );
}
