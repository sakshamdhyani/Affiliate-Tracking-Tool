// Flows of one campaign: list, reorder (up/down), create/edit with filters and targets, simulator.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { FILTER_DEFS } from '../fields.js';
import { Button, Card, ErrorBox, Field, StatusBadge, inputClass } from './ui.jsx';

const lines = (v) => (v ?? []).join('\n');
const splitLines = (t) => t.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean);

function FilterRow({ f, onChange, onRemove }) {
  const def = FILTER_DEFS[f.type];
  const set = (patch) => onChange({ ...f, ...patch });
  return (
    <div className="rounded border border-slate-200 p-2">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Filter type" className={`${inputClass} !w-auto`} value={f.type} onChange={(e) => onChange({ type: e.target.value, mode: f.mode })}>
          {Object.entries(FILTER_DEFS).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}
        </select>
        {def.kind !== 'limit' && def.kind !== 'schedule' && def.kind !== 'dates' && (
          <select aria-label="Is or is not" className={`${inputClass} !w-auto`} value={f.mode ?? 'is'} onChange={(e) => set({ mode: e.target.value })}>
            <option value="is">is</option>
            <option value="is_not">is not</option>
          </select>
        )}
        <Button variant="danger" onClick={onRemove}>Remove</Button>
      </div>
      {def.kind === 'values' && (
        <div className="mt-2">
          <textarea aria-label="Values" rows={2} className={inputClass} placeholder={def.hint ?? 'One value per line'} value={lines(f.values)} onChange={(e) => set({ values: splitLines(e.target.value) })} />
          {def.versions && (
            <div className="mt-1 flex gap-2">
              <input aria-label="Min version" className={inputClass} placeholder="Min version" value={f.min_version ?? ''} onChange={(e) => set({ min_version: e.target.value || undefined })} />
              <input aria-label="Max version" className={inputClass} placeholder="Max version" value={f.max_version ?? ''} onChange={(e) => set({ max_version: e.target.value || undefined })} />
            </div>
          )}
        </div>
      )}
      {def.kind === 'param' && (
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <input aria-label="Name" className={inputClass} placeholder={def.sub ? 'sub_id_1' : 'parameter name'} value={f.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
          <select aria-label="Operator" className={inputClass} value={f.op ?? ''} onChange={(e) => set({ op: e.target.value || undefined })}>
            <option value="">Choose…</option>
            <option value="equals">equals</option>
            <option value="contains">contains</option>
            <option value="empty">is empty</option>
          </select>
          {f.op !== 'empty' && <textarea aria-label="Values" rows={1} className={inputClass} placeholder="Values" value={lines(f.values)} onChange={(e) => set({ values: splitLines(e.target.value) })} />}
        </div>
      )}
      {def.kind === 'schedule' && (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => (
            <label key={d} className="flex items-center gap-1">
              <input type="checkbox" checked={(f.days ?? [0, 1, 2, 3, 4, 5, 6]).includes(i)} onChange={(e) => {
                const cur = f.days ?? [0, 1, 2, 3, 4, 5, 6];
                set({ days: e.target.checked ? [...cur, i].sort() : cur.filter((x) => x !== i) });
              }} /> {d}
            </label>
          ))}
          <input aria-label="From time" type="time" className={`${inputClass} !w-auto`} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} />
          <input aria-label="To time" type="time" className={`${inputClass} !w-auto`} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} />
        </div>
      )}
      {def.kind === 'dates' && (
        <div className="mt-2 flex gap-2">
          <input aria-label="From date" type="date" className={inputClass} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} />
          <input aria-label="To date" type="date" className={inputClass} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} />
        </div>
      )}
      {def.kind === 'limit' && (
        <div className="mt-2 flex gap-2">
          <input aria-label="Max clicks" type="number" min="1" className={inputClass} placeholder="Max clicks" value={f.max ?? ''} onChange={(e) => set({ max: Number(e.target.value) || undefined })} />
          <select aria-label="Period" className={inputClass} value={f.period ?? ''} onChange={(e) => set({ period: e.target.value || undefined })}>
            <option value="">Period…</option>
            <option value="hour">per hour</option>
            <option value="day">per day</option>
            <option value="total">in total</option>
          </select>
        </div>
      )}
    </div>
  );
}

const toForm = (f, campaignId) => f ? {
  ...f,
  redirect_url: f.redirect_url ?? '',
  action: f.action ?? { type: '404' },
  targets: f.targets.map((t) => ({ landing_id: t.landing?.id ?? null, offer_id: t.offer?.id ?? null, weight: t.weight })),
} : { name: '', type: 'regular', weight: 100, match_all: true, filters: [], schema: 'targets', targets: [], redirect_url: '', action: { type: '404' }, active: true, campaignId };

