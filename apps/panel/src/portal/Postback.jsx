import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs } from '../api.js';
import { STATUSES } from '../fields.js';
import { formatTime } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Field, Notice, PageHeader, Pagination, StatusBadge, inputClass } from '../components/ui.jsx';

const HELP = '{external_id} (your click ID) {status} {payout} {payout_currency} {tid} {sub_id_1} {date:Y-m-d} {status:lead=1 sale=2 rejected=3 trash=4}';

function Settings({ saved }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    postback_url: saved.postback_url ?? '',
    postback_method: saved.postback_method ?? 'GET',
    postback_statuses: saved.postback_statuses ?? [],
  });
  const [status, setStatus] = useState('lead');
  const save = useMutation({
    mutationFn: () => api('/portal/postback', { method: 'PUT', body: form }),
    onSuccess: (data) => qc.setQueryData(['portal-postback'], data),
  });
  const test = useMutation({
    mutationFn: () => api('/portal/postback/test', { method: 'POST', body: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['portal-postback-log'] }),
  });
  const toggle = (s) =>
    setForm({
      ...form,
      postback_statuses: form.postback_statuses.includes(s) ? form.postback_statuses.filter((x) => x !== s) : [...form.postback_statuses, s],
    });

  return (
    <Card className="mb-4">
      <ErrorBox error={save.error ?? test.error} />
      {save.isSuccess && <Notice>Saved. New conversions use this address.</Notice>}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Your postback URL" hint={`Placeholders: ${HELP}`}>
          <input className={inputClass} placeholder="https://tracker.example.com/postback?clickid={external_id}&status={status}&payout={payout}" value={form.postback_url} onChange={(e) => setForm({ ...form, postback_url: e.target.value })} />
        </Field>
        <Field label="Method">
          <select className={inputClass} value={form.postback_method} onChange={(e) => setForm({ ...form, postback_method: e.target.value })}>
            <option>GET</option>
            <option>POST</option>
          </select>
        </Field>
        <div className="flex flex-wrap gap-3 text-sm">
          <span className="text-slate-600">Send these statuses:</span>
          {STATUSES.map((s) => (
            <label key={s} className="flex items-center gap-1">
              <input type="checkbox" checked={form.postback_statuses.includes(s)} onChange={() => toggle(s)} /> {s}
            </label>
          ))}
        </div>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
        <span className="text-sm font-medium">Test the saved URL (click ID TEST123)</span>
        <select aria-label="Test status" className={`${inputClass} !w-auto`} value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUSES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <Button variant="secondary" disabled={test.isPending || !saved.postback_url} onClick={() => test.mutate()}>
          {test.isPending ? 'Sending…' : 'Send test'}
        </Button>
      </div>
      {test.data && (
        <div className="mt-2">
          <Notice tone={test.data.ok ? 'ok' : 'warn'}>
            {test.data.ok ? 'Your server answered' : 'Failed:'} {test.data.httpStatus ?? ''} {test.data.error ?? ''}
            <div className="break-all text-xs">{test.data.method} {test.data.url}</div>
            {test.data.response && <div className="break-all text-xs">Response: {test.data.response}</div>}
          </Notice>
        </div>
      )}
    </Card>
  );
}

export default function Postback() {
  const [page, setPage] = useState(1);
  const saved = useQuery({ queryKey: ['portal-postback'], queryFn: () => api('/portal/postback') });
  const log = useQuery({ queryKey: ['portal-postback-log', page], queryFn: () => api(`/portal/postback/log${qs({ page })}`), refetchInterval: 30_000 });

  const columns = [
    { key: 'sent_at', label: 'Time', render: (a) => formatTime(a.sent_at) },
    { key: 'ok', label: 'Result', render: (a) => <StatusBadge status={a.ok ? 'sent' : 'failed'} /> },
    { key: 'http_status', label: 'HTTP', render: (a) => a.http_status ?? a.error ?? '—' },
    { key: 'status', label: 'Status', render: (a) => (a.target_type === 'test' ? `${a.status ?? ''} (test)` : a.status) },
    { key: 'attempt', label: 'Attempt' },
    { key: 'url', label: 'Request', render: (a) => <span className="break-all text-xs">{a.method} {a.url}</span> },
    { key: 'response', label: 'Your response', render: (a) => <span className="break-all text-xs">{a.response ?? ''}</span> },
  ];

  return (
    <div>
      <PageHeader title="Postback" />
      <ErrorBox error={saved.error} />
      {saved.data && <Settings saved={saved.data} />}
      <h2 className="mb-2 font-medium">Postbacks sent to you</h2>
      <ErrorBox error={log.error} />
      <DataTable columns={columns} rows={log.data?.items} empty="Nothing sent yet." />
      <Pagination data={log.data} page={page} setPage={setPage} />
    </div>
  );
}
