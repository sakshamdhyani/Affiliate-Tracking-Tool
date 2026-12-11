import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.js';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import Offers from './pages/Offers.jsx';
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

export default function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('/me') });

  if (me.isPending) return <div className="p-8 text-slate-500">Loading…</div>;
  if (me.isError) {
    if (me.error.status === 401) return <Login />;
    return <div className="p-8 text-red-700">Cannot reach the server: {me.error.message}</div>;
  }

  return (
    <Layout user={me.data.user}>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/domains" element={<Domains />} />
        <Route path="/landings" element={<Landings />} />
        <Route path="/bots" element={<Bots />} />
        <Route path="/offers" element={<Offers />} />
        <Route path="/campaigns" element={<Campaigns />} />
        <Route path="/clicks" element={<Clicks />} />
        <Route path="/conversions" element={<Conversions />} />
        <Route path="/conversions/:id" element={<ConversionDetail />} />
        <Route path="/sources" element={<Sources />} />
        <Route path="/payout-rules" element={<PayoutRules />} />
        <Route path="/statuses" element={<Statuses />} />
        <Route path="/report" element={<Reports />} />
        <Route path="/import" element={<Import />} />
        <Route path="/postbacks-out" element={<OutgoingLog />} />
        <Route path="/postbacks" element={<PostbackLog />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<div className="p-4">Page not found.</div>} />
      </Routes>
    </Layout>
  );
}
