// Conversions API settings of one campaign: send leads and sales back to Facebook.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { STATUSES } from '../fields.js';
import { useUser } from './user.js';
import { Button, ErrorBox, Field, Notice, inputClass } from './ui.jsx';

function Form({ campaignId, settings, admin }) {
  const qc = useQueryClient();
  const pixels = useQuery({ queryKey: ['fb', 'pixels'], queryFn: () => api('/fb/pixels'), enabled: admin });
  const [form, setForm] = useState({
    saved_pixel_id: settings.saved_pixel_id ?? '',
    pixel_id: settings.pixel_id ?? '',
    token: '',
    test_code: settings.test_code ?? '',
    event_map: Object.fromEntries(STATUSES.map((s) => [s, settings.event_map[s] ?? ''])),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['capi', campaignId] });
    qc.invalidateQueries({ queryKey: ['campaigns'] });
  };
  const save = useMutation({
    mutationFn: () => api(`/campaigns/${campaignId}/capi`, { method: 'PUT', body: { ...form, saved_pixel_id: form.saved_pixel_id ? Number(form.saved_pixel_id) : null } }),
    onSuccess: () => {
      setForm((f) => ({ ...f, token: '' }));
      refresh();
    },
  });
  const turnOff = useMutation({
    mutationFn: () => api(`/campaigns/${campaignId}/capi`, { method: 'PUT', body: { pixel_id: null, token: null, saved_pixel_id: null, event_map: form.event_map } }),
    onSuccess: () => {
      setForm((f) => ({ ...f, saved_pixel_id: '', pixel_id: '', token: '', test_code: '' }));
      refresh();
    },
  });
  const test = useMutation({ mutationFn: () => api(`/campaigns/${campaignId}/capi/test`, { method: 'POST' }) });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <div>
      <ErrorBox error={save.error ?? turnOff.error ?? test.error} />
      {save.isSuccess && <Notice>Saved.</Notice>}
      <fieldset disabled={!admin} className="grid gap-3 sm:grid-cols-3">
        <Field label="Saved pixel" hint="Pick one entered under Facebook → Saved pixels, or fill the pixel and token below.">
          <select className={inputClass} value={form.saved_pixel_id} onChange={set('saved_pixel_id')}>
            <option value="">Own pixel and token</option>
            {(pixels.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.pixel_id})</option>)}
            {form.saved_pixel_id && !(pixels.data?.items ?? []).some((p) => String(p.id) === String(form.saved_pixel_id)) && (
              <option value={form.saved_pixel_id}>{settings.saved_pixel_name ?? 'Saved pixel'}</option>
            )}
          </select>
        </Field>
        {!form.saved_pixel_id && (
          <>
            <Field label="Pixel ID">
              <input className={inputClass} value={form.pixel_id} onChange={set('pixel_id')} />
            </Field>
            <Field label="Access token" hint={settings.has_token ? 'A token is stored. Leave empty to keep it.' : 'From Events Manager → Settings.'}>
              <input type="password" autoComplete="off" className={inputClass} value={form.token} onChange={set('token')} />
            </Field>
          </>
        )}
        <Field label="Test event code" hint="While set, events only show under Test events. Remove it to go live.">
          <input className={inputClass} value={form.test_code} onChange={set('test_code')} />
        </Field>
        {STATUSES.map((s) => (
          <Field key={s} label={`Event for "${s}"`} hint="Empty = send nothing.">
            <input className={inputClass} value={form.event_map[s]} onChange={(e) => setForm({ ...form, event_map: { ...form.event_map, [s]: e.target.value } })} />
          </Field>
        ))}
      </fieldset>
      {admin ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button disabled={save.isPending} onClick={() => save.mutate()}>Save event settings</Button>
          <Button variant="secondary" disabled={test.isPending || !settings.has_token || !settings.test_code} onClick={() => test.mutate()}>
            {test.isPending ? 'Sending…' : 'Send test event'}
          </Button>
          {settings.has_token && (
            <Button variant="danger" disabled={turnOff.isPending} onClick={() => window.confirm('Stop sending events and remove the token?') && turnOff.mutate()}>
              Turn off
            </Button>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs text-slate-500">Only the admin can change these.</p>
      )}
      {test.data && (
        <Notice tone={test.data.ok ? 'ok' : 'warn'}>
          {test.data.ok ? 'Facebook accepted the test event.' : `Facebook refused it: ${test.data.error}`}
        </Notice>
      )}
    </div>
  );
}

export default function Capi({ campaignId }) {
  const admin = useUser().role === 'admin';
  const q = useQuery({ queryKey: ['capi', campaignId], queryFn: () => api(`/campaigns/${campaignId}/capi`) });
  return (
    <div className="mt-4 border-t border-slate-200 pt-3">
      <h3 className="mb-1 font-medium">Facebook Conversions API (optional)</h3>
      <p className="mb-2 text-xs text-slate-500">Sends conversions of clicks that came with fbclid, up to 7 days after the click.</p>
      <ErrorBox error={q.error} />
      {q.data && <Form campaignId={campaignId} settings={q.data} admin={admin} />}
    </div>
  );
}
