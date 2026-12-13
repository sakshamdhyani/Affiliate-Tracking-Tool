import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.js';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import Offers from './pages/Offers.jsx';
import Networks from './pages/Networks.jsx';
import Trends from './pages/Trends.jsx';
import Campaigns from './pages/Campaigns.jsx';
import Clicks from './pages/Clicks.jsx';
import Conversions from './pages/Conversions.jsx';
import PostbackLog from './pages/PostbackLog.jsx';
import Settings from './pages/Settings.jsx';
import Sources from './pages/Sources.jsx';
import PayoutRules from './pages/PayoutRules.jsx';
import Statuses from './pages/Statuses.jsx';
import ConversionDetail from './pages/ConversionDetail.jsx';
import OutgoingLog from './pages/OutgoingLog.jsx';
import Reports from './pages/Reports.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Domains from './pages/Domains.jsx';
import Landings from './pages/Landings.jsx';
import Bots from './pages/Bots.jsx';
import Import from './pages/Import.jsx';
import Users from './pages/Users.jsx';
import Audit from './pages/Audit.jsx';
import Alerts from './pages/Alerts.jsx';
import Monitors from './pages/Monitors.jsx';
import Account, { ForcedPasswordChange } from './pages/Account.jsx';
import Facebook from './pages/Facebook.jsx';
import CapiLog from './pages/CapiLog.jsx';
import PortalApp from './portal/PortalApp.jsx';
import { UserContext } from './components/user.js';

export default function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('/me') });

  if (me.isPending) return <div className="p-8 text-slate-500">Loading…</div>;
  if (me.isError) {
    if (me.error.status === 401) return <Login />;
    return <div className="p-8 text-red-700">Cannot reach the server: {me.error.message}</div>;
  }

  // The server enforces all of this; the screens only avoid offering what would be refused.
  const { user } = me.data;
  if (user.must_change_password) return <ForcedPasswordChange user={user} />;
  if (user.role === 'affiliate') return <PortalApp user={user} />;
  const admin = user.role === 'admin';

  return (
    <UserContext.Provider value={user}>
    <Layout user={user}>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/monitors" element={<Monitors />} />
        <Route path="/account" element={<Account />} />
        {admin && (
          <>
            <Route path="/domains" element={<Domains />} />
            <Route path="/bots" element={<Bots />} />
            <Route path="/statuses" element={<Statuses />} />
            <Route path="/import" element={<Import />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/users" element={<Users />} />
            <Route path="/audit" element={<Audit />} />
            <Route path="/alerts" element={<Alerts />} />
          </>
        )}
        <Route path="/facebook" element={<Facebook />} />
        <Route path="/capi" element={<CapiLog />} />
        <Route path="/landings" element={<Landings />} />
        <Route path="/offers" element={<Offers />} />
        <Route path="/networks" element={<Networks />} />
        <Route path="/trends" element={<Trends />} />
        <Route path="/campaigns" element={<Campaigns />} />
        <Route path="/clicks" element={<Clicks />} />
        <Route path="/conversions" element={<Conversions />} />
        <Route path="/conversions/:id" element={<ConversionDetail />} />
        <Route path="/sources" element={<Sources />} />
        <Route path="/payout-rules" element={<PayoutRules />} />
        <Route path="/report" element={<Reports />} />
        <Route path="/postbacks-out" element={<OutgoingLog />} />
        <Route path="/postbacks" element={<PostbackLog />} />
        <Route path="*" element={<div className="p-4">Page not found.</div>} />
      </Routes>
    </Layout>
    </UserContext.Provider>
  );
}
