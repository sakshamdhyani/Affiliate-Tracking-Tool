import { TabbedModal, Tab } from '../components/Modal.jsx';
import { useState } from 'react';
import StatsTable from '../components/StatsTable.jsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { PLACEHOLDER_HELP, STATUSES } from '../fields.js';
import MappingEditor from '../components/MappingEditor.jsx';
import { useUser } from '../components/user.js';
import { Button, Card, CopyButton, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

// Facebook ads: what to put in the ad's "URL parameters" box, and where each value goes.
const FB_PARAMS = 'adset_id={{adset.id}}&ad_id={{ad.id}}&fb_campaign={{campaign.id}}&placement={{placement}}';
const FB_TEMPLATE = {
  name: 'Facebook',
  type: 'facebook',
  mapping: [
    { param: 'adset_id', field: 'adset_id' },
    { param: 'ad_id', field: 'creative_id' },
    { param: 'fb_campaign', field: 'ad_campaign_id' },
    { param: 'placement', field: 'sub_id_10' },
  ],
  postback_statuses: [],
};

function SourceForm({ initial, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const [form, setForm] = useState({
    name: initial?.name ?? '',
    type: initial?.type ?? 'affiliate',
    mapping: initial?.mapping ?? [{ param: 'click_id', field: 'external_id' }],
    postback_url: initial?.postback_url ?? '',
    postback_method: initial?.postback_method ?? 'GET',
    postback_statuses: initial?.postback_statuses ?? ['lead', 'sale', 'rejected', 'trash'],
    active: initial?.active ?? true,
  });
  const [testStatus, setTestStatus] = useState('lead');
  const body = () => ({ ...form, mapping: form.mapping.filter((m) => m.param.trim()), postback_url: form.postback_url.trim() || null });
  const save = useMutation({
    mutationFn: () => (editing ? api(`/sources/${initial.id}`, { method: 'PUT', body: body() }) : api('/sources', { method: 'POST', body: body() })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sources'] });
      onDone();
    },
  });
  const test = useMutation({
    mutationFn: () => api(`/sources/${initial.id}/test-postback`, { method: 'POST', body: { status: testStatus } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['postbacks-out'] }),
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const toggleStatus = (s) =>
    setForm({
      ...form,
      postback_statuses: form.postback_statuses.includes(s) ? form.postback_statuses.filter((x) => x !== s) : [...form.postback_statuses, s],
    });

  return (
    <TabbedModal title={editing ? `Edit source #${initial.id}` : 'New source'} names={['Main', 'Postback']} onClose={onDone}>
      <ErrorBox error={save.error} />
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
        <Field label="Type">
          <select className={inputClass} value={form.type} onChange={set('type')}>
            <option value="affiliate">Affiliate</option>
            <option value="network">Network</option>
            <option value="facebook">Facebook ads</option>
          </select>
        </Field>
        {form.type === 'facebook' && (
          <div className="text-sm sm:col-span-2">
            <div className="mb-1 font-medium">Paste into the ad&apos;s URL parameters box</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="break-all text-xs">{FB_PARAMS}</code>
              <CopyButton text={FB_PARAMS} />
            </div>
            <div className="mt-1 text-xs text-slate-500">fbclid is added by Facebook and stored by itself.</div>
          </div>
        )}
        <div className="sm:col-span-2">
          <Field label="Parameter mapping" hint="What the affiliate puts in the link → where we store it. Parameters named like a field (utm_campaign, sub_id_3 …) map by themselves; the rest is kept in extra parameters.">
            <MappingEditor value={form.mapping} onChange={(mapping) => setForm({ ...form, mapping })} />
          </Field>
        </div>
        </Tab>
        <Tab name="Postback">
        <div className="sm:col-span-2">
          <Field label="Postback URL to the affiliate" hint={`Placeholders: ${PLACEHOLDER_HELP}`}>
            <input className={inputClass} placeholder="https://tracker.example.com/postback?clickid={external_id}&status={status}&payout={payout}" value={form.postback_url} onChange={set('postback_url')} />
          </Field>
        </div>
        <Field label="Method">
          <select className={inputClass} value={form.postback_method} onChange={set('postback_method')}>
            <option>GET</option>
            <option>POST</option>
          </select>
        </Field>
        <Field label="Send these statuses">
          <div className="flex flex-wrap gap-3 py-2 text-sm">
            {STATUSES.map((s) => (
              <label key={s} className="flex items-center gap-1">
                <input type="checkbox" checked={form.postback_statuses.includes(s)} onChange={() => toggleStatus(s)} /> {s}
              </label>
            ))}
          </div>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
          Active (untick to stop sending postbacks to this source)
        </label>
        </Tab>
        <div className="flex items-end gap-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
      {editing && (
        <Tab name="Postback" grid={false}>
        <div className="mt-4 border-t border-slate-200 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">Send test postback (saved URL, click ID TEST123)</span>
            <select aria-label="Test status" className={`${inputClass} !w-auto`} value={testStatus} onChange={(e) => setTestStatus(e.target.value)}>
              {STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <Button variant="secondary" disabled={test.isPending || !initial.postback_url} onClick={() => test.mutate()}>
              {test.isPending ? 'Sending…' : 'Send test'}
            </Button>
          </div>
          <ErrorBox error={test.error} />
          {test.data && (
            <div className="mt-2 text-sm">
              <Notice tone={test.data.ok ? 'ok' : 'warn'}>
                {test.data.ok ? 'Receiver answered' : 'Failed:'} {test.data.httpStatus ?? ''} {test.data.error ?? ''}
                <div className="break-all text-xs">{test.data.method} {test.data.url}</div>
                {test.data.response && <div className="break-all text-xs">Response: {test.data.response}</div>}
              </Notice>
            </div>
          )}
        </div>
        </Tab>
      )}
    </TabbedModal>
  );
}

export default function Sources() {
  const q = useQuery({ queryKey: ['sources'], queryFn: () => api('/sources') });
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const admin = useUser().role === 'admin';
  const remove = useMutation({
    mutationFn: (id) => api(`/sources/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sources'] }),
  });

  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'name', label: 'Name' },
    { key: 'type', label: 'Type' },
    { key: 'active', label: 'Status', render: (s) => <StatusBadge status={s.active ? 'active' : 'paused'} /> },
    { key: 'mapping', label: 'Mapping', render: (s) => <span className="text-xs">{s.mapping.map((m) => `${m.param}→${m.field}`).join(', ') || '—'}</span> },
    { key: 'postback_url', label: 'Postback', render: (s) => (s.postback_url ? <code className="break-all text-xs">{s.postback_url}</code> : '—') },
    { key: 'postback_statuses', label: 'Sends', render: (s) => s.postback_statuses.join(', ') || '—' },
    {
      key: 'actions',
      label: '',
      render: (s) => (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(s)}>Edit</Button>
          <Button variant="danger" disabled={remove.isPending} onClick={() => window.confirm(`Delete source "${s.name}"?`) && remove.mutate(s.id)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Sources">
        {admin && <Button variant="secondary" onClick={() => setEditing('facebook')}>New Facebook source</Button>}
        {admin && <Button onClick={() => setEditing('new')}>New source</Button>}
      </PageHeader>
      <ErrorBox error={q.error ?? remove.error} />
      {editing && (
        <SourceForm
          key={typeof editing === 'string' ? editing : editing.id}
          initial={editing === 'new' ? null : editing === 'facebook' ? FB_TEMPLATE : editing}
          onDone={() => setEditing(null)}
        />
      )}
      <StatsTable name="sources" kind="source" groupBy="source_id" columns={(admin ? columns : columns.filter((c) => c.key !== 'actions' && c.key !== 'postback_url'))} rows={q.data?.items} rowKey={(s) => s.id} empty="Nothing here yet." />
    </div>
  );
}
