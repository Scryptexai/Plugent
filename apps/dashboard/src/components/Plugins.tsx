import { useEffect, useState } from 'react';
import { usePlatform } from '../store';
import { api } from '../api';

export function Plugins({ toast }: { toast: (t: string, k?: string) => void }) {
  const { plugins, refresh } = usePlatform();
  const [market, setMarket] = useState<any[]>([]);
  const [q, setQ] = useState('agent');
  const [busy, setBusy] = useState<string | null>(null);
  const [source, setSource] = useState('');

  async function search() {
    setBusy('search');
    try {
      const res = await api(`/api/plugins/market?q=${encodeURIComponent(q)}`);
      setMarket(res.items || []);
      if (res.degraded) toast('ℹ️ GitHub API tidak terjangkau — menampilkan daftar kurasi', '');
      if (!res.ok) toast(res.error || 'gagal search', 'error');
    } catch (err: any) {
      toast(err.message, 'error');
    }
    setBusy(null);
  }

  useEffect(() => {
    search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function install(src: string) {
    setBusy('install:' + src);
    try {
      const res = await api('/api/plugins/install', { method: 'POST', body: { source: src } });
      if (res.ok) toast(`✅ Plugin ${res.plugin.name} terinstall & aktif`);
      else toast(`❌ ${res.error}`, 'error');
      refresh();
    } catch (err: any) {
      toast(`❌ ${err.message}`, 'error');
    }
    setBusy(null);
  }

  async function lifecycle(name: string, action: 'start' | 'stop' | 'delete') {
    setBusy(`${action}:${name}`);
    try {
      await api(`/api/plugins/${encodeURIComponent(name)}/${action}`, { method: 'POST' });
      toast(`🔄 ${name} → ${action}`);
      refresh();
    } catch (err: any) {
      toast(err.message, 'error');
    }
    setBusy(null);
  }

  return (
    <div>
      <div className="grid" style={{ gridTemplateColumns: '1.2fr 1fr' }}>
        <div className="card">
          <h3>Plugin Terinstall (Lifecycle)</h3>
          {plugins.length === 0 && <div className="empty">Belum ada plugin. Auto-restore aktif: plugin yang pernah diinstall akan dimuat ulang setelah restart.</div>}
          <table>
            <thead>
              <tr><th>Plugin</th><th>Source</th><th>Status</th><th>Aksi</th></tr>
            </thead>
            <tbody>
              {plugins.map((p) => (
                <tr key={p.name}>
                  <td>
                    <b>{p.name}</b>
                    {p.version && <div className="dim" style={{ fontSize: 11 }}>v{p.version}</div>}
                  </td>
                  <td className="mono dim" style={{ fontSize: 11 }}>{p.source}</td>
                  <td>
                    <span className={`pill ${p.status === 'started' ? 'running' : p.status === 'error' ? 'error' : 'idle'}`}>{p.status}</span>
                    {p.error && <div className="dim" style={{ fontSize: 10 }}>{p.error}</div>}
                  </td>
                  <td>
                    <div className="flex wrap">
                      {p.status !== 'started' && <button className="btn sm" onClick={() => lifecycle(p.name, 'start')}>▶ start</button>}
                      {p.status === 'started' && <button className="btn sm" onClick={() => lifecycle(p.name, 'stop')}>⏸ stop</button>}
                      <button className="btn sm danger" onClick={() => lifecycle(p.name, 'delete')}>🗑 delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt">
            <label className="field">
              <span>Install dari source (direktori lokal, git URL, atau GitHub owner/repo)</span>
              <div className="flex">
                <input type="text" placeholder="contoh: ./my-plugin atau https://github.com/user/repo atau user/repo" value={source} onChange={(e) => setSource(e.target.value)} />
                <button className="btn primary" onClick={() => source && install(source)} disabled={busy?.startsWith('install')}>Install</button>
              </div>
            </label>
          </div>
        </div>

        <div className="card">
          <h3>Plugin Market — GitHub topic:dsh-plugin</h3>
          <div className="flex mb">
            <input type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} placeholder="cari plugin…" />
            <button className="btn" onClick={search} disabled={busy === 'search'}>🔍 Cari</button>
          </div>
          {market.map((m) => (
            <div key={m.full_name} className="ktask mb">
              <div className="flex-between">
                <b className="mono">{m.full_name}</b>
                <span className="dim" style={{ fontSize: 11 }}>⭐ {m.stars}</span>
              </div>
              <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{m.description || '(tanpa deskripsi)'}</div>
              <div className="mt flex">
                {m.topics?.slice(0, 4).map((t: string) => <span key={t} className="mono dim" style={{ fontSize: 10 }}>#{t}</span>)}
                <button className="btn sm primary" style={{ marginLeft: 'auto' }} onClick={() => install(m.full_name)} disabled={busy?.startsWith('install')}>
                  ⬇️ 1-klik install
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
