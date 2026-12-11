import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Card, CopyButton, DataTable, ErrorBox, Field, Notice, PageHeader, StatusBadge, inputClass } from '../components/ui.jsx';

const ROLES = { admin: 'Admin', buyer: 'Media buyer', affiliate: 'Affiliate' };

function UserForm({ initial, sources, onDone, onPassword }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    email: initial?.email ?? '',
    role: initial?.role ?? 'affiliate',
    source_id: initial?.source_id ?? '',
    can_see_revenue: initial?.can_see_revenue ?? false,
    active: initial?.active ?? true,
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, source_id: form.role === 'affiliate' && form.source_id ? Number(form.source_id) : null };
      return initial ? api(`/users/${initial.id}`, { method: 'PUT', body }) : api('/users', { method: 'POST', body });
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['users'] });
      if (data.temporary_password) onPassword({ email: data.user.email, password: data.temporary_password });
      onDone();
    },
  });

  return (
    <Card className="mb-4">
      <h2 className="mb-3 font-medium">{initial ? `Edit ${initial.email}` : 'New user'}</h2>
      <ErrorBox error={save.error} />
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Email">
          <input className={inputClass} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field label="Role">
          <select className={inputClass} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {Object.entries(ROLES).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </Field>
        {form.role === 'affiliate' && (
          <Field label="Source" hint="The affiliate sees the traffic of this source and nothing else.">
            <select className={inputClass} required value={form.source_id} onChange={(e) => setForm({ ...form, source_id: e.target.value })}>
              <option value="">Choose…</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </Field>
        )}
        {form.role === 'buyer' && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.can_see_revenue} onChange={(e) => setForm({ ...form, can_see_revenue: e.target.checked })} />
            Can see revenue and profit
          </label>
        )}
        {initial && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
            Active (untick to log them out and block the login)
          </label>
        )}
        <div className="flex items-end gap-2 sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

export default function Users() {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api('/users') });
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api('/sources') });
  const [editing, setEditing] = useState(null);
  const [password, setPassword] = useState(null);
  const reset = useMutation({
    mutationFn: (u) => api(`/users/${u.id}/reset-password`, { method: 'POST' }).then((r) => ({ email: u.email, password: r.temporary_password })),
    onSuccess: setPassword,
  });

  const columns = [
    { key: 'email', label: 'Email' },
    { key: 'role', label: 'Role', render: (u) => ROLES[u.role] },
    { key: 'sees', label: 'Sees', render: (u) => (u.role === 'affiliate' ? u.source_name : u.role === 'buyer' ? `own campaigns${u.can_see_revenue ? ' + revenue' : ''}` : 'everything') },
    { key: 'active', label: 'Status', render: (u) => <StatusBadge status={u.active ? 'active' : 'paused'} /> },
    { key: 'last_login_at', label: 'Last login', render: (u) => (u.last_login_at ? formatTime(u.last_login_at) : 'never') },
    {
      key: 'actions',
      label: '',
      render: (u) => (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setEditing(u)}>Edit</Button>
          <Button variant="secondary" onClick={() => window.confirm(`Give ${u.email} a new temporary password? They are logged out at once.`) && reset.mutate(u)}>
            Reset password
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Users">
        <Button disabled={!sources.data} onClick={() => setEditing('new')}>New user</Button>
      </PageHeader>
      <ErrorBox error={users.error ?? sources.error ?? reset.error} />
      {password && (
        <Notice tone="warn">
          Temporary password for {password.email}: <code className="font-semibold">{password.password}</code>{' '}
          <CopyButton text={password.password} /> — it is shown only now. Send it to them privately; they must change it at first login.
        </Notice>
      )}
      {editing && sources.data && (
        <UserForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          sources={sources.data.items}
          onDone={() => setEditing(null)}
          onPassword={setPassword}
        />
      )}
      <DataTable columns={columns} rows={users.data?.items} rowKey={(u) => u.id} />
    </div>
  );
}
