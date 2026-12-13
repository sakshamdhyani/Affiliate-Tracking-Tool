// Small shared UI pieces: page header, field, buttons, error box, pagination, copy button.
import { useState } from 'react';

export function PageHeader({ title, children }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-xl font-semibold">{title}</h1>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export const inputClass =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none';

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function Button({ variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-[#4caf50] text-[#fff] hover:bg-[#43a047] disabled:bg-[#2f5a31] disabled:text-[#9bb89c]',
    secondary: 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 disabled:text-slate-400',
    danger: 'border border-red-300 bg-white text-red-700 hover:bg-red-50 disabled:text-red-300',
  };
  return (
    <button
      type="button"
      className={`rounded-md px-3 py-2 text-sm font-medium ${styles[variant]} ${className}`}
      {...props}
    />
  );
}

export function ErrorBox({ error }) {
  if (!error) return null;
  return (
    <div role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      {error.message ?? String(error)}
    </div>
  );
}

export function Notice({ children, tone = 'ok' }) {
  const tones = {
    ok: 'border-green-200 bg-green-50 text-green-800',
    warn: 'border-amber-200 bg-amber-50 text-amber-900',
  };
  return <div className={`mb-3 rounded-md border px-3 py-2 text-sm ${tones[tone]}`}>{children}</div>;
}

export function Card({ children, className = '' }) {
  return <div className={`rounded-lg border border-slate-200 bg-white p-4 shadow-sm ${className}`}>{children}</div>;
}

export function Pagination({ data, page, setPage }) {
  if (!data || (page === 1 && !data.hasMore)) return null;
  return (
    <div className="mt-3 flex items-center justify-between text-sm">
      <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
        ← Newer
      </Button>
      <span className="text-slate-500">Page {page}</span>
      <Button variant="secondary" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>
        Older →
      </Button>
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API needs https; fall back for plain http during local development.
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  }
  return (
    <Button variant="secondary" onClick={copy}>
      {done ? 'Copied' : label}
    </Button>
  );
}

/** Table that turns into stacked cards on phones. columns: [{key,label,render?}] */
export function DataTable({ columns, rows, empty = 'Nothing here yet.', rowKey = (r, i) => i }) {
  if (!rows?.length) return <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{empty}</div>;
  return (
    <div className="overflow-x-auto rounded-lg sm:border sm:border-slate-200 sm:bg-white">
      <table className="stack w-full text-left text-sm">
        <thead className="bg-slate-100 text-xs uppercase tracking-wide text-slate-600">
          <tr>
            {columns.map((c) => (
              <th key={c.key} className="px-3 py-2 font-medium">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)} className="align-top">
              {columns.map((c) => (
                <td key={c.key} data-label={c.label} className={`px-3 py-2 ${c.className ?? ''}`}>
                  {c.render ? c.render(row) : row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StatusBadge({ status }) {
  const colors = {
    lead: 'bg-blue-100 text-blue-800',
    sale: 'bg-green-100 text-green-800',
    rejected: 'bg-amber-100 text-amber-800',
    trash: 'bg-slate-200 text-slate-700',
    sent: 'bg-green-100 text-green-800',
    pending: 'bg-amber-100 text-amber-800',
    failed: 'bg-red-100 text-red-800',
    active: 'bg-green-100 text-green-800',
    paused: 'bg-slate-200 text-slate-700',
    archived: 'bg-slate-200 text-slate-500',
    error: 'bg-red-100 text-red-800',
    created: 'bg-green-100 text-green-800',
    updated: 'bg-blue-100 text-blue-800',
    duplicate: 'bg-slate-200 text-slate-700',
    'SSL active': 'bg-green-100 text-green-800',
    'Waiting for DNS': 'bg-amber-100 text-amber-800',
    Error: 'bg-red-100 text-red-800',
    up: 'bg-green-100 text-green-800',
    down: 'bg-red-100 text-red-800',
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${colors[status] ?? 'bg-slate-100 text-slate-700'}`}>
      {status}
    </span>
  );
}
