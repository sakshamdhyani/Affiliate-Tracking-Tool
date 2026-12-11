import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { Button, Card, ErrorBox, Field, Notice, PageHeader, inputClass } from '../components/ui.jsx';

const LABELS = {
  postback_failed: 'An outgoing postback failed its last retry',
  incoming_errors: 'More than 20 incoming postback errors in 10 minutes',
  click_backlog: 'More than 50,000 clicks waiting to be written',
  worker_down: 'The worker has been silent for 2 minutes',
  disk: 'The disk is more than 80% full',
  domain: 'A domain has a DNS or SSL error',
  page: 'A monitored page is down or has recovered',
  fb_import: 'The Facebook spend import failed twice in a row',
  fb_token: 'Facebook rejected a token or its permissions',
  fb_unattributed: 'More than 10% of a day\'s Facebook spend matched no clicks',
  capi_errors: 'More than 10% of Facebook events failed',
  backup: 'A backup is missing or its restore check failed',
};

function AlertForm({ settings }) {
  const qc = useQueryClient();
  const [token, setToken] = useState('');
  const [chats, setChats] = useState(settings.chat_ids.join(', '));
  const [enabled, setEnabled] = useState(() => Object.fromEntries(settings.types.map((t) => [t, settings.enabled[t] !== false])));
  const save = useMutation({
    mutationFn: (extra) =>
      api('/alerts/settings', {
        method: 'PUT',
        body: { chat_ids: chats.split(',').map((c) => c.trim()).filter(Boolean), enabled, ...(token && { telegram_bot_token: token }), ...extra },
      }),
    onSuccess: (data) => {
      setToken('');
      qc.setQueryData(['alerts'], data);
    },
  });
  const test = useMutation({ mutationFn: (type) => api('/alerts/test', { method: 'POST', body: { type } }) });

  return (
    <Card>
      {!settings.app_key_set && <Notice tone="warn">Set APP_KEY in .env (at least 32 characters) and restart: it encrypts the bot token.</Notice>}
      <ErrorBox error={save.error ?? test.error} />
      {save.isSuccess && <Notice>Saved.</Notice>}
      {test.data && (
        <Notice tone={test.data.results.every((r) => r.ok) ? 'ok' : 'warn'}>
          {test.data.results.map((r) => (
            <div key={r.chat_id}>{r.chat_id}: {r.ok ? 'sent' : r.error}</div>
          ))}
        </Notice>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Telegram bot token" hint={settings.has_token ? 'A token is saved. Leave empty to keep it.' : 'Create a bot with @BotFather in Telegram and paste its token here.'}>
          <input className={inputClass} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <Field label="Chat IDs" hint="Comma separated. Add the bot to the chat or group first; a group ID starts with -.">
          <input className={inputClass} placeholder="-1001234567890" value={chats} onChange={(e) => setChats(e.target.value)} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">Send these alerts</legend>
          {settings.types.map((t) => (
            <div key={t} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={enabled[t]} onChange={(e) => setEnabled({ ...enabled, [t]: e.target.checked })} /> {LABELS[t] ?? t}
              </label>
              <Button variant="secondary" disabled={!settings.has_token || test.isPending} onClick={() => test.mutate(t)}>Test</Button>
            </div>
          ))}
        </fieldset>
        <p className="text-xs text-slate-500">The same alert is not repeated within 15 minutes.</p>
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>Save</Button>
          {settings.has_token && (
            <Button variant="danger" onClick={() => window.confirm('Remove the bot token? No alerts are sent without it.') && save.mutate({ telegram_bot_token: null })}>
              Remove token
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}

export default function Alerts() {
  const q = useQuery({ queryKey: ['alerts'], queryFn: () => api('/alerts/settings') });
  return (
    <div className="max-w-2xl">
      <PageHeader title="Telegram alerts" />
      <ErrorBox error={q.error} />
      {q.data && <AlertForm settings={q.data} />}
    </div>
  );
}
