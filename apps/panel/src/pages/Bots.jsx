import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { Button, Card, DataTable, ErrorBox, Notice, PageHeader, inputClass } from '../components/ui.jsx';

export default function Bots() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['bots'] });
  const ips = useQuery({ queryKey: ['bots', 'ips'], queryFn: () => api('/bots/ips') });
  const uas = useQuery({ queryKey: ['bots', 'uas'], queryFn: () => api('/bots/user-agents') });
  const settings = useQuery({ queryKey: ['bots', 'settings'], queryFn: () => api('/bots/settings') });
  const [text, setText] = useState('');
  const [pattern, setPattern] = useState('');
  const [result, setResult] = useState(null);
  const bulk = useMutation({ mutationFn: () => api('/bots/ips/bulk', { method: 'POST', body: { text } }), onSuccess: (r) => { setResult(r); setText(''); refresh(); } });
  const addUa = useMutation({ mutationFn: () => api('/bots/user-agents', { method: 'POST', body: { pattern } }), onSuccess: () => { setPattern(''); refresh(); } });
  const delIp = useMutation({ mutationFn: (id) => api(`/bots/ips/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const delUa = useMutation({ mutationFn: (id) => api(`/bots/user-agents/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const setEmpty = useMutation({ mutationFn: (v) => api('/bots/settings', { method: 'PUT', body: { empty_ua_is_bot: v } }), onSuccess: refresh });
  return (
    <div>
      <PageHeader title="Bot lists" />
      <Notice tone="warn">Known crawlers are always detected. These lists add your own. Changes apply within a few seconds. To see bots, use a forced flow with the filter “Is a bot”.</Notice>
      <ErrorBox error={ips.error ?? uas.error ?? bulk.error ?? addUa.error ?? delIp.error ?? delUa.error ?? setEmpty.error} />
      <Card className="mb-4">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={settings.data?.empty_ua_is_bot ?? true} onChange={(e) => setEmpty.mutate(e.target.checked)} /> Treat an empty user agent as a bot
        </label>
      </Card>
      <Card className="mb-4">
        <h2 className="mb-2 font-medium">IP addresses and ranges</h2>
        <textarea aria-label="IPs to add" rows={4} className={inputClass} placeholder={'One per line:\n66.249.64.0/19\n203.0.113.7  # my office'} value={text} onChange={(e) => setText(e.target.value)} />
        <Button className="mt-2" disabled={!text.trim() || bulk.isPending} onClick={() => bulk.mutate()}>Add</Button>
        {result && (
          <p className="mt-2 text-sm">
            Added {result.added}, duplicates {result.duplicates}
            {result.invalid.length > 0 && <span className="text-red-700">, invalid: {result.invalid.map((i) => `line ${i.line} (${i.text})`).join('; ')}</span>}
          </p>
        )}
        <div className="mt-3">
          <DataTable
            rows={ips.data?.items}
            rowKey={(r) => r.id}
            empty="No IPs listed."
            columns={[
              { key: 'range', label: 'Range' },
              { key: 'note', label: 'Note', render: (r) => r.note ?? '' },
              { key: 'x', label: '', render: (r) => <Button variant="danger" onClick={() => delIp.mutate(r.id)}>Remove</Button> },
            ]}
          />
        </div>
      </Card>
      <Card>
        <h2 className="mb-2 font-medium">User agent contains</h2>
        <div className="flex gap-2">
          <input aria-label="Pattern" className={inputClass} placeholder="text found in the user agent" value={pattern} onChange={(e) => setPattern(e.target.value)} />
          <Button disabled={pattern.trim().length < 2 || addUa.isPending} onClick={() => addUa.mutate()}>Add</Button>
        </div>
        <div className="mt-3">
          <DataTable
            rows={uas.data?.items}
            rowKey={(r) => r.id}
            empty="No patterns."
            columns={[
              { key: 'pattern', label: 'Pattern' },
              { key: 'x', label: '', render: (r) => <Button variant="danger" onClick={() => delUa.mutate(r.id)}>Remove</Button> },
            ]}
          />
        </div>
      </Card>
    </div>
  );
}
