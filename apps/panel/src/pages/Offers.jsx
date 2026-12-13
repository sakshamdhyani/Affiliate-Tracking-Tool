import { TabbedModal, Tab } from '../components/Modal.jsx';
import { useState } from 'react';
import StatsTable from '../components/StatsTable.jsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Field, Notice, PageHeader, inputClass } from '../components/ui.jsx';
import { useUser } from '../components/user.js';

const EMPTY = {
  name: '', type: 'redirect', url: '', default_revenue: '', default_revenue_currency: 'INR',
  cap_daily: '', cap_timezone: 'Asia/Kolkata', alt_offer_id: '', network_id: '', redirect_type: '302',
};
const numberOrNull = (v) => (v === '' || v === null ? null : Number(v));

function OfferForm({ initial, offers, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const { can_see_revenue: revenue } = useUser();
  // Empty inputs hold '', the database holds null.
  const [form, setForm] = useState(() =>
    Object.fromEntries(Object.entries(EMPTY).map(([k, v]) => [k, initial?.[k] ?? v])),
  );
  const [file, setFile] = useState(null);
  const networks = useQuery({ queryKey: ['networks'], queryFn: () => api('/networks') });
  const [countries, setCountries] = useState((initial?.countries ?? []).join(', '));
  const [notes, setNotes] = useState([]);

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: form.name,
        type: form.type,
        url: form.type === 'redirect' ? form.url : undefined,
        default_revenue: numberOrNull(form.default_revenue),
        default_revenue_currency: form.default_revenue_currency || 'INR',
        cap_daily: numberOrNull(form.cap_daily),
        cap_timezone: form.cap_timezone || 'Asia/Kolkata',
        alt_offer_id: numberOrNull(form.alt_offer_id),
        network_id: numberOrNull(form.network_id),
        redirect_type: form.redirect_type,
        countries: countries.split(/[\s,;]+/).filter(Boolean),
      };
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
    <TabbedModal title={editing ? `Edit offer #${initial.id}` : 'New offer'} names={['Main', 'Settings']} onClose={onDone}>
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
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Tab name="Main">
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
          </Tab>
          <Tab name="Settings">
          <Field label="Affiliate network" hint="Its offer parameters are added to this offer's URL when a visitor is sent.">
            <select className={inputClass} value={form.network_id} onChange={(e) => setForm({ ...form, network_id: e.target.value })}>
              <option value="">None</option>
              {networks.data?.items.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
            </select>
          </Field>
          <Field label="Countries (optional)" hint="2-letter codes, e.g. IN, US. For your information and the list; use flow filters to route by country.">
            <input className={inputClass} placeholder="IN, US" value={countries} onChange={(e) => setCountries(e.target.value)} />
          </Field>
          {form.type === 'redirect' && (
            <Field label="Redirect type">
              <select className={inputClass} value={form.redirect_type} onChange={(e) => setForm({ ...form, redirect_type: e.target.value })}>
                <option value="302">302 (default)</option>
                <option value="301">301 (permanent)</option>
                <option value="meta">Meta refresh (hides the referrer)</option>
                <option value="js">JavaScript</option>
              </select>
            </Field>
          )}
          {revenue && (
          <Field label="Default revenue (optional)" hint="Used when the CRM's postback has no payout.">
            <div className="flex gap-2">
              <input className={inputClass} type="number" step="any" min="0" value={form.default_revenue} onChange={(e) => setForm({ ...form, default_revenue: e.target.value })} />
              <input aria-label="Default revenue currency" className={`${inputClass} !w-24`} value={form.default_revenue_currency} onChange={(e) => setForm({ ...form, default_revenue_currency: e.target.value.toUpperCase() })} />
            </div>
          </Field>
          )}
          <Field label="Daily conversion cap (optional)">
            <input className={inputClass} type="number" step="1" min="1" value={form.cap_daily} onChange={(e) => setForm({ ...form, cap_daily: e.target.value })} />
          </Field>
          <Field label="Cap time zone">
            <input className={inputClass} value={form.cap_timezone} onChange={(e) => setForm({ ...form, cap_timezone: e.target.value })} />
          </Field>
          <Field label="Alternative offer when full" hint="Without one, a full offer gets no visitors.">
            <select className={inputClass} value={form.alt_offer_id} onChange={(e) => setForm({ ...form, alt_offer_id: e.target.value })}>
              <option value="">None</option>
              {offers.filter((o) => o.id !== initial?.id).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </Field>
          </Tab>
          <div className="flex gap-2">
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
            <Button variant="secondary" onClick={onDone}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </TabbedModal>
  );
}

export default function Offers() {
  const qc = useQueryClient();
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const [editing, setEditing] = useState(null); // null | 'new' | offer
  const nets = useQuery({ queryKey: ['networks'], queryFn: () => api('/networks') });
  const networkName = new Map((nets.data?.items ?? []).map((n) => [n.id, n.name]));
  const remove = useMutation({
    mutationFn: (id) => api(`/offers/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['offers'] }),
  });

  const restore = useMutation({
    mutationFn: (id) => api(`/offers/${id}/restore`, { method: 'POST' }),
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
        o.type === 'redirect' ? <span className="break-all">{o.url ?? '—'}</span> : o.folder ? 'ZIP uploaded' : <span className="text-amber-700">No ZIP yet</span>,
    },
    { key: 'network', label: 'Network', render: (o) => networkName.get(o.network_id) ?? '—' },
    { key: 'countries', label: 'Countries', render: (o) => o.countries?.join(', ') || '—' },
    { key: 'campaign_count', label: 'Campaigns' },
    { key: 'cap', label: 'Today / cap', render: (o) => (o.cap_daily ? `${o.cap_today} / ${o.cap_daily}` : '—') },
    { key: 'updated_at', label: 'Updated', render: (o) => formatTime(o.updated_at) },
    {
      key: 'actions',
      label: '',
      render: (o) => (
        <div className="flex flex-wrap justify-end gap-2">
          {o.monitor_down && <span className="self-center text-xs font-medium text-red-700">Switched off by a page monitor</span>}
          {o.monitor_down && o.editable && <Button variant="secondary" onClick={() => restore.mutate(o.id)}>Turn on</Button>}
          {(o.editable || o.type === 'local') && <a
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-100"
            href={`/api/offers/${o.id}/preview`}
            target="_blank"
            rel="noreferrer"
          >
            Preview
          </a>}
          {o.editable && <><Button variant="secondary" onClick={() => setEditing(o)}>
            Edit
          </Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => window.confirm(`Delete offer "${o.name}"?`) && remove.mutate(o.id)}
          >
            Delete
          </Button></>}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Offers">
        <Button onClick={() => setEditing('new')}>New offer</Button>
      </PageHeader>
      <ErrorBox error={remove.error ?? restore.error ?? offers.error} />
      {editing && (
        <OfferForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} offers={offers.data?.items ?? []} onDone={() => setEditing(null)} />
      )}
      <StatsTable name="offers" kind="offer" groupBy="offer_id" columns={columns} rows={offers.data?.items} rowKey={(o) => o.id} empty="Nothing here yet." />
    </div>
  );
}
