import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { inputClass } from './ui.jsx';

/** Campaign + date range filters shared by the click and conversion logs. */
export default function Filters({ value, onChange, children }) {
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/campaigns') });
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
      <select aria-label="Campaign" className={inputClass} value={value.campaign_id} onChange={set('campaign_id')}>
        <option value="">All campaigns</option>
        {campaigns.data?.items.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <input aria-label="From date" type="date" className={inputClass} value={value.from} onChange={set('from')} />
      <input aria-label="To date" type="date" className={inputClass} value={value.to} onChange={set('to')} />
      {children}
    </div>
  );
}
