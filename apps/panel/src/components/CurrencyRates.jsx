import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { today } from '../format.js';
import { Button, Card, DataTable, ErrorBox, Notice, inputClass } from './ui.jsx';

/** Exchange rates typed in by the admin; each applies from its date until a newer one. */
export default function CurrencyRates() {
  const qc = useQueryClient();
  const rates = useQuery({ queryKey: ['currency-rates'], queryFn: () => api('/currency-rates') });
  const [form, setForm] = useState({ date: today(), currency: 'USD', rate: '' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['currency-rates'] });
  const save = useMutation({
    mutationFn: () => api('/currency-rates', { method: 'PUT', body: { date: form.date, currency: form.currency, rate_to_inr: Number(form.rate) } }),
    onSuccess: () => {
      setForm({ ...form, rate: '' });
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (r) => api(`/currency-rates/${r.date}/${r.currency}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  return (
    <Card>
      <h2 className="mb-1 font-medium">Exchange rates to INR</h2>
      <p className="mb-3 text-sm text-slate-600">
        A rate applies from its date until the next one. Saving a rate converts the conversions it covers again.
      </p>
      {rates.data?.missing.map((m) => (
        <Notice key={m.currency} tone="warn">
          {m.conversions} amount(s) in {m.currency} have no rate and count as 0 in reports. Add a rate dated {m.since} or earlier.
        </Notice>
      ))}
      <ErrorBox error={save.error ?? remove.error ?? rates.error} />
      <form
        className="mb-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <input aria-label="Rate date" type="date" required className={`${inputClass} sm:!w-40`} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <input aria-label="Currency" required className={`${inputClass} sm:!w-24`} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
        <input aria-label="INR for 1 unit" type="number" step="any" min="0" required placeholder="INR for 1" className={`${inputClass} sm:!w-32`} value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} />
        <Button type="submit" disabled={save.isPending}>
          Save rate
        </Button>
      </form>
      <DataTable
        columns={[
          { key: 'date', label: 'From date' },
          { key: 'currency', label: 'Currency' },
          { key: 'rate_to_inr', label: 'INR' },
          {
            key: 'actions',
            label: '',
            render: (r) => (
              <Button variant="danger" onClick={() => window.confirm(`Delete the ${r.currency} rate of ${r.date}?`) && remove.mutate(r)}>
                Delete
              </Button>
            ),
          },
        ]}
        rows={rates.data?.items}
        rowKey={(r) => `${r.date}-${r.currency}`}
        empty="No rates yet. INR amounts need none."
      />
    </Card>
  );
}
