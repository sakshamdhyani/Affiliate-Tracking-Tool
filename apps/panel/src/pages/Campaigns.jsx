import { TabbedModal, Tab, FormFooter, tabNamesForCampaign } from '../components/Modal.jsx';
import { useState } from 'react';
import StatsTable from '../components/StatsTable.jsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { PLACEHOLDER_HELP, STATUSES } from '../fields.js';
import FlowEditor from '../components/FlowEditor.jsx';
import MappingEditor from '../components/MappingEditor.jsx';
import Capi from '../components/Capi.jsx';
import { useUser } from '../components/user.js';
import { Button, Card, CopyButton, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

function CampaignPostbacks({ campaignId }) {
  const revenue = useUser().can_see_revenue;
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
        <input aria-label="Postback URL" className={inputClass} placeholder={`https://api.telegram.org/bot<token>/sendMessage?chat_id=…&text={campaign_name} {status}${revenue ? ' {revenue}' : ''}`} value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} />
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
  const user = useUser();
  const admin = user.role === 'admin';
  const owners = useQuery({ queryKey: ['users'], queryFn: () => api('/users'), enabled: admin });
  const tracking = domains.filter((d) => !d.is_admin);
  const fb = useQuery({ queryKey: ['fb', 'accounts'], queryFn: () => api('/fb/accounts') });
  const [form, setForm] = useState({
    name: initial?.name ?? '',
    domain_id: initial?.domain_id ?? tracking[0]?.id ?? '',
    alias: initial?.alias ?? '',
    offer_id: '',
    source_id: initial?.source_id ?? '',
    owner_user_id: initial?.owner_user_id ?? user.id,
    mapping: initial?.mapping ?? [],
    status: initial?.status ?? 'active',
    rotation: initial?.rotation ?? 'position',
    sticky: initial?.sticky ?? false,
    uniqueness_method: initial?.uniqueness_method ?? 'ip_ua',
    uniqueness_hours: initial?.uniqueness_hours ?? 24,
    timezone: initial?.timezone ?? 'Asia/Kolkata',
    // Empty for a new campaign: the choice has to be made.
    cost_mode: initial?.cost_mode ?? '',
    manual_cpc: initial?.manual_cpc ?? '',
    manual_cpc_currency: initial?.manual_cpc_currency ?? 'INR',
    fb_account_id: initial?.fb_account_id ?? '',
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        domain_id: Number(form.domain_id),
        offer_id: form.offer_id ? Number(form.offer_id) : null,
        uniqueness_hours: Number(form.uniqueness_hours),
        source_id: form.source_id ? Number(form.source_id) : null,
        owner_user_id: admin ? Number(form.owner_user_id) : undefined,
        mapping: form.mapping.filter((m) => m.param.trim()),
        manual_cpc: form.manual_cpc === '' ? null : Number(form.manual_cpc),
        manual_cpc_currency: form.manual_cpc_currency.trim().toUpperCase() || null,
        fb_account_id: form.fb_account_id ? Number(form.fb_account_id) : null,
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
    <TabbedModal title={editing ? `Edit campaign #${initial.id}` : 'New campaign'} names={tabNamesForCampaign(editing)} onClose={onDone}>
      <ErrorBox error={save.error} />
      {tracking.length === 0 && (
        <Notice tone="warn">
          No tracking domain yet. On the server run <code>npm run domain:add -- track.yourdomain.com</code>.
        </Notice>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Tab name="Main">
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
        {!editing && (
          <Field label="First offer (optional)" hint="Creates a default flow that sends all traffic to this offer. Change flows below after saving.">
            <select className={inputClass} value={form.offer_id} onChange={set('offer_id')}>
              <option value="">None (add flows later)</option>
              {offers.map((o) => (
                <option key={o.id} value={o.id}>{o.name} ({o.type})</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Source (affiliate)" hint="Its parameter mapping and postback URL apply to this campaign.">
          <select className={inputClass} value={form.source_id} onChange={set('source_id')}>
            <option value="">No source</option>
            {sources.map((src) => (
              <option key={src.id} value={src.id}>{src.name}</option>
            ))}
          </select>
        </Field>
        {admin && (
          <Field label="Owner" hint="A media buyer sees only the campaigns they own.">
            <select className={inputClass} value={form.owner_user_id} onChange={set('owner_user_id')}>
              {(owners.data?.items ?? [{ id: user.id, email: user.email, role: 'admin' }])
                .filter((u) => u.role !== 'affiliate')
                .map((u) => (
                  <option key={u.id} value={u.id}>{u.email} ({u.role})</option>
                ))}
            </select>
          </Field>
        )}
        <Field label="Status">
          <select className={inputClass} value={form.status} onChange={set('status')}>
            <option value="active">Active</option>
            <option value="paused">Paused (link answers 404)</option>
          </select>
        </Field>
        </Tab>
        <Tab name="Settings">
        <Field label="Flow rotation">
          <select className={inputClass} value={form.rotation} onChange={set('rotation')}>
            <option value="position">By position (first matching flow)</option>
            <option value="weight">By weight (random among matching)</option>
          </select>
        </Field>
        <Field label="Uniqueness is based on">
          <select className={inputClass} value={form.uniqueness_method} onChange={set('uniqueness_method')}>
            <option value="ip_ua">IP + user agent</option>
            <option value="cookie">Visitor cookie</option>
          </select>
        </Field>
        <Field label="Unique for (hours)">
          <input type="number" min="1" className={inputClass} value={form.uniqueness_hours} onChange={set('uniqueness_hours')} />
        </Field>
        <Field label="Time zone" hint="Used by schedule and daily click limits.">
          <input className={inputClass} value={form.timezone} onChange={set('timezone')} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={form.sticky} onChange={(e) => setForm({ ...form, sticky: e.target.checked })} /> Sticky: a returning visitor gets the same flow and offer
        </label>
        <Field label="Cost of this traffic" hint="Changing it affects new data only.">
          <select className={inputClass} required value={form.cost_mode} onChange={set('cost_mode')}>
            <option value="" disabled>Choose…</option>
            <option value="payout">Affiliate payout (cost = payable payout)</option>
            <option value="facebook">Facebook ad spend (imported)</option>
            <option value="manual">Fixed cost per click, or cost= in the link</option>
          </select>
        </Field>
        {form.cost_mode === 'facebook' && (
          <Field label="Facebook ad account" hint="The link also needs a parameter mapped to adset_id.">
            <select className={inputClass} required value={form.fb_account_id} onChange={set('fb_account_id')}>
              <option value="">Choose…</option>
              {fb.data?.items.map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
              ))}
            </select>
          </Field>
        )}
        {form.cost_mode === 'manual' && (
          <Field label="Cost per click" hint="cost= (and currency=) in the link wins over this.">
            <div className="flex gap-2">
              <input aria-label="Cost per click" type="number" min="0" step="0.0001" className={inputClass} value={form.manual_cpc} onChange={set('manual_cpc')} />
              <input aria-label="Currency" className={`${inputClass} !w-24`} maxLength={3} value={form.manual_cpc_currency} onChange={set('manual_cpc_currency')} />
            </div>
          </Field>
        )}
        <div className="sm:col-span-2">
          <Field label="Mapping override (optional)" hint="Wins over the source's mapping for the same parameter.">
            <MappingEditor value={form.mapping} onChange={(mapping) => setForm({ ...form, mapping })} />
          </Field>
        </div>
        </Tab>
        <FormFooter on={['Main', 'Settings']}>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </FormFooter>
      </form>
      {editing && <Tab name="Flows" grid={false}><FlowEditor campaign={initial} /></Tab>}
      {editing && <Tab name="Postbacks" grid={false}><CampaignPostbacks campaignId={initial.id} /></Tab>}
      {editing && <Tab name="Facebook events" grid={false}><Capi campaignId={initial.id} /></Tab>}
    </TabbedModal>
  );
}

export default function Campaigns() {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const campaigns = useQuery({
    queryKey: ['campaigns', showArchived],
    queryFn: () => api(`/campaigns${showArchived ? '?archived=1' : ''}`),
  });
  const act = useMutation({
    mutationFn: ({ id, action }) => api(`/campaigns/${id}${action === 'delete' ? '' : `/${action}`}`, { method: action === 'delete' ? 'DELETE' : 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const domains = useQuery({ queryKey: ['domains'], queryFn: () => api('/domains') });
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api('/sources') });
  const [editing, setEditing] = useState(null);

  const ready = offers.data && domains.data && sources.data;
  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'name', label: 'Name' },
    { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
    { key: 'flow_count', label: 'Flows', render: (c) => c.flow_count ?? 0 },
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
        <div className="flex flex-wrap gap-2">
          {c.status === 'archived' ? (
            <Button variant="secondary" onClick={() => act.mutate({ id: c.id, action: 'restore' })}>
              Restore
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setEditing(c)}>
                Edit
              </Button>
              <Button variant="secondary" onClick={() => act.mutate({ id: c.id, action: 'clone' })}>
                Clone
              </Button>
              <Button variant="secondary" onClick={() => window.confirm(`Archive "${c.name}"? Its link stops working; data is kept.`) && act.mutate({ id: c.id, action: 'archive' })}>
                Archive
              </Button>
            </>
          )}
          <Button variant="danger" onClick={() => window.confirm(`Delete "${c.name}"? Only possible while it has no clicks.`) && act.mutate({ id: c.id, action: 'delete' })}>
            Delete
          </Button>
        </div>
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
      <ErrorBox error={act.error ?? campaigns.error ?? offers.error ?? domains.error ?? sources.error} />
      <label className="mb-2 flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
      </label>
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
      <StatsTable name="campaigns" kind="campaign" groupBy="campaign_id" columns={columns} rows={campaigns.data?.items} rowKey={(c) => c.id} empty="Nothing here yet." />
    </div>
  );
}
