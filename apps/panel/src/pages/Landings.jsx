import { TabbedModal, Tab, offerLinkSnippet } from '../components/Modal.jsx';
import { useState } from 'react';
import StatsTable from '../components/StatsTable.jsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { Button, CopyButton, DataTable, ErrorBox, Field, Notice, PageHeader, inputClass } from '../components/ui.jsx';

function LandingForm({ initial, onDone }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: initial?.name ?? '', type: initial?.type ?? 'local', url: initial?.url ?? '' });
  const [file, setFile] = useState(null);
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: f.name, type: f.type, url: f.type === 'redirect' ? f.url : null };
      const row = initial ? await api(`/landings/${initial.id}`, { method: 'PUT', body }) : await api('/landings', { method: 'POST', body });
      if (f.type === 'local' && file) {
        const form = new FormData();
        form.append('file', file);
        await api(`/landings/${row.id}/upload`, { method: 'POST', form });
      }
      return row;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['landings'] }); onDone(); },
  });
  return (
    <TabbedModal title={initial ? `Edit landing #${initial.id}` : 'New landing'} names={['Main', 'Offer link']} onClose={onDone}>
      <ErrorBox error={save.error} />
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Tab name="Main">
        <Field label="Name"><input className={inputClass} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Type">
          <select className={inputClass} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            <option value="local">Uploaded page (ZIP)</option>
            <option value="redirect">Redirect to a URL</option>
          </select>
        </Field>
        {f.type === 'redirect' ? (
          <div className="sm:col-span-2">
            <Field label="URL" hint="Put {offer} where the page should link to the offer, e.g. https://lp.example.com/?next={offer}">
              <input className={inputClass} required value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
            </Field>
          </div>
        ) : (
          <div className="sm:col-span-2">
            <Field label="ZIP file" hint="index.html at the top level. Use {offer} as the href of the button that goes to the offer.">
              <input type="file" accept=".zip" onChange={(e) => setFile(e.target.files[0] ?? null)} />
            </Field>
          </div>
        )}
        </Tab>
        <Tab name="Offer link" grid={false}>
          <p className="mb-2 text-sm">Put <code>{'{offer}'}</code> where the page links to the offer. The tracker replaces it with a link that records the landing click and then opens the offer.</p>
          <div className="mb-1 text-xs text-slate-500">HTML button for an uploaded page:</div>
          <div className="mb-3 flex flex-wrap items-center gap-2"><code className="break-all rounded bg-slate-100 px-2 py-1 text-xs">{offerLinkSnippet()}</code><CopyButton text={offerLinkSnippet()} /></div>
          <div className="mb-1 text-xs text-slate-500">For a redirect landing, in the URL:</div>
          <code className="break-all rounded bg-slate-100 px-2 py-1 text-xs">https://lp.example.com/?next={'{offer}'}</code>
        </Tab>
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </TabbedModal>
  );
}

export default function Landings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['landings'], queryFn: () => api('/landings') });
  const [editing, setEditing] = useState(null);
  const remove = useMutation({ mutationFn: (id) => api(`/landings/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['landings'] }) });
  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'name', label: 'Name' },
    { key: 'type', label: 'Type' },
    { key: 'where', label: 'Page', render: (l) => (l.type === 'redirect' ? <span className="break-all text-xs">{l.url ?? '—'}</span> : l.folder ? 'Uploaded' : 'No ZIP yet') },
    { key: 'campaign_count', label: 'Campaigns' },
    {
      key: 'actions', label: '',
      render: (l) => (
        <div className="flex gap-2">
          {(l.editable || l.type === 'local') && <a className="rounded-md border border-slate-300 px-3 py-2 text-sm" href={`/api/landings/${l.id}/preview`} target="_blank" rel="noreferrer">Preview</a>}
          {l.editable && <><Button variant="secondary" onClick={() => setEditing(l)}>Edit</Button>
          <Button variant="danger" onClick={() => window.confirm(`Delete landing “${l.name}”?`) && remove.mutate(l.id)}>Delete</Button></>}
        </div>
      ),
    },
  ];
  return (
    <div>
      <PageHeader title="Landings"><Button onClick={() => setEditing('new')}>New landing</Button></PageHeader>
      <ErrorBox error={q.error ?? remove.error} />
      {editing && <LandingForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      <Notice tone="warn">A landing is used by adding it to a flow of a campaign. Its {'{offer}'} link opens the offer and records the landing click.</Notice>
      <StatsTable name="landings" kind="landing" groupBy="landing_id" columns={columns} rows={q.data?.items} rowKey={(l) => l.id} empty="Nothing here yet." />
    </div>
  );
}
