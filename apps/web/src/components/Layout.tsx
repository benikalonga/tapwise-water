import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useSyncState } from '../hooks/useSyncState';
import { syncManager } from '../sync/manager';

export interface NavItem {
  to: string;
  label: string;
  icon: string;
}

const STATE_LABEL = { idle: 'Up to date', syncing: 'Syncing', offline: 'Offline', error: 'Sync error' } as const;

/** Wave header, floating pill tab bar on phones, rail on wide screens. */
export function Layout({ title, subtitle, nav, children }: { title: string; subtitle?: string; nav: NavItem[]; children: ReactNode }) {
  const { state, pending, issues } = useSyncState();
  return (
    <div className="shell">
      <header className="wave">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <button className={`sync sync-${state}`} onClick={() => syncManager.kick()} title="Sync now">
          <span className="dot" />
          {STATE_LABEL[state]}
          {pending > 0 && <span className="pill">{pending}</span>}
          {issues > 0 && <span className="pill pill-danger">{issues}!</span>}
        </button>
      </header>
      <main className="content">{children}</main>
      <nav className="dock">
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'}>
            <span className="ico" aria-hidden>{n.icon}</span>
            <span>{n.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