function FlowForm({ campaignId, initial, landings, offers, otherCampaigns, hasDefault, onDone }) {
  const qc = useQueryClient();
  const [f, setF] = useState(toForm(initial, campaignId));
  const set = (patch) => setF({ ...f, ...patch });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, redirect_url: f.schema === 'redirect' ? f.redirect_url : null, action: f.schema === 'action' ? f.action : null };
      delete body.campaignId;
      for (const k of ['id', 'campaign_id']) delete body[k];
      return initial ? api(`/flows/${initial.id}`, { method: 'PUT', body }) : api(`/campaigns/${campaignId}/flows`, { method: 'POST', body });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['flows', campaignId] }); onDone(); },
  });
  const setTarget = (i, patch) => set({ targets: f.targets.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const addTarget = (v) => {
    const [kind, id] = v.split(':');
    set({ targets: [...f.targets, { landing_id: kind === 'l' ? Number(id) : null, offer_id: kind === 'o' ? Number(id) : null, weight: 100 }] });
  };
  const label = (t) => (t.landing_id ? `Landing: ${landings.find((l) => l.id === t.landing_id)?.name}` : `Offer: ${offers.find((o) => o.id === t.offer_id)?.name}`);

  return (
    <Card className="mb-3 border-slate-400">
      <h3 className="mb-2 font-medium">{initial ? `Edit flow “${initial.name}”` : 'New flow'}</h3>
      <ErrorBox error={save.error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name"><input className={inputClass} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Type" hint="Forced is checked first, then regular, then the default flow.">
          <select className={inputClass} value={f.type} onChange={(e) => set({ type: e.target.value })}>
            <option value="forced">Forced (e.g. bots)</option>
            <option value="regular">Regular</option>
            {(!hasDefault || f.type === 'default') && <option value="default">Default (catches the rest)</option>}
          </select>
        </Field>
        <Field label="Weight" hint="Used when the campaign rotation is by weight.">
          <input type="number" min="0" className={inputClass} value={f.weight} onChange={(e) => set({ weight: Number(e.target.value) })} />
        </Field>
      </div>
      {f.type !== 'default' && (
        <div className="mt-3">
          <div className="mb-1 flex flex-wrap items-center gap-3 text-sm">
            <b>Filters</b>
            <select aria-label="Match mode" className={`${inputClass} !w-auto`} value={f.match_all ? 'all' : 'any'} onChange={(e) => set({ match_all: e.target.value === 'all' })}>
              <option value="all">All must match</option>
              <option value="any">Any may match</option>
            </select>
            <Button variant="secondary" onClick={() => set({ filters: [...f.filters, { type: 'country', mode: 'is', values: [] }] })}>Add filter</Button>
          </div>
          <div className="space-y-2">
            {f.filters.map((flt, i) => (
              <FilterRow key={i} f={flt} onChange={(n) => set({ filters: f.filters.map((x, j) => (j === i ? n : x)) })} onRemove={() => set({ filters: f.filters.filter((_, j) => j !== i) })} />
            ))}
            {!f.filters.length && <p className="text-xs text-slate-500">No filters: every visitor matches.</p>}
          </div>
        </div>
      )}
      <div className="mt-3">
        <Field label="Then">
          <select className={inputClass} value={f.schema} onChange={(e) => set({ schema: e.target.value })}>
            <option value="targets">Show landings / offers</option>
            <option value="redirect">Redirect to a URL</option>
            <option value="action">Do an action</option>
          </select>
        </Field>
        {f.schema === 'targets' && (
          <div className="mt-2 space-y-2">
            {f.targets.map((t, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="flex-1">{label(t)}</span>
                <input aria-label="Target weight" type="number" min="0" className={`${inputClass} !w-24`} value={t.weight} onChange={(e) => setTarget(i, { weight: Number(e.target.value) })} />
                <Button variant="danger" onClick={() => set({ targets: f.targets.filter((_, j) => j !== i) })}>×</Button>
              </div>
            ))}
            <select aria-label="Add target" className={inputClass} value="" onChange={(e) => e.target.value && addTarget(e.target.value)}>
              <option value="">Add landing or offer…</option>
              {landings.map((l) => <option key={`l${l.id}`} value={`l:${l.id}`}>Landing: {l.name}</option>)}
              {offers.map((o) => <option key={`o${o.id}`} value={`o:${o.id}`}>Offer: {o.name}</option>)}
            </select>
          </div>
        )}
        {f.schema === 'redirect' && (
          <input aria-label="Redirect URL" className={`${inputClass} mt-2`} placeholder="https://example.com/?s={subid}" value={f.redirect_url} onChange={(e) => set({ redirect_url: e.target.value })} />
        )}
        {f.schema === 'action' && (
          <div className="mt-2 space-y-2">
            <select aria-label="Action" className={inputClass} value={f.action.type} onChange={(e) => set({ action: { type: e.target.value } })}>
              <option value="404">Show 404</option>
              <option value="text">Show text</option>
              <option value="html">Show HTML</option>
              <option value="campaign">Send to another campaign</option>
            </select>
            {f.action.type === 'text' && <textarea aria-label="Text" rows={3} className={inputClass} value={f.action.text ?? ''} onChange={(e) => set({ action: { ...f.action, text: e.target.value } })} />}
            {f.action.type === 'html' && <textarea aria-label="HTML" rows={5} className={`${inputClass} font-mono`} value={f.action.html ?? ''} onChange={(e) => set({ action: { ...f.action, html: e.target.value } })} />}
            {f.action.type === 'campaign' && (
              <select aria-label="Campaign" className={inputClass} value={f.action.campaign_id ?? ''} onChange={(e) => set({ action: { type: 'campaign', campaign_id: Number(e.target.value) } })}>
                <option value="">Choose a campaign…</option>
                {otherCampaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </div>
        )}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} /> Active</label>
        <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save flow'}</Button>
        <Button variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </Card>
  );
}

const PRESETS = {
  'Android Chrome': 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'iPhone Safari': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  'Windows Chrome': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  facebookexternalhit: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
};

function Simulator({ campaignId }) {
  const [s, setS] = useState({ ip: '', user_agent: PRESETS['Android Chrome'], language: 'en-IN', country: '', isp: '', referrer: '', params: '' });
  const run = useMutation({
    mutationFn: () => {
      const params = Object.fromEntries(new URLSearchParams(s.params));
      const body = { ip: s.ip, user_agent: s.user_agent, language: s.language, referrer: s.referrer, params };
      if (s.country) body.country = s.country;
      if (s.isp) body.isp = s.isp;
      return api(`/campaigns/${campaignId}/simulate`, { method: 'POST', body });
    },
  });
  const set = (k) => (e) => setS({ ...s, [k]: e.target.value });
  const r = run.data;
  return (
    <Card className="mt-4">
      <h3 className="mb-1 font-medium">Traffic simulator</h3>
      <p className="mb-2 text-xs text-slate-500">Shows which flow a visitor would get. Nothing is recorded and no counters move.</p>
      <ErrorBox error={run.error} />
      <div className="mb-2 flex flex-wrap gap-2">
        {Object.entries(PRESETS).map(([name, ua]) => <Button key={name} variant="secondary" onClick={() => setS({ ...s, user_agent: ua })}>{name}</Button>)}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <input aria-label="IP" className={inputClass} placeholder="IP address" value={s.ip} onChange={set('ip')} />
        <input aria-label="Country override" className={inputClass} placeholder="Country override (IN)" maxLength={2} value={s.country} onChange={set('country')} />
        <input aria-label="ISP override" className={inputClass} placeholder="ISP override" value={s.isp} onChange={set('isp')} />
        <input aria-label="Language" className={inputClass} placeholder="Accept-Language" value={s.language} onChange={set('language')} />
        <input aria-label="Referrer" className={inputClass} placeholder="Referrer" value={s.referrer} onChange={set('referrer')} />
        <input aria-label="Parameters" className={inputClass} placeholder="utm_source=fb&aff_sub=x" value={s.params} onChange={set('params')} />
      </div>
      <textarea aria-label="User agent" rows={2} className={`${inputClass} mt-2`} value={s.user_agent} onChange={set('user_agent')} />
      <Button className="mt-2" disabled={run.isPending} onClick={() => run.mutate()}>Simulate</Button>
      {r && (
        <div className="mt-3 text-sm" data-testid="sim-result">
          <p>
            Visitor: {r.visitor.country ?? '—'} · {r.visitor.device_type} · {r.visitor.os ?? '—'} · {r.visitor.browser ?? '—'}
            {r.visitor.is_bot && <> · <StatusBadge status="error" /> bot ({r.visitor.bot_reason})</>}
          </p>
          <p className="mt-1">
            <b>Result:</b> {r.result.kind}{r.result.flow && <> via flow “{r.result.flow.name}”</>} ({r.result.reason})
            {r.result.landing && <> → landing {r.result.landing.name}</>}{r.result.offer && <> → offer {r.result.offer.name}</>}
            {r.result.url && <> → {r.result.url}</>}
          </p>
          {r.trace.map((step, i) => (
            <div key={i} className="mt-2 rounded border border-slate-200 p-2 text-xs">
              <div className="font-medium">Campaign {step.campaign ?? step.campaign_id}</div>
              {(step.flows ?? []).map((fl) => (
                <div key={fl.flow_id ?? fl.name} className={fl.matched ? 'text-green-700' : 'text-slate-600'}>
                  {fl.matched ? '✔' : '✘'} {fl.name} ({fl.type})
                  {fl.filters?.map((x, j) => <span key={j} className="ml-2">[{x.type}: {x.matched ? 'match' : 'no'}]</span>)}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function FlowEditor({ campaign }) {
  const qc = useQueryClient();
  const id = campaign.id;
  const key = ['flows', id];
  const flows = useQuery({ queryKey: key, queryFn: () => api(`/campaigns/${id}/flows`) });
  const landings = useQuery({ queryKey: ['landings'], queryFn: () => api('/landings') });
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api('/offers') });
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const [editing, setEditing] = useState(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const remove = useMutation({ mutationFn: (fid) => api(`/flows/${fid}`, { method: 'DELETE' }), onSuccess: refresh });
  const reorder = useMutation({ mutationFn: (ids) => api(`/campaigns/${id}/flows/order`, { method: 'PUT', body: { ids } }), onSuccess: refresh });
  const items = flows.data?.items ?? [];
  const ready = flows.data && landings.data && offers.data && campaigns.data;

  const move = (flow, dir) => {
    const same = items.filter((x) => x.type === flow.type);
    const i = same.findIndex((x) => x.id === flow.id);
    const j = i + dir;
    if (j < 0 || j >= same.length) return;
    const ids = same.map((x) => x.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorder.mutate(items.filter((x) => x.type !== flow.type).map((x) => x.id).concat(ids));
  };
  const describe = (f) => {
    if (f.schema === 'redirect') return `→ ${f.redirect_url}`;
    if (f.schema === 'action') return `→ action: ${f.action?.type}`;
    return `→ ${f.targets.map((t) => `${t.landing ? 'LP' : 'Offer'} ${(t.landing ?? t.offer).name} (${t.weight})`).join(', ')}`;
  };

  return (
    <div className="mt-4 border-t border-slate-200 pt-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="font-medium">Flows</h3>
        <Button variant="secondary" disabled={!ready} onClick={() => setEditing('new')}>Add flow</Button>
      </div>
      <ErrorBox error={flows.error ?? remove.error ?? reorder.error} />
      {editing && ready && (
        <FlowForm
          key={editing === 'new' ? 'new' : editing.id}
          campaignId={id}
          initial={editing === 'new' ? null : editing}
          landings={landings.data.items}
          offers={offers.data.items}
          otherCampaigns={campaigns.data.items.filter((c) => c.id !== id)}
          hasDefault={items.some((f) => f.type === 'default')}
          onDone={() => setEditing(null)}
        />
      )}
      <ul className="space-y-1 text-sm">
        {items.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1">
            <span className="min-w-0 break-words">
              <span className="mr-2 rounded bg-slate-100 px-1 text-xs uppercase">{f.type}</span>
              <b>{f.name}</b> {!f.active && <StatusBadge status="paused" />}
              <span className="ml-2 text-slate-500">{f.type === 'default' ? 'everything else' : `${f.filters.length} filter(s), ${f.match_all ? 'all' : 'any'}`} {describe(f)}</span>
            </span>
            <span className="flex gap-1">
              {f.type !== 'default' && <>
                <Button variant="secondary" aria-label="Move up" onClick={() => move(f, -1)}>↑</Button>
                <Button variant="secondary" aria-label="Move down" onClick={() => move(f, 1)}>↓</Button>
              </>}
              <Button variant="secondary" onClick={() => setEditing(f)}>Edit</Button>
              <Button variant="danger" onClick={() => window.confirm(`Delete flow “${f.name}”?`) && remove.mutate(f.id)}>Delete</Button>
            </span>
          </li>
        ))}
        {flows.data && !items.length && <li className="text-slate-500">No flows: every click gets a 404. Add a default flow.</li>}
      </ul>
      <Simulator campaignId={id} />
    </div>
  );
}
