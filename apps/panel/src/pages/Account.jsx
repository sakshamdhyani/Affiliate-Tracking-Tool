import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { Button, Card, ErrorBox, Field, Notice, PageHeader, inputClass } from '../components/ui.jsx';

export function PasswordForm({ currentLabel = 'Current password' }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () => api('/me/password', { method: 'POST', body: { current_password: current, new_password: next } }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setAgain('');
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const mismatch = again !== '' && next !== again;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (next === again) change.mutate();
      }}
    >
      <ErrorBox error={change.error} />
      {change.isSuccess && <Notice>Password changed.</Notice>}
      <Field label={currentLabel}>
        <input className={inputClass} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </Field>
      <Field label="New password (min 10 characters)">
        <input className={inputClass} type="password" autoComplete="new-password" required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
      </Field>
      <Field label="New password again" hint={mismatch ? 'The two passwords differ.' : undefined}>
        <input className={inputClass} type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
      </Field>
      <Button type="submit" disabled={change.isPending || mismatch}>
        Change password
      </Button>
    </form>
  );
}

/** The only screen a temporary password opens. */
export function ForcedPasswordChange({ user }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <h1 className="mb-1 text-xl font-semibold">Choose your password</h1>
        <p className="mb-4 text-sm text-slate-600">
          You are logged in as {user.email} with a temporary password. Set your own to continue.
        </p>
        <PasswordForm currentLabel="Temporary password" />
      </Card>
    </div>
  );
}

export default function Account() {
  return (
    <div className="max-w-md">
      <PageHeader title="My password" />
      <Card>
        <PasswordForm />
      </Card>
    </div>
  );
}
