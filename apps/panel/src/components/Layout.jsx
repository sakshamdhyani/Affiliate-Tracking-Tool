import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';

// [path, label, who sees it: 'all' = admins and media buyers]
const LINKS = [
  ['/dashboard', 'Dashboard', 'all'],
  ['/report', 'Reports', 'all'],
  ['/campaigns', 'Campaigns', 'all'],
  ['/offers', 'Offers', 'all'],
  ['/landings', 'Landings', 'all'],
  ['/monitors', 'Page monitors', 'all'],
  ['/bots', 'Bot lists', 'admin'],
  ['/sources', 'Sources', 'all'],
  ['/payout-rules', 'Payout rules', 'all'],
  ['/clicks', 'Click log', 'all'],
  ['/conversions', 'Conversions', 'all'],
  ['/import', 'Import CSV', 'admin'],
  ['/postbacks', 'Incoming postbacks', 'all'],
  ['/postbacks-out', 'Outgoing postbacks', 'all'],
  ['/facebook', 'Facebook', 'all'],
  ['/capi', 'Facebook events', 'all'],
  ['/domains', 'Domains', 'admin'],
  ['/statuses', 'Statuses', 'admin'],
  ['/users', 'Users', 'admin'],
  ['/alerts', 'Alerts', 'admin'],
  ['/audit', 'Audit log', 'admin'],
  ['/settings', 'Settings', 'admin'],
  ['/account', 'My password', 'buyer'],
];

export default function Layout({ user, children }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      qc.invalidateQueries({ queryKey: ['me'] }); // refetch → 401 → login screen
    },
  });

  const linkClass = ({ isActive }) =>
    `block rounded-md px-3 py-2 text-sm font-medium ${
      isActive ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-200'
    }`;

  return (
    <div className="min-h-screen md:flex">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:hidden">
        <span className="font-semibold">Tracker</span>
        <button
          className="rounded-md border border-slate-300 px-3 py-1 text-sm"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          Menu
        </button>
      </header>

      <nav
        className={`${open ? 'block' : 'hidden'} border-b border-slate-200 bg-slate-100 p-3 md:block md:min-h-screen md:w-56 md:shrink-0 md:border-b-0 md:border-r`}
      >
        <div className="mb-4 hidden px-3 text-lg font-semibold md:block">Tracker</div>
        <ul className="space-y-1">
          {LINKS.filter(([, , who]) => who === 'all' || who === user.role).map(([to, label]) => (
            <li key={to}>
              <NavLink to={to} className={linkClass} onClick={() => setOpen(false)}>
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="mt-6 border-t border-slate-200 px-3 pt-3 text-xs text-slate-500">
          <div className="truncate">{user.email}</div>
          <button className="mt-1 text-slate-700 underline" onClick={() => logout.mutate()}>
            Log out
          </button>
        </div>
      </nav>

      <main className="min-w-0 flex-1 p-4 md:p-6">{children}</main>
    </div>
  );
}
