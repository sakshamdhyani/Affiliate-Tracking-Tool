import { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';

// Icons: 24x24 outline paths, no library.
const ICONS = {
  gauge: 'M12 13l4-4M4.5 17a8.5 8.5 0 1 1 15 0M12 17h.01',
  target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 12h.01',
  file: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
  tag: 'M3 12V4h8l9 9-8 8zM7.5 8h.01',
  route: 'M4 12h12M13 7l5 5-5 5',
  chart: 'M4 4v16h16M8 16v-5M12 16V8M16 16v-3',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.5-4 3-6 6.5-6s6 2 6.5 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14c2 .7 3.200 2.700 3.500 6',
  cog: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12l2-1-2-3.500-2.200.8a7 7 0 0 0-1.800-1L14.500 4h-4l-.5 3.300a7 7 0 0 0-1.800 1L6 7.500 4 11l2 1a7 7 0 0 0 0 2l-2 1 2 3.500 2.200-.8a7 7 0 0 0 1.800 1l.5 3.300h4l.5-3.300a7 7 0 0 0 1.800-1l2.200.8 2-3.500-2-1a7 7 0 0 0 0-2z',
  wrench: 'M14.500 6.500a4 4 0 0 0 5 5L21 13l-8 8-3-3 8-8zM3 21l5-5',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6M14 17h6',
  key: 'M14 10a4 4 0 1 0-3 3.800L12 15h2v2h2v2h3v-3l-5.200-5.200',
};

function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.700" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

// who: 'all' (admins and media buyers) | 'admin' | 'buyer'. A group shows while one of its pages does.
const MENU = [
  { to: '/dashboard', label: 'Dashboard', icon: 'gauge' },
  { to: '/campaigns', label: 'Campaigns', icon: 'target' },
  { to: '/landings', label: 'Landing pages', icon: 'file' },
  { to: '/offers', label: 'Offers', icon: 'tag' },
  { to: '/networks', label: 'Affiliate networks', icon: 'grid' },
  { to: '/sources', label: 'Sources', icon: 'route' },
  {
    label: 'Reports',
    icon: 'chart',
    children: [
      { to: '/report', label: 'Report builder' },
      { to: '/trends', label: 'Trends' },
      { to: '/clicks', label: 'Click log' },
      { to: '/conversions', label: 'Conversions log' },
      { to: '/postbacks', label: 'Incoming postbacks' },
      { to: '/postbacks-out', label: 'Outgoing postbacks' },
    ],
  },
  { to: '/domains', label: 'Domains', icon: 'globe', who: 'admin' },
  { to: '/users', label: 'Users', icon: 'users', who: 'admin' },
  {
    label: 'Settings',
    icon: 'cog',
    children: [
      { to: '/settings', label: 'Settings', who: 'admin' },
      { to: '/payout-rules', label: 'Payout rules' },
      { to: '/statuses', label: 'Statuses', who: 'admin' },
      { to: '/bots', label: 'Bot lists', who: 'admin' },
      { to: '/alerts', label: 'Telegram alerts', who: 'admin' },
      { to: '/import', label: 'Import CSV', who: 'admin' },
    ],
  },
  {
    label: 'Maintenance',
    icon: 'wrench',
    children: [
      { to: '/monitors', label: 'Page monitors' },
      { to: '/audit', label: 'Audit log', who: 'admin' },
    ],
  },
  {
    label: 'Integrations',
    icon: 'grid',
    children: [
      { to: '/facebook', label: 'Facebook' },
      { to: '/capi', label: 'Facebook events' },
    ],
  },
  { to: '/account', label: 'My password', icon: 'key', who: 'buyer' },
];

const visible = (item, role) => !item.who || item.who === 'all' || item.who === role;

const itemClass = ({ isActive }) =>
  `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${
    isActive ? 'bg-slate-200 font-medium text-slate-900' : 'text-slate-700 hover:bg-slate-100'
  }`;

function Group({ item, role, onNavigate }) {
  const { pathname } = useLocation();
  const children = item.children.filter((c) => visible(c, role));
  const inside = children.some((c) => pathname === c.to || pathname.startsWith(`${c.to}/`));
  const [open, setOpen] = useState(inside);
  if (!children.length) return null;
  const shown = open || inside;
  return (
    <li>
      <button
        type="button"
        className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-slate-100 ${inside ? 'text-slate-900' : 'text-slate-700'}`}
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
      >
        <Icon name={item.icon} />
        <span className="flex-1 text-left">{item.label}</span>
        <span className={`text-xs text-slate-500 transition-transform ${shown ? 'rotate-90' : ''}`}>›</span>
      </button>
      {shown && (
        <ul className="ml-5 mt-1 space-y-1 border-l border-slate-200 pl-3">
          {children.map((c) => (
            <li key={c.to}>
              <NavLink to={c.to} className={itemClass} onClick={onNavigate}>
                {c.label}
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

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
  const close = () => setOpen(false);

  return (
    <div className="min-h-screen md:flex">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:hidden">
        <span className="text-lg font-bold text-green-700">Tracker</span>
        <button
          className="rounded-md border border-slate-300 px-3 py-1 text-sm"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          Menu
        </button>
      </header>

      <nav
        className={`${open ? 'block' : 'hidden'} border-b border-slate-200 bg-slate-50 p-3 md:sticky md:top-0 md:block md:h-screen md:w-60 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r`}
      >
        <div className="mb-4 hidden px-3 pt-1 text-xl font-bold text-green-700 md:block">
          Tracker <span className="align-middle text-[10px] font-medium uppercase tracking-wider text-slate-500">expert</span>
        </div>
        <ul className="space-y-1">
          {MENU.filter((item) => (item.children ? true : visible(item, user.role))).map((item) =>
            item.children ? (
              <Group key={item.label} item={item} role={user.role} onNavigate={close} />
            ) : (
              <li key={item.to}>
                <NavLink to={item.to} className={itemClass} onClick={close}>
                  <Icon name={item.icon} />
                  {item.label}
                </NavLink>
              </li>
            ),
          )}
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
