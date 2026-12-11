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
      {editing && (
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
        Spend is imported every 30 minutes for the last 3 days. Today&apos;s cost is provisional: Facebook still changes it.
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
