// A list with stats of a period (release plan v1.5): period, search, sort, column picker, totals row, paging, CSV.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { num, rupees, today } from '../format.js';
import { PERIODS, mergeStats, periodRange, sortRows, toCsv, totalsOf } from '../lib/stats.js';
import { Button, ErrorBox, inputClass } from './ui.jsx';
import { useUser } from './user.js';

const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(2)}%`);
const money = (v) => (v === null || v === undefined ? '—' : rupees(v));
const count = (v) => num(v);

// [key, label, format, is money (hidden from people who may not see revenue/cost)]
export const STAT_COLUMNS = [
  ['clicks', 'Clicks', count],
  ['unique_clicks', 'UC', count],
  ['lp_clicks', 'LP clicks', count, false, 'landing'],
  ['lp_ctr', 'LP CTR', pct, false, 'landing'],
  ['conversions', 'Conv.', count],
  ['cr', 'CR', pct],
  ['revenue_confirmed_inr', 'Revenue', money, true],
  ['cost_inr', 'Cost', money, true],
  ['profit_inr', 'Profit/Loss', money, true],
  ['roi', 'ROI', pct, true],
  ['cpa', 'CPA', money, true],
  ['cpl', 'CPL', money, true],
  ['epc', 'EPC', money, true],
  ['cpc', 'CPC', money, true],
];
const DEFAULT_ON = ['clicks', 'unique_clicks', 'conversions', 'cr', 'revenue_confirmed_inr', 'cost_inr', 'profit_inr', 'roi'];
const SIZES = [50, 100, 250];

function useSaved(key, fallback) {
  const [value, set] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  });
  return [value, (v) => { set(v); try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }];
}

/**
 * columns: the list's own columns (the last one may be the 'actions' column, kept at the end).
 * groupBy: the report field that matches the rows' id; kind 'landing' also shows LP columns.
 */
export default function StatsTable({ name, columns, rows, groupBy, kind, rowKey, empty, toolbar }) {
  const qc = useQueryClient();
  const admin = useUser()?.role === 'admin';
  const [group, setGroup] = useState('');
  const [period, setPeriod] = useState('today');
  const [custom, setCustom] = useState({ from: today(), to: today() });
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: null, dir: 'desc' });
  const [size, setSize] = useState(50);
  const [page, setPage] = useState(1);
  const [picking, setPicking] = useState(false);
  const [on, setOn] = useSaved(`cols:${name}`, DEFAULT_ON);

  const range = periodRange(period, today(), custom);
  const stats = useQuery({
    queryKey: ['stats', groupBy, range.from, range.to],
    queryFn: () => api('/reports/query', { method: 'POST', body: { ...range, group_by: [groupBy] } }),
  });

  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api('/groups') });
  const groupOf = new Map((groups.data?.items ?? []).filter((g) => g.entity === kind).map((g) => [g.entity_id, g.name]));
  const groupNames = [...new Set(groupOf.values())].sort();
  const setGroupName = useMutation({
    mutationFn: ({ id, value }) => api(`/groups/${kind}/${id}`, { method: 'PUT', body: { name: value } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['groups'] }),
  });
  const available = STAT_COLUMNS.filter(([, , , , only]) => !only || only === kind);
  // The server leaves out what this person may not see (revenue, profit, ROI, EPC for buyers without the switch).
  const allowed = (k) => !stats.data || k in stats.data.totals || k === 'cpc' || k === 'lp_ctr';
  const shown = available.filter(([k]) => on.includes(k) && allowed(k));
  const own = columns.filter((c) => c.key !== 'actions');
  const actions = columns.find((c) => c.key === 'actions');

  const merged = useMemo(
    () => (rows && stats.data ? mergeStats(rows, stats.data.items, stats.data.totals).map((r) => ({ ...r, group: groupOf.get(r.id) ?? '' })) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, stats.data, groups.data],
  );
  const q = search.trim().toLowerCase();
  const filtered = merged ? merged.filter((r) => (!group || r.group === group) && (!q || String(r.name ?? '').toLowerCase().includes(q) || String(r.id) === q)) : [];
  const sorted = sort.key ? sortRows(filtered, sort.key, sort.dir) : filtered;
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const at = Math.min(page, pages);
  const visible = sorted.slice((at - 1) * size, at * size);
  const totals = totalsOf(filtered);

  const head = (key, label) => (
    <th key={key} className="cursor-pointer select-none whitespace-nowrap px-3 py-2 font-medium" onClick={() => { setPage(1); setSort(sort.key === key && sort.dir === 'desc' ? { key, dir: 'asc' } : { key, dir: 'desc' }); }}>
      {label}{sort.key === key ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''}
    </th>
  );

  function exportCsv() {
    const cols = [{ key: 'id', label: 'ID' }, { key: 'name', label: 'Name' }, ...shown.map(([key, label]) => ({ key, label }))];
    const url = URL.createObjectURL(new Blob([toCsv(cols, sorted)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}-${range.from}-${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select aria-label="Period" className={`${inputClass} !w-40`} value={period} onChange={(e) => { setPeriod(e.target.value); setPage(1); }}>
          {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {period === 'custom' && (
          <>
            <input aria-label="From" type="date" className={`${inputClass} !w-40`} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <input aria-label="To" type="date" className={`${inputClass} !w-40`} value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
        <input aria-label="Search" placeholder="Search name or ID" className={`${inputClass} !w-52`} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {groupNames.length > 0 && (
          <select aria-label="Group" className={`${inputClass} !w-40`} value={group} onChange={(e) => { setGroup(e.target.value); setPage(1); }}>
            <option value="">All groups</option>
            {groupNames.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        )}
        <div className="relative">
          <Button variant="secondary" onClick={() => setPicking(!picking)}>Columns</Button>
          {picking && (
            <div className="absolute left-0 top-full z-20 mt-1 w-44 rounded-md border border-slate-300 bg-white p-2 shadow-lg">
              {available.filter(([k]) => allowed(k)).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2 py-0.5 text-sm">
                  <input type="checkbox" checked={on.includes(k)} onChange={(e) => setOn(e.target.checked ? [...on, k] : on.filter((x) => x !== k))} /> {l}
                </label>
              ))}
            </div>
          )}
        </div>
        <Button variant="secondary" onClick={exportCsv} disabled={!merged}>Export CSV</Button>
        {toolbar}
        <span className="ml-auto text-xs text-slate-500">{range.from === range.to ? range.from : `${range.from} → ${range.to}`}</span>
      </div>
      <ErrorBox error={stats.error} />
      {!merged ? <div className="text-slate-500">Loading…</div> : !rows.length ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{empty}</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-100 text-xs uppercase tracking-wide text-slate-600">
              <tr>
                {own.map((c) => head(c.key, c.label))}
                {head('group', 'Group')}
                {shown.map(([k, l]) => head(k, l))}
                {actions && <th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((r, i) => (
                <tr key={rowKey(r, i)} className="align-top">
                  {own.map((c) => <td key={c.key} className="px-3 py-2">{c.render ? c.render(r) : r[c.key]}</td>)}
                  <td className="px-3 py-2 text-xs">
                    {admin ? (
                      <button type="button" className="text-left underline decoration-dotted" title="Set the group" onClick={() => { const v = window.prompt('Group (empty removes it)', r.group); if (v !== null) setGroupName.mutate({ id: r.id, value: v.trim() }); }}>{r.group || '+'}</button>
                    ) : (r.group || '')}
                  </td>
                  {shown.map(([k, , f]) => <td key={k} className="whitespace-nowrap px-3 py-2 tabular-nums">{f(r[k])}</td>)}
                  {actions && <td className="px-3 py-2">{actions.render(r)}</td>}
                </tr>
              ))}
              <tr className="bg-slate-100 font-medium">
                <td className="px-3 py-2" colSpan={own.length + 1}>Total ({filtered.length})</td>
                {shown.map(([k, , f]) => <td key={k} className="whitespace-nowrap px-3 py-2 tabular-nums">{f(totals[k] ?? null)}</td>)}
                {actions && <td />}
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {merged && sorted.length > SIZES[0] && (
        <div className="mt-3 flex items-center justify-between text-sm">
          <Button variant="secondary" disabled={at <= 1} onClick={() => setPage(at - 1)}>← Prev</Button>
          <span className="text-slate-500">Page {at} of {pages} ·{' '}
            <select aria-label="Rows per page" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
              {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select> per page</span>
          <Button variant="secondary" disabled={at >= pages} onClick={() => setPage(at + 1)}>Next →</Button>
        </div>
      )}
    </div>
  );
}
