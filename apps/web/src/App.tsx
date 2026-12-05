import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout, type NavItem } from './components/Layout';
import { useZone } from './hooks/useZone';
import { Home } from './pages/Home';
import { Kiosk } from './pages/Kiosk';
import { Receipt } from './pages/Receipt';
import { Reports } from './pages/Reports';
import { Requests } from './pages/Requests';
import { Settings } from './pages/Settings';
import { SyncIssues } from './pages/SyncIssues';
import { WalkBook } from './pages/WalkBook';

const NAV: NavItem[] = [
  { to: '/', label: 'Zone', icon: '◎' },
  { to: '/walk', label: 'Walk book', icon: '⌁' },
  { to: '/receipt', label: 'Receipt', icon: '¤' },
  { to: '/kiosk', label: 'Kiosk', icon: '⛲' },
  { to: '/requests', label: 'Requests', icon: '⚑' },
  { to: '/reports', label: 'Reports', icon: '▤' },
  { to: '/sync', label: 'Sync', icon: '⇅' },
  { to: '/settings', label: 'Device', icon: '⚙' },
];

export function App() {
  const { code, zone } = useZone();
  return (
    <Layout title="Tapwise" subtitle={zone ? `${zone.name} · ${code}` : code} nav={NAV}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/walk" element={<WalkBook />} />
        <Route path="/receipt" element={<Receipt />} />
        <Route path="/kiosk" element={<Kiosk />} />
        <Route path="/requests" element={<Requests />} />
        <Route path="/reports" element={<Reports />} />
        <Route path="/sync" element={<SyncIssues />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
