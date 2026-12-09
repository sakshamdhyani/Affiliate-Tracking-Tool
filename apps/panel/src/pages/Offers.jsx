import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Field, Notice, PageHeader, inputClass } from '../components/ui.jsx';

const EMPTY = { name: '', type: 'redirect', url: '' };

function OfferForm({ initial, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const [form, setForm] = useState(initial ? { name: initial.name, type: initial.type, url: initial.url ?? '' } : EMPTY);
  const [file, setFile] = useState(null);
  const [notes, setNotes] = useState([]);

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: form.name, type: form.type, url: form.type === 'redirect' ? form.url : undefined };
      const offer = editing
        ? await api(`/offers/${initial.id}`, { method: 'PUT', body })
        : await api('/offers', { method: 'POST', body });
      let warnings = [];
      if (form.type === 'local' && file) {
        const fd = new FormData();
        fd.append('file', file);
        const up = await api(`/offers/${offer.id}/upload`, { method: 'POST', form: fd });
        warnings = up.warnings ?? [];
      }
      return { offer, warnings };
    },
    onSuccess: ({ warnings }) => {
      qc.invalidateQueries({ queryKey: ['offers'] });
      if (warnings.length) setNotes(warnings);
      else onDone();
    },
  });

  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{editing ? `Edit offer #${initial.id}` : 'New offer'}</h2>
      <ErrorBox error={save.error} />
      {notes.map((n) => (
        <Notice key={n} tone="warn">
          {n}
        </Notice>
      ))}
      {notes.length > 0 && (
        <Button variant="secondary" onClick={onDone}>
          Close
        </Button>
      )}
      {notes.length === 0 && (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Name">
            <input className={inputClass} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Type">
            <select className={inputClass} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              <option value="redirect">Redirect (outside URL)</option>
              <option value="local">Local page (ZIP)</option>
            </select>
          </Field>
          {form.type === 'redirect' ? (
            <div className="sm:col-span-2">
              <Field label="URL" hint="Placeholders: {subid} {campaign_id} {offer_id} and any URL parameter, e.g. {click_id}">
                <input className={inputClass} required placeholder="https://offer.example.com/?s={subid}" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
              </Field>
            </div>
          ) : (
            <div className="sm:col-span-2">
              <Field
                label="ZIP file"
                hint={`index.html at the top (or inside one folder such as dist/). Build with Vite base: './'. Max 50 MB. ${editing && initial.folder ? 'Uploading again replaces the current page.' : ''}`}
              >
                <input className={inputClass} type="file" accept=".zip,application/zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </Field>
            </div>
          )}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
            <Button variant="secondary" onClick={onDone}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

export default function Offers() {
  const qc = useQueryClient();
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const [editing, setEditing] = useState(null); // null | 'new' | offer
  const remove = useMutation({
    mutationFn: (id) => api(`/offers/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['offers'] }),
  });

  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'name', label: 'Name' },
    { key: 'type', label: 'Type' },
    {
      key: 'target',
      label: 'Target',
      render: (o) =>
        o.type === 'redirect' ? <span className="break-all">{o.url}</span> : o.folder ? 'ZIP uploaded' : <span className="text-amber-700">No ZIP yet</span>,
    },
    { key: 'campaign_count', label: 'Campaigns' },
    { key: 'updated_at', label: 'Updated', render: (o) => formatTime(o.updated_at) },
    {
      key: 'actions',
      label: '',
      render: (o) => (
        <div className="flex flex-wrap justify-end gap-2">
          <a
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-100"
            href={`/api/offers/${o.id}/preview`}
            target="_blank"
            rel="noreferrer"
          >
            Preview
          </a>
          <Button variant="secondary" onClick={() => setEditing(o)}>
            Edit
          </Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => window.confirm(`Delete offer "${o.name}"?`) && remove.mutate(o.id)}
          >
            Delete
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Offers">
        <Button onClick={() => setEditing('new')}>New offer</Button>
      </PageHeader>
      <ErrorBox error={remove.error ?? offers.error} />
      {editing && (
        <OfferForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
      )}
      <DataTable columns={columns} rows={offers.data?.items} rowKey={(o) => o.id} empty="No offers yet. Create one to start." />
    </div>
  );
}
