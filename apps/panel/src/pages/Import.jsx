import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiError } from '../api.js';
import { Button, Card, DataTable, ErrorBox, Notice, PageHeader, inputClass } from '../components/ui.jsx';

async function importCsv(csv) {
  const res = await fetch('/api/conversions/import', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'text/csv' }, body: csv });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data;
}

export default function Import() {
  const [csv, setCsv] = useState('subid,status,revenue,currency,tid\n');
  const run = useMutation({ mutationFn: () => importCsv(csv) });
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    if (file) setCsv(await file.text());
  };
  const columns = [
    { key: 'line', label: 'Line' },
    { key: 'subid', label: 'Subid', render: (r) => <code>{r.subid}</code> },
    { key: 'result', label: 'Result', render: (r) => (r.ok ? `OK (${r.outcome})` : <span className="text-red-700">{r.error}</span>) },
  ];
  return (
    <div>
      <PageHeader title="Import conversions (CSV)" />
      <Card className="mb-4">
        <p className="mb-2 text-sm text-slate-600">
          Columns: <code>subid,status,revenue,currency,tid</code> (only subid and status are required). Every line goes through the same rules as a live postback: allowed status changes, payout rules and outgoing postbacks.
        </p>
        <input type="file" accept=".csv,text/csv,text/plain" onChange={onFile} className="mb-2 block text-sm" />
        <textarea aria-label="CSV" className={`${inputClass} h-48 font-mono`} value={csv} onChange={(e) => setCsv(e.target.value)} />
        <div className="mt-2">
          <Button disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? 'Importing…' : 'Import'}</Button>
        </div>
      </Card>
      <ErrorBox error={run.error} />
      {run.data && (
        <>
          <Notice tone={run.data.failed ? 'warn' : 'ok'}>
            {run.data.applied} of {run.data.total} lines applied, {run.data.failed} failed.
          </Notice>
          <DataTable columns={columns} rows={run.data.results} rowKey={(r) => r.line} />
        </>
      )}
    </div>
  );
}
