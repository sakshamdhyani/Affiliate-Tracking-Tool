// The affiliate portal: its own layout, made for phones first.
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import Account from '../pages/Account.jsx';
import Conversions from './Conversions.jsx';
import Links from './Links.jsx';
import Overview from './Overview.jsx';
import Postback from './Postback.jsx';
import Rates from './Rates.jsx';
import Stats from './Stats.jsx';

const SCREENS = [
  ['overview', 'Overview', Overview],
  ['stats', 'Stats', Stats],
  ['conversions', 'Conversions', Conversions],
  ['links', 'Links', Links],
  ['rates', 'Rates', Rates],
  ['postback', 'Postback', Postback],
  ['account', 'Account', Account],
];

export default function PortalApp({ user }) {
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <span className="font-semibold">Affiliate portal</span>
          <span className="flex min-w-0 items-center gap-3 text-xs text-slate-500">
            <span className="truncate">{user.email}</span>
            <button type="button" className="shrink-0 text-slate-700 underline" onClick={() => logout.mutate()}>
              Log out
            </button>
          </span>
        </div>
        <nav className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-3 pb-2">
          {SCREENS.map(([path, label]) => (
            <NavLink
              key={path}
              to={`/portal/${path}`}
              className={({ isActive }) =>
                `shrink-0 rounded-md px-3 py-2 text-sm font-medium ${isActive ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-200'}`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-5xl p-4">
        <Routes>
          {SCREENS.map(([path, , Screen]) => (
            <Route key={path} path={`/portal/${path}`} element={<Screen />} />
          ))}
          <Route path="*" element={<Navigate to="/portal/overview" replace />} />
        </Routes>
      </main>
    </div>
  );
}
