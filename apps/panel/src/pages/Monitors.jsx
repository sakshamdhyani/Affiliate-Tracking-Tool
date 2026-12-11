import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Field, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

const CHECKS = { status_200: 'Status is 200', contains: 'Page contains text', not_contains: 'Page does not contain text' };
const ACTIONS = { alert: 'Alert only', flow_off: 'Turn the flow off', switch_offer: 'Switch to the alternative offer' };

function MonitorForm({ initial, onDone }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    kind: initial?.offer_id ? 'offer' : 'flow',
    campaign_id: initial?.campaign_id ?? '',
    flow_id: initial?.flow_id ?? '',
    offer_id: initial?.offer_id ?? '',
    url: initial?.url ?? '',
    check_type: initial?.check_type ?? 'status_200',
    check_value: initial?.check_value ?? '',
    interval_min: initial?.interval_min ?? 5,
    action: initial?.action ?? 'alert',
    webhook_url: initial?.webhook_url ?? '',
    active: initial?.active ?? true,
  });
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const flows = useQuery({
    queryKey: ['flows', Number(form.campaign_id)],
    queryFn: () => api(`/campaigns/${form.campaign_id}/flows`),
    enabled: Boolean(form.campaign_id),
  });
  const flowMonitor = form.kind === 'flow';
  const save = useMutation({
    mutationFn: () => {
      const body = {
        flow_id: flowMonitor ? Number(form.flow_id) : null,
        offer_id: flowMonitor ? null : Number(form.offer_id),
        url: form.url,
        check_type: form.check_type,
        check_value: form.check_type === 'status_200' ? null : form.check_value,
        interval_min: Number(form.interval_min),
        action: form.action,
        webhook_url: form.webhook_url || null,
        active: form.active,
      };
      return initial ? api(`/monitors/${initial.id}`, { method: 'PUT', body }) : api('/monitors', { method: 'POST', body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['monitors'] });
      onDone();
    },
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{initial ? `Edit monitor #${initial.id}` : 'New page monitor'}</h2>
      <ErrorBox error={save.error ?? campaigns.error ?? offers.error ?? flows.error} />
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Watches a">
          <select className={inputClass} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, action: 'alert' })}>
            <option value="flow">Flow</option>
            <option value="offer">Offer</option>
          </select>
        </Field>
        {flowMonitor ? (
          <>
            <Field label="Campaign">
              <select className={inputClass} required value={form.campaign_id} onChange={(e) => setForm({ ...form, campaign_id: e.target.value, flow_id: '' })}>
                <option value="">Choose…</option>
                {campaigns.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Flow">
              <select className={inputClass} required value={form.flow_id} onChange={set('flow_id')}>
                <option value="">Choose…</option>
                {flows.data?.items.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </Field>
          </>
        ) : (
          <Field label="Offer">
            <select className={inputClass} required value={form.offer_id} onChange={set('offer_id')}>
              <option value="">Choose…</option>
              {offers.data?.items.filter((o) => o.editable).map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          </Field>
        )}
        <div className="sm:col-span-2">
          <Field label="Page address to check">
            <input className={inputClass} type="url" required placeholder="https://offer.example.com/" value={form.url} onChange={set('url')} />
          </Field>
        </div>
        <Field label="Check">
          <select className={inputClass} value={form.check_type} onChange={set('check_type')}>
            {Object.entries(CHECKS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </Field>
        {form.check_type !== 'status_200' && (
          <Field label="Text">
            <input className={inputClass} required value={form.check_value} onChange={set('check_value')} />
          </Field>
        )}
        <Field label="Every">
          <select className={inputClass} value={form.interval_min} onChange={set('interval_min')}>
            <option value={5}>5 minutes</option>
            <option value={15}>15 minutes</option>
            <option value={60}>60 minutes</option>
          </select>
        </Field>
        <Field label="After two failures" hint={form.action === 'alert' ? undefined : 'It is not turned back on automatically.'}>
          <select className={inputClass} value={form.action} onChange={set('action')}>
            <option value="alert">{ACTIONS.alert}</option>
            {flowMonitor ? <option value="flow_off">{ACTIONS.flow_off}</option> : <option value="switch_offer">{ACTIONS.switch_offer}</option>}
          </select>
        </Field>
        <Field label="Webhook (optional)" hint="Also called when the page goes down or recovers.">
          <input className={inputClass} type="url" value={form.webhook_url} onChange={set('webhook_url')} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active
        </label>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function Results({ monitor }) {
  const q = useQuery({ queryKey: ['monitor-results', monitor.id], queryFn: () => api(`/monitors/${monitor.id}/results`), refetchInterval: 30_000 });
  return (
    <div className="mt-4">
      <h2 className="mb-2 font-medium">Last checks of monitor #{monitor.id}</h2>
      <ErrorBox error={q.error} />
      <DataTable
        columns={[
          { key: 'at', label: 'Time', render: (r) => formatTime(r.at) },
          { key: 'ok', label: 'Result', render: (r) => <StatusBadge status={r.ok ? 'up' : 'down'} /> },
          { key: 'http_status', label: 'HTTP', render: (r) => r.http_status ?? '—' },
          { key: 'ms', label: 'Response time', render: (r) => `${r.ms} ms` },
          { key: 'error', label: 'Problem', render: (r) => r.error ?? '' },
        ]}
        rows={q.data?.items}
        empty="Not checked yet."
      />
    </div>
  );
}

export default function Monitors() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['monitors'], queryFn: () => api('/monitors'), refetchInterval: 30_000 });
  const [editing, setEditing] = useState(null);
  const [shown, setShown] = useState(null);
  const remove = useMutation({ mutationFn: (id) => api(`/monitors/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['monitors'] }) });

  const columns = [
    { key: 'target', label: 'Watches', render: (m) => (m.flow_id ? `Flow "${m.flow_name}" (${m.campaign_name})` : `Offer "${m.offer_name}"`) },
    { key: 'url', label: 'Page', render: (m) => <span className="break-all text-xs">{m.url}</span> },
    { key: 'last_status', label: 'Status', render: (m) => (!m.active ? <StatusBadge status="paused" /> : m.last_status ? <StatusBadge status={m.last_status} /> : 'not checked') },
    { key: 'last_checked_at', label: 'Last check', render: (m) => (m.last_checked_at ? `${formatTime(m.last_checked_at)} · ${m.last_ms} ms` : '—') },
    {
      key: 'action', label: 'On failure',
      render: (m) => (
        <>
          {ACTIONS[m.action]}
          {m.flow_id && !m.flow_active && <div className="text-xs text-red-700">The flow is off. Turn it on in the campaign.</div>}
          {m.offer_down && <div className="text-xs text-red-700">The offer is switched off. Turn it on under Offers.</div>}
        </>
      ),
    },
    {
      key: 'actions', label: '',
      render: (m) => (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setShown(m)}>Checks</Button>
          <Button variant="secondary" onClick={() => setEditing(m)}>Edit</Button>
          <Button variant="danger" onClick={() => window.confirm('Delete this monitor?') && remove.mutate(m.id)}>Delete</Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Page monitors">
        <Button onClick={() => setEditing('new')}>New monitor</Button>
      </PageHeader>
      <ErrorBox error={q.error ?? remove.error} />
      {editing && <MonitorForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      <DataTable columns={columns} rows={q.data?.items} rowKey={(m) => m.id} empty="No pages are monitored yet." />
      {shown && <Results key={shown.id} monitor={shown} />}
    </div>
  );
}
