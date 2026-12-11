import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

function statusOf(d) {
  if (d.is_admin) return 'admin';
  if (d.ssl_status === 'active') return 'SSL active';
  if (d.dns_status === 'error' || d.ssl_status === 'error') return 'Error';
  return 'Waiting for DNS';
}

function DomainForm({ initial, campaigns, onDone }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    host: initial?.host ?? '',
    index_campaign_id: initial?.index_campaign_id ?? '',
    catch_404: initial?.catch_404 ?? false,
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, index_campaign_id: form.index_campaign_id ? Number(form.index_campaign_id) : null };
      return initial ? api(`/domains/${initial.id}`, { method: 'PUT', body }) : api('/domains', { method: 'POST', body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['domains'] });
      onDone();
    },
  });
  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{initial ? `Edit ${initial.host}` : 'New domain'}</h2>
      <ErrorBox error={save.error} />
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Host">
          <input className={inputClass} required placeholder="track.example.com" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
        </Field>
        <Field label="Index campaign" hint="Opens when someone visits the domain itself.">
          <select
            className={inputClass}
            value={form.index_campaign_id}
            onChange={(e) => setForm({ ...form, index_campaign_id: e.target.value, catch_404: e.target.value ? form.catch_404 : false })}
          >
            <option value="">None (404)</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={form.catch_404} disabled={!form.index_campaign_id} onChange={(e) => setForm({ ...form, catch_404: e.target.checked })} />
          Send unknown paths to the index campaign too (catch 404)
        </label>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function Domains() {
  const qc = useQueryClient();
  const domains = useQuery({ queryKey: ['domains'], queryFn: () => api('/domains') });
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const [editing, setEditing] = useState(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['domains'] });
  const check = useMutation({ mutationFn: (id) => api(`/domains/${id}/check`, { method: 'POST' }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id) => api(`/domains/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const campaignList = campaigns.data?.items ?? [];

  const columns = [
    { key: 'host', label: 'Domain' },
    { key: 'status', label: 'Status', render: (d) => <StatusBadge status={statusOf(d)} /> },
    { key: 'index', label: 'Index campaign', render: (d) => campaignList.find((c) => c.id === d.index_campaign_id)?.name ?? '—' },
    { key: 'catch_404', label: 'Catch 404', render: (d) => (d.catch_404 ? 'Yes' : 'No') },
    { key: 'last_checked_at', label: 'Checked', render: (d) => formatTime(d.last_checked_at) },
    {
      key: 'actions',
      label: '',
      render: (d) =>
        !d.is_admin && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate(d.id)}>
              Check now
            </Button>
            <Button variant="secondary" onClick={() => setEditing(d)}>
              Edit
            </Button>
            <Button variant="danger" onClick={() => window.confirm(`Delete domain "${d.host}"?`) && remove.mutate(d.id)}>
              Delete
            </Button>
          </div>
        ),
    },
  ];

  return (
    <div>
      <PageHeader title="Domains">
        <Button onClick={() => setEditing('new')}>New domain</Button>
      </PageHeader>
      <Notice>
        At your DNS provider, add an <strong>A record</strong> for the domain pointing to{' '}
        <strong>{domains.data?.server_ip ?? 'this server’s IP address'}</strong>. The certificate is created on the first visit
        after that; the status is checked every 10 minutes.
      </Notice>
      <ErrorBox error={check.error ?? remove.error ?? domains.error} />
      {editing && (
        <DomainForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} campaigns={campaignList} onDone={() => setEditing(null)} />
      )}
      <DataTable columns={columns} rows={domains.data?.items} rowKey={(d) => d.id} empty="No domains yet." />
    </div>
  );
}
