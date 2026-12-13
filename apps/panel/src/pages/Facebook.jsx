import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { formatTime, num, rupees, today } from '../format.js';
import { useUser } from '../components/user.js';
import { Button, Card, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

function AccountForm({ initial, owners, onDone }) {
  const qc = useQueryClient();
  const editing = Boolean(initial?.id);
  const [form, setForm] = useState({
    ad_account_id: initial?.ad_account_id ?? '',
    token: '',
    owner_user_id: initial?.owner_user_id ?? '',
    active: initial?.active ?? true,
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { token: form.token.trim(), owner_user_id: form.owner_user_id ? Number(form.owner_user_id) : null };
      return editing
        ? api(`/fb/accounts/${initial.id}`, { method: 'PUT', body: { ...body, active: form.active } })
        : api('/fb/accounts', { method: 'POST', body: { ...body, ad_account_id: form.ad_account_id.trim() } });
    },
    onSuccess: (account) => {
      qc.invalidateQueries({ queryKey: ['fb'] });
      onDone(account);
    },
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{editing ? `Edit ${initial.name}` : 'Connect an ad account'}</h2>
      <ErrorBox error={save.error} />
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!editing && (
          <Field label="Ad account ID" hint="From Ads Manager, with or without act_">
            <input className={inputClass} required value={form.ad_account_id} onChange={set('ad_account_id')} />
          </Field>
        )}
        <Field label="System user access token" hint={editing ? 'Leave empty to keep the stored token.' : 'Needs ads_read. Stored encrypted and never shown again.'}>
          <input type="password" autoComplete="off" className={inputClass} required={!editing} value={form.token} onChange={set('token')} />
        </Field>
        <Field label="Media buyer (optional)" hint="That buyer sees this account and its spend.">
          <select className={inputClass} value={form.owner_user_id} onChange={set('owner_user_id')}>
            <option value="">Admin only</option>
            {owners.map((u) => (
              <option key={u.id} value={u.id}>{u.email}</option>
            ))}
          </select>
        </Field>
        {editing && (
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Import spend automatically
          </label>
        )}
        <div className="flex items-end gap-2 sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Checking with Facebook…' : editing ? 'Save' : 'Connect'}</Button>
          <Button variant="secondary" onClick={() => onDone()}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function Spend({ accounts }) {
  const [filter, setFilter] = useState({ account: '', from: today(-6), to: today() });
  const query = qs(filter);
  const costs = useQuery({ queryKey: ['fb', 'costs', query], queryFn: () => api(`/fb/costs${query}`) });
  const lost = useQuery({ queryKey: ['fb', 'unattributed', query], queryFn: () => api(`/fb/unattributed${query}`) });
  const set = (k) => (e) => setFilter({ ...filter, [k]: e.target.value });
  const money = (r) => `${num(r.spend)} ${r.currency}`;
  const adset = (r) => (
    <span>
      {r.adset_name ?? '—'} <span className="text-xs text-slate-500">{r.adset_id}</span>
    </span>
  );

  return (
    <>
      <h2 className="mb-2 mt-6 font-medium">Spend by ad set and day</h2>
      <div className="mb-3 flex flex-wrap gap-2">
        <select aria-label="Ad account" className={`${inputClass} sm:!w-56`} value={filter.account} onChange={set('account')}>
          <option value="">All accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <input aria-label="From date" type="date" className={`${inputClass} sm:!w-44`} value={filter.from} onChange={set('from')} />
        <input aria-label="To date" type="date" className={`${inputClass} sm:!w-44`} value={filter.to} onChange={set('to')} />
      </div>
      <ErrorBox error={costs.error ?? lost.error} />
      {lost.data?.items.length > 0 && (
        <Card className="mb-3">
          <h3 className="mb-1 font-medium">Unattributed spend</h3>
          <p className="mb-2 text-xs text-slate-500">
            Facebook charged for these, but no clicks match. Usually the ad URL is missing <code>adset_id={'{{adset.id}}'}</code>.
          </p>
          <DataTable
            rows={lost.data.items}
            rowKey={(r) => `${r.adset_id}:${r.date}`}
            columns={[
              { key: 'date', label: 'Date' },
              { key: 'adset', label: 'Ad set', render: adset },
              { key: 'spend', label: 'Spend', render: money },
              { key: 'spend_inr', label: 'In INR', render: (r) => rupees(r.spend_inr) },
              { key: 'reason', label: 'Why' },
            ]}
          />
        </Card>
      )}
      <DataTable
        rows={costs.data?.items}
        rowKey={(r) => `${r.adset_id}:${r.date}`}
        empty="No spend imported for these days."
        columns={[
          { key: 'date', label: 'Date' },
          { key: 'adset', label: 'Ad set', render: adset },
          { key: 'fb_campaign_name', label: 'Facebook campaign' },
          { key: 'spend', label: 'Spend', render: money },
          { key: 'spend_inr', label: 'In INR', render: (r) => (r.spend_inr === null ? 'no rate' : rupees(r.spend_inr)) },
          { key: 'fb_clicks', label: 'FB clicks', render: (r) => num(r.fb_clicks) },
          { key: 'tracked_clicks', label: 'Tracked clicks', render: (r) => num(r.tracked_clicks) },
        ]}
      />
    </>
  );
}

const FB_STATUS = { 1: 'Active', 2: 'Disabled', 3: 'Unsettled', 7: 'In review', 9: 'In grace period', 100: 'Pending closure', 101: 'Closed', 201: 'Any active', 202: 'Any closed' };

/** One token → every ad account it can read; tick the ones to connect. */
function ConnectFromToken({ owners, onDone }) {
  const qc = useQueryClient();
  const [token, setToken] = useState('');
  const [owner, setOwner] = useState('');
  const [items, setItems] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [result, setResult] = useState(null);
  const find = useMutation({
    mutationFn: () => api('/fb/discover', { method: 'POST', body: { token: token.trim() } }),
    onSuccess: (r) => {
      setItems(r.items);
      setPicked(new Set(r.items.filter((a) => !a.connected).map((a) => a.ad_account_id)));
      setResult(null);
    },
  });
  const connect = useMutation({
    mutationFn: () => api('/fb/accounts/bulk', {
      method: 'POST',
      body: { token: token.trim(), ad_account_ids: [...picked], owner_user_id: owner ? Number(owner) : null },
    }),
    onSuccess: (r) => {
      setResult(r);
      setToken('');
      setItems(null);
      qc.invalidateQueries({ queryKey: ['fb'] });
    },
  });
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const free = (items ?? []).filter((a) => !a.connected);

  return (
    <Card className="mb-4">
      <h2 className="mb-1 font-medium">Connect ad accounts from one token</h2>
      <p className="mb-3 text-xs text-slate-500">
        Paste a system user token (needs ads_read). The tracker lists every ad account it can read; tick the ones to add. The token is
        stored encrypted, once for each account you add. The first import (7 days) runs within 20 minutes.
      </p>
      <ErrorBox error={find.error ?? connect.error} />
      {result && (
        <Notice tone={result.skipped.length ? 'warn' : 'ok'}>
          Added {result.applied} of {result.total}.
          {result.skipped.map((s) => ` act_${s.ad_account_id}: ${s.reason}.`)}
        </Notice>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="System user access token">
          <input type="password" autoComplete="off" className={inputClass} value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <Field label="Media buyer (optional)" hint="Applied to every account you add.">
          <select className={inputClass} value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Admin only</option>
            {owners.map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
          </select>
        </Field>
      </div>
      <div className="mt-2 flex gap-2">
        <Button disabled={!token.trim() || find.isPending} onClick={() => find.mutate()}>{find.isPending ? 'Looking…' : 'Find ad accounts'}</Button>
        <Button variant="secondary" onClick={onDone}>Close</Button>
      </div>
      {items && (
        <div className="mt-3">
          <p className="mb-1 text-sm">{items.length} account(s) found, {free.length} not yet connected.</p>
          <div className="mb-2 flex gap-2">
            <Button variant="secondary" onClick={() => setPicked(new Set(free.map((a) => a.ad_account_id)))}>Tick all</Button>
            <Button variant="secondary" onClick={() => setPicked(new Set())}>Untick all</Button>
          </div>
          <div className="max-h-96 overflow-auto rounded border border-slate-200">
            {items.map((a) => (
              <label key={a.ad_account_id} className={`flex items-center gap-3 border-b border-slate-100 px-3 py-1.5 text-sm ${a.connected ? 'text-slate-400' : ''}`}>
                <input type="checkbox" disabled={a.connected} checked={picked.has(a.ad_account_id)} onChange={() => toggle(a.ad_account_id)} />
                <span className="flex-1">{a.name || '(no name)'} <span className="text-xs text-slate-500">act_{a.ad_account_id}</span></span>
                <span className="text-xs">{a.currency} · {FB_STATUS[a.account_status] ?? a.account_status}{a.connected ? ' · connected' : ''}</span>
              </label>
            ))}
          </div>
          <div className="mt-2">
            <Button disabled={!picked.size || connect.isPending} onClick={() => connect.mutate()}>
              {connect.isPending ? 'Adding…' : `Add ${picked.size} account(s)`}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** Conversions API pixels entered once; campaigns pick one. */
function SavedPixels() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['fb', 'pixels'], queryFn: () => api('/fb/pixels') });
  const [form, setForm] = useState({ name: '', pixel_id: '', token: '' });
  const [renew, setRenew] = useState({ id: null, token: '' });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['fb', 'pixels'] });
    qc.invalidateQueries({ queryKey: ['capi'] });
  };
  const add = useMutation({
    mutationFn: () => api('/fb/pixels', { method: 'POST', body: form }),
    onSuccess: () => { setForm({ name: '', pixel_id: '', token: '' }); refresh(); },
  });
  const replace = useMutation({
    mutationFn: (p) => api(`/fb/pixels/${p.id}`, { method: 'PUT', body: { name: p.name, token: renew.token } }),
    onSuccess: () => { setRenew({ id: null, token: '' }); refresh(); },
  });
  const remove = useMutation({ mutationFn: (id) => api(`/fb/pixels/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Card className="mt-6">
      <h2 className="mb-1 font-medium">Saved pixels (Conversions API)</h2>
      <p className="mb-3 text-xs text-slate-500">
        Enter a pixel and its token once; each campaign then picks it from a list. Replacing a token here changes every campaign that uses the pixel.
      </p>
      <ErrorBox error={q.error ?? add.error ?? replace.error ?? remove.error} />
      <DataTable
        rows={q.data?.items}
        rowKey={(p) => p.id}
        empty="No saved pixel yet."
        columns={[
          { key: 'name', label: 'Name' },
          { key: 'pixel_id', label: 'Pixel ID' },
          { key: 'campaigns', label: 'Campaigns', render: (p) => p.campaigns },
          {
            key: 'actions',
            label: '',
            render: (p) => (renew.id === p.id ? (
              <div className="flex flex-wrap gap-2">
                <input aria-label="New token" type="password" autoComplete="off" className={`${inputClass} !w-64`} value={renew.token} onChange={(e) => setRenew({ id: p.id, token: e.target.value })} />
                <Button disabled={!renew.token || replace.isPending} onClick={() => replace.mutate(p)}>Save token</Button>
                <Button variant="secondary" onClick={() => setRenew({ id: null, token: '' })}>Cancel</Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setRenew({ id: p.id, token: '' })}>Replace token</Button>
                <Button variant="danger" onClick={() => window.confirm(`Delete pixel "${p.name}"?`) && remove.mutate(p.id)}>Delete</Button>
              </div>
            )),
          },
        ]}
      />
      <form className="mt-3 grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <Field label="Name"><input className={inputClass} required value={form.name} onChange={set('name')} /></Field>
        <Field label="Pixel ID"><input className={inputClass} required value={form.pixel_id} onChange={set('pixel_id')} /></Field>
        <Field label="Conversions API token" hint="Events Manager → Settings. Stored encrypted.">
          <input type="password" autoComplete="off" className={inputClass} required value={form.token} onChange={set('token')} />
        </Field>
        <div className="flex items-end"><Button type="submit" disabled={add.isPending}>Save pixel</Button></div>
      </form>
    </Card>
  );
}

export default function Facebook() {
  const qc = useQueryClient();
  const admin = useUser().role === 'admin';
  const q = useQuery({ queryKey: ['fb', 'accounts'], queryFn: () => api('/fb/accounts') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api('/users'), enabled: admin });
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState(null);
  const [version, setVersion] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['fb'] });
  const importNow = useMutation({
    mutationFn: (a) => api(`/fb/accounts/${a.id}/import`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      setMessage(r.ok ? { tone: 'ok', text: `Imported ${r.rows} rows.` } : { tone: 'warn', text: `Import failed: ${r.error}` });
      refresh();
    },
  });
  const test = useMutation({
    mutationFn: (a) => api(`/fb/accounts/${a.id}/test`, { method: 'POST' }),
    onSuccess: (r) => setMessage({ tone: 'ok', text: `Token works: ${r.name} (${r.currency}, ${r.timezone}).` }),
  });
  const remove = useMutation({ mutationFn: (id) => api(`/fb/accounts/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const saveVersion = useMutation({
    mutationFn: () => api('/fb/settings', { method: 'PUT', body: { api_version: version } }),
    onSuccess: () => {
      setVersion('');
      refresh();
    },
  });

  const owners = (users.data?.items ?? []).filter((u) => u.role === 'buyer');
  const otherZone = q.data?.items.filter((a) => a.timezone !== q.data.report_timezone) ?? [];

  return (
    <div>
      <PageHeader title="Facebook">
        {admin && <Button variant="secondary" onClick={() => setEditing('token')}>Connect from a token</Button>}
        {admin && <Button onClick={() => setEditing('new')}>Connect ad account</Button>}
      </PageHeader>
      <ErrorBox error={q.error ?? importNow.error ?? test.error ?? remove.error} />
      {q.data && admin && !q.data.app_key_set && <Notice tone="warn">Set APP_KEY in .env before connecting: it encrypts the token.</Notice>}
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {otherZone.map((a) => (
        <Notice key={a.id} tone="warn">
          {a.name} uses the time zone {a.timezone}, not {q.data.report_timezone}. Its days do not line up exactly with the tracker&apos;s days.
        </Notice>
      ))}
      {editing === 'token' && <ConnectFromToken owners={owners} onDone={() => setEditing(null)} />}
      {editing && editing !== 'token' && (
        <AccountForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          owners={owners}
          onDone={(account) => {
            setEditing(null);
            if (account?.import) {
              setMessage(account.import.ok
                ? { tone: 'ok', text: `Connected. Imported ${account.import.rows} rows for the last 7 days.` }
                : { tone: 'warn', text: `Connected, but the first import failed: ${account.import.error}` });
            }
          }}
        />
      )}
      <DataTable
        rows={q.data?.items}
        rowKey={(a) => a.id}
        empty="No ad account connected. It is only needed for Facebook cost mode."
        columns={[
          { key: 'name', label: 'Account', render: (a) => <span>{a.name} <span className="text-xs text-slate-500">act_{a.ad_account_id}</span></span> },
          { key: 'status', label: 'Status', render: (a) => <StatusBadge status={!a.active ? 'paused' : a.last_error ? 'failed' : 'active'} /> },
          { key: 'currency', label: 'Currency' },
          { key: 'timezone', label: 'Time zone' },
          { key: 'last_import_at', label: 'Last import', render: (a) => formatTime(a.last_import_at) || '—' },
          { key: 'last_error', label: 'Last error', render: (a) => a.last_error ?? '—' },
          ...(admin
            ? [{
              key: 'actions',
              label: '',
              render: (a) => (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" disabled={importNow.isPending} onClick={() => importNow.mutate(a)}>Import now</Button>
                  <Button variant="secondary" disabled={test.isPending} onClick={() => test.mutate(a)}>Test</Button>
                  <Button variant="secondary" onClick={() => setEditing(a)}>Edit</Button>
                  <Button variant="danger" onClick={() => window.confirm(`Remove "${a.name}"? Imported spend is kept.`) && remove.mutate(a.id)}>Remove</Button>
                </div>
              ),
            }]
            : []),
        ]}
      />
      <p className="mt-2 text-xs text-slate-500">
        Spend is imported every 20 minutes for the last 3 days. Today&apos;s cost is provisional: Facebook still changes it.
      </p>

      <Spend accounts={q.data?.items ?? []} />

      {q.data?.log.length > 0 && (
        <>
          <h2 className="mb-2 mt-6 font-medium">Recent imports</h2>
          <DataTable
            rows={q.data.log.slice(0, 10)}
            rowKey={(l) => `${l.at}:${l.name}`}
            columns={[
              { key: 'at', label: 'When', render: (l) => formatTime(l.at) },
              { key: 'name', label: 'Account' },
              { key: 'ok', label: 'Result', render: (l) => (l.ok ? `${l.rows} rows` : l.message) },
            ]}
          />
        </>
      )}

      {admin && <SavedPixels />}

      {admin && q.data && (
        <Card className="mt-6">
          <h2 className="mb-1 font-medium">Facebook API version: {q.data.api_version}</h2>
          <p className="mb-2 text-xs text-slate-500">Meta retires old versions after about two years.</p>
          <ErrorBox error={saveVersion.error} />
          <div className="flex flex-wrap gap-2">
            <input aria-label="API version" className={`${inputClass} !w-32`} placeholder="v26.0" value={version} onChange={(e) => setVersion(e.target.value)} />
            <Button variant="secondary" disabled={!version || saveVersion.isPending} onClick={() => saveVersion.mutate()}>Change</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
