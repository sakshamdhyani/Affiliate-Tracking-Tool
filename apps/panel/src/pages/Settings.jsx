import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import CurrencyRates from '../components/CurrencyRates.jsx';
import { Button, Card, CopyButton, ErrorBox, Field, Notice, PageHeader, inputClass } from '../components/ui.jsx';

export default function Settings() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [email, setEmail] = useState('');
  const [months, setMonths] = useState('');

  const update = useMutation({
    mutationFn: (body) => api('/settings', { method: 'PUT', body }),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const run = (body, after) => update.mutate(body, { onSuccess: after });

  if (settings.isPending) return <div className="text-slate-500">Loading…</div>;
  if (settings.isError) return <ErrorBox error={settings.error} />;
  const s = settings.data;

  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title="Settings" />
      <ErrorBox error={update.error} />

      <Card>
        <h2 className="mb-1 font-medium">Postback URL for the CRM</h2>
        <p className="mb-3 text-sm text-slate-600">
          The CRM calls this URL (GET or POST) on every status change. Replace the <code>{'{…}'}</code> macros with the CRM's own fields.
          Status must be <code>lead</code> or <code>sale</code>.
        </p>
        {s.postback_url ? (
          <>
            <code className="mb-2 block break-all rounded bg-slate-100 p-2 text-xs">{s.postback_url}</code>
            <CopyButton text={s.postback_url} label="Copy URL" />
          </>
        ) : (
          <Notice tone="warn">
            Add a tracking domain first, under Domains.
          </Notice>
        )}
        <div className="mt-4 border-t border-slate-100 pt-3">
          <div className="mb-2 text-sm text-slate-600">
            Key: <code>{s.postback_key}</code>
          </div>
          <Button
            variant="danger"
            disabled={update.isPending}
            onClick={() =>
              window.confirm('Generate a new key? The old key stops working immediately; update the CRM right after.') &&
              run({ regenerate_postback_key: true })
            }
          >
            Regenerate key
          </Button>
        </div>
      </Card>

      <Card>
        <h2 className="mb-3 font-medium">Reporting and retention</h2>
        <p className="mb-3 text-sm text-slate-600">
          Reporting time zone: <strong>{s.report_timezone}</strong> (set by REPORT_TZ on the server). Base currency:{' '}
          <strong>{s.base_currency}</strong>.
        </p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run({ retention_months: Number(months) }, () => setMonths(''));
          }}
        >
          <Field label={`Keep raw clicks for the current month plus ${s.retention_months} before it`}>
            <input className={inputClass} type="number" min="1" max="24" required placeholder={String(s.retention_months)} value={months} onChange={(e) => setMonths(e.target.value)} />
          </Field>
          <Button type="submit" disabled={update.isPending || !months}>
            Change
          </Button>
        </form>
        <p className="mt-2 text-xs text-slate-500">Older raw clicks and postback logs are deleted nightly. Conversions and summaries are kept.</p>
      </Card>

      <CurrencyRates />

      <Card>
        <h2 className="mb-3 font-medium">Admin account</h2>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const body = { current_password: current };
            if (next) body.new_password = next;
            if (email) body.email = email;
            run(body, () => {
              setCurrent('');
              setNext('');
              setEmail('');
            });
          }}
        >
          <p className="text-sm text-slate-600">
            Logged in as <strong>{s.admin.email}</strong>. Changing the email or password needs your current password.
          </p>
          <Field label="New email (optional)">
            <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="New password (optional, min 10 characters)">
            <input className={inputClass} type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <Field label="Current password">
            <input className={inputClass} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Button type="submit" disabled={update.isPending || (!next && !email)}>
            Save
          </Button>
          {update.isSuccess && <Notice>Saved.</Notice>}
        </form>
      </Card>
    </div>
  );
}
