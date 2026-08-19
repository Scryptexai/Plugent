import { useState, ReactNode } from 'react';
import { PlatformProvider, usePlatform } from './store';
import { Overview } from './components/Overview';
import { Delegations } from './components/Delegations';
import { Plugins } from './components/Plugins';
import { Skills } from './components/Skills';
import { Providers } from './components/Providers';
import { Audit } from './components/Audit';
import { Settings } from './components/Settings';

export type PageKey = 'overview' | 'delegations' | 'plugins' | 'skills' | 'providers' | 'audit' | 'settings';

const NAV: { key: PageKey; label: string; icon: string }[] = [
  { key: 'overview', label: 'Agent Status', icon: '🛰️' },
  { key: 'delegations', label: 'Delegasi & Thread', icon: '🔀' },
  { key: 'providers', label: 'Model & Provider', icon: '🧠' },
  { key: 'plugins', label: 'Plugin', icon: '🧩' },
  { key: 'skills', label: 'Skill Manager', icon: '⚡' },
  { key: 'audit', label: 'Audit & Timeline', icon: '📜' },
  { key: 'settings', label: 'Pengaturan', icon: '⚙️' },
];

export function App() {
  return (
    <PlatformProvider>
      <Shell />
    </PlatformProvider>
  );
}

function Shell() {
  const [page, setPage] = useState<PageKey>('overview');
  const [toasts, setToasts] = useState<{ id: number; text: string; kind?: string }[]>([]);
  const { connected, snapshot, agents, plugins, skills } = usePlatform();

  const toast = (text: string, kind?: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  };

  const pages: Record<PageKey, ReactNode> = {
    overview: <Overview toast={toast} />,
    delegations: <Delegations toast={toast} />,
    plugins: <Plugins toast={toast} />,
    skills: <Skills toast={toast} />,
    providers: <Providers toast={toast} />,
    audit: <Audit />,
    settings: <Settings />,
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="logo">
          <h1>🧠 Plugent</h1>
          <div className="sub">Agent Orchestration Platform</div>
        </div>
        <nav className="nav">
          {NAV.map((n) => (
            <button key={n.key} className={page === n.key ? 'active' : ''} onClick={() => setPage(n.key)}>
              <span>{n.icon}</span> {n.label}
              {n.key === 'overview' && <span className="badge">{agents?.length ?? 0}</span>}
              {n.key === 'plugins' && <span className="badge">{plugins?.length ?? 0}</span>}
              {n.key === 'skills' && <span className="badge">{skills?.length ?? 0}</span>}
            </button>
          ))}
        </nav>
        <div className="ws-ind">
          <span className={`dot ${connected ? 'on' : ''}`} />
          {connected ? 'Realtime terhubung (WS)' : 'WS terputus…'}
        </div>
      </aside>
      <main className="main">
        <div className="page-title">
          <h2>{NAV.find((n) => n.key === page)?.label}</h2>
          <span className="meta">
            {snapshot?.projectName || '—'} · v{snapshot?.version || '0.1.0'} · uptime{' '}
            {snapshot ? Math.floor(((Date.now() - snapshot.startedAt) || 0) / 1000) + 's' : '—'}
          </span>
        </div>
        {pages[page]}
      </main>
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind || ''}`}>{t.text}</div>
        ))}
      </div>
    </div>
  );
}
