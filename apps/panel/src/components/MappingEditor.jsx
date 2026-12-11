import { FIELDS } from '../fields.js';
import { Button, inputClass } from './ui.jsx';

/** Rows of "URL parameter → field". value: [{param, field}] */
export default function MappingEditor({ value, onChange }) {
  const set = (i, patch) => onChange(value.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {value.map((row, i) => (
        <div key={i} className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2">
          <input
            aria-label="URL parameter"
            className={inputClass}
            placeholder="click_id"
            value={row.param}
            onChange={(e) => set(i, { param: e.target.value })}
          />
          <span className="text-slate-500">→</span>
          <select aria-label="Field" className={inputClass} value={row.field} onChange={(e) => set(i, { field: e.target.value })}>
            {FIELDS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          <Button variant="secondary" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ✕
          </Button>
        </div>
      ))}
      <Button variant="secondary" onClick={() => onChange([...value, { param: '', field: 'external_id' }])}>
        Add mapping
      </Button>
    </div>
  );
}
