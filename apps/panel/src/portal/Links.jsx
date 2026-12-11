import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { Card, CopyButton, ErrorBox, PageHeader } from '../components/ui.jsx';

export default function Links() {
  const q = useQuery({ queryKey: ['portal-links'], queryFn: () => api('/portal/links') });
  return (
    <div>
      <PageHeader title="Your links" />
      <p className="mb-3 text-sm text-slate-600">
        Replace <code>{'{YOUR_CLICK_MACRO}'}</code> with your tracker's click ID macro. Fill the empty parameters if you use them.
      </p>
      <ErrorBox error={q.error} />
      {q.data?.items.length === 0 && <Card>No links yet. Ask your manager.</Card>}
      <div className="space-y-3">
        {q.data?.items.map((l) => (
          <Card key={l.link}>
            <h2 className="mb-1 font-medium">{l.link}</h2>
            <code className="mb-2 block break-all rounded bg-slate-100 p-2 text-xs">{l.template}</code>
            <CopyButton text={l.template} label="Copy link" />
          </Card>
        ))}
      </div>
    </div>
  );
}
