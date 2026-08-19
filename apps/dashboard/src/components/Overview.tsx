import { useState } from 'react';
import { usePlatform } from '../store';
import { api, fmtAgo, fmtTime } from '../api';

function StatusPill({ status, phase }: { status: string; phase?: string }) {
  return (
    <span className={`pill ${status}`}>
      <span className="d" /> {status.replace('-', ' ')}
      {phase && phase !== 'idle' ? ` · ${phase}` : ''}
    </span>
  );
}

export function Overview({ toast }: { toast: (t: string, k?: string) => void }) {
  const { agents, providers, team, tokens, snapshot, refresh } = usePlatform();
  const [demoText, setDemoText] = useState('Buatkan landing page untuk produk SaaS baru, lengkap dengan rencana pemasaran.');
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  async function runDemo() {
    setRunning(true);
    try {
      const res = await api('/api/demo/run', { method: 'POST', body: { text: demoText } });
      toast(res.ok ? '✅ Delegasi selesai — cek tab Delegasi & Thread' : `⚠️ ${res.error}`, res.ok ? '' : 'error');
    } catch (err: any) {
      toast(`Error: ${err.message}`, 'error');
    } finally {
      setRunning(false);
    }
  }

  async function switchModel(agentId: string, provider: string, model: string) {
    await api(`/api/agents/${agentId}/model`, { method: 'POST', body: { provider, model } });
    refresh();
    toast(`🔄 ${agentId} → ${provider}/${model}`);
  }

  async function act(agentId: string, action: string) {
    setBusy(agentId + action);
    try {
      await api(`/api/agents/${agentId}/${action}`, { method: 'POST', body: {} });
      refresh();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function testAgent(agentId: string) {
    setBusy(agentId + 'test');
    try {
      const res = await api(`/api/agents/${agentId}/test`, { method: 'POST', body: {} });
      if (res.ok) toast(`✅ ${agentId}: ${res.sample?.slice(0, 80)} (${res.latencyMs}ms)`);
      else toast(`❌ ${agentId}: ${res.error}`, 'error');
    } catch (err: any) {
      toast(`❌ ${agentId}: ${err.message}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  const captains = team.filter((a) => !a.captain);
  const tree = renderTree(captains, team);

  function renderTree(nodes: any[], all: any[]): any[] {
    return nodes.map((n) => ({
      ...n,
      children: renderTree(all.filter((a) => a.captain === n.id), all),
    }));
  }

  function Tree({ nodes, depth }: { nodes: any[]; depth: number }) {
    return (
      <>
        {nodes.map((n) => (
          <div key={n.id}>
            <div style={{ paddingLeft: depth * 18, display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, paddingTop: 4 }}>
              <span style={{ color: n.members?.length ? 'var(--accent)' : 'var(--text-dim)' }}>{n.members?.length ? '📂' : '📄'}</span>
              <b>{n.name}</b>
              <span className="mono dim">@{n.id}</span>
              <StatusPill status={n.status} phase={n.phase} />
            </div>
            {n.children?.length > 0 && <Tree nodes={n.children} depth={depth + 1} />}
          </div>
        ))}
      </>
    );
  }

  return (
    <div>
      <div className="card">
        <h3>▶ Demo Delegasi (tanpa API key — Mock provider)</h3>
        <div className="flex">
          <input type="text" value={demoText} onChange={(e) => setDemoText(e.target.value)} />
          <button className="btn primary" onClick={runDemo} disabled={running}>
            {running ? <span className="spinner" /> : '🚀 Jalankan Delegasi'}
          </button>
        </div>
        <div className="dim mt" style={{ fontSize: 12 }}>
          CEO → CTO → Dev &amp; CEO → CMO → Content, dengan audit per hop. Demo memakai provider <code>mock</code>.
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: '2fr 1fr' }}>
        <div>
          <div className="grid agents">
            {agents.map((a) => (
              <div key={a.id} className={`agent-card ${a.status === 'error' ? 'error' : ''}`}>
                <div className="head">
                  <span style={{ fontSize: 18 }}>{a.status === 'running' ? '⚙️' : a.status === 'error' ? '🔴' : a.status === 'api-limit' ? '🟠' : '🤖'}</span>
                  <span className="name">{a.name}</span>
                  <span className="role">· {a.role} · @{a.id}</span>
                  <span style={{ marginLeft: 'auto' }}><StatusPill status={a.status} phase={a.phase} /></span>
                </div>
                <div className="row">
                  <span>Model</span>
                  <span>
                    <select value={a.provider} onChange={(e) => {
                      const p = providers.find((x) => x.id === e.target.value);
                      if (p && p.models?.[0]) switchModel(a.id, p.id, p.models[0].id);
                    }}>
                      {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <select value={a.model} onChange={(e) => switchModel(a.id, a.provider, e.target.value)} style={{ marginLeft: 6 }}>
                      <option value={a.model}>{a.model}</option>
                      {(providers.find((p) => p.id === a.provider)?.models || []).map((m: any) => (
                        <option key={m.id} value={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </span>
                </div>
                <div className="row">
                  <span>Queue depth</span><b>{a.queueDepth}</b>
                  <span>Tokens</span><b>{(tokens[a.id]?.totalTokens ?? 0).toLocaleString()}</b>
                  <span>Last activity</span><b>{fmtAgo(a.lastActivity)}</b>
                </div>
                {a.currentTask && (
                  <div className="task">📌 {a.currentTask}</div>
                )}
                {a.error && <div className="task" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>⚠️ {a.error}</div>}
                <div className="actions">
                  <button className="btn sm" onClick={() => act(a.id, a.paused ? 'resume' : 'pause')}>{a.paused ? '▶️ Resume' : '⏸️ Pause'}</button>
                  <button className="btn sm" onClick={() => testAgent(a.id)} disabled={busy === a.id + 'test'}>
                    {busy === a.id + 'test' ? '⏳' : '🔌'} Test
                  </button>
                  <button className="btn sm" onClick={() => act(a.id, 'retry')}>🔁 Retry</button>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="card">
            <h3>Struktur Tim (Captain + Members)</h3>
            <Tree nodes={tree} depth={0} />
          </div>
          <div className="card">
            <h3>Ringkasan</h3>
            <table>
              <tbody>
                <tr><td>Project</td><td><b>{snapshot?.projectName}</b></td></tr>
                <tr><td>Agent aktif</td><td><b>{agents.length}</b></td></tr>
                <tr><td>Provider</td><td><b>{providers.length}</b></td></tr>
                <tr><td>Status real-time</td><td><b>WebSocket ✓</b></td></tr>
                <tr><td>Total token (live)</td><td><b>{Object.values(tokens).reduce((s: number, t: any) => s + (t.totalTokens || 0), 0).toLocaleString()}</b></td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
