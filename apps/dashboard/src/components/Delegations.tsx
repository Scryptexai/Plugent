import { useEffect, useState } from 'react';
import { usePlatform } from '../store';
import { api, fmtDate, fmtTime } from '../api';

export function Delegations({ toast }: { toast: (t: string, k?: string) => void }) {
  const { tasks } = usePlatform();
  const [delegations, setDelegations] = useState<any[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const list = await api('/api/delegations');
    setDelegations(list);
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, []);

  async function openThread(taskId: string) {
    setSelected(taskId);
    setBusy(true);
    try {
      const data = await api(`/api/delegations/thread/${taskId}`);
      setThread(data);
    } catch { /* ignore */ }
    setBusy(false);
  }

  async function retryAgent(agentId: string, delegationId: string) {
    await api('/api/delegations/retry', { method: 'POST', body: { agentId, delegationId } });
    toast(`🔄 Retry ${agentId} (${delegationId})`);
    if (selected) openThread(selected);
  }

  const STATUS_ORDER = ['queued', 'processing', 'done', 'partial', 'error', 'blocked'];
  const columns = STATUS_ORDER.map((s) => ({
    status: s,
    items: tasks.filter((t) => t.status === s),
  })).filter((c) => c.items.length);

  return (
    <div>
      <div className="grid" style={{ gridTemplateColumns: selected ? '1fr 1.6fr' : '1fr' }}>
        <div>
          <div className="card">
            <h3>Delegasi (audit per hop)</h3>
            {delegations.length === 0 && <div className="empty">Belum ada delegasi. Jalankan demo di tab Agent Status.</div>}
            {delegations.map((d) => (
              <div key={d.id} className="ktask" style={{ cursor: 'pointer' }} onClick={() => openThread(d.taskId)}>
                <div className="flex-between">
                  <b className="mono">{d.id}</b>
                  <span className={`pill ${d.status === 'completed' ? 'running' : d.status === 'error' ? 'error' : d.status === 'partial' ? 'api-limit' : 'idle'}`}>
                    {d.status}
                  </span>
                </div>
                <div className="dim mt" style={{ fontSize: 12 }}>
                  {d.hops.map((h: any, i: number) => (
                    <div key={i} className="mono">
                      {i > 0 && <span style={{ color: 'var(--accent)' }}> └─ </span>}
                      {h.from} → {h.to} · {fmtTime(h.ts)}
                    </div>
                  ))}
                </div>
                <div className="dim mt" style={{ fontSize: 12 }}>📌 {d.original.slice(0, 90)}…</div>
              </div>
            ))}
          </div>

          <div className="card">
            <h3>Task Board</h3>
            {columns.length === 0 && <div className="empty">Belum ada task.</div>}
            <div className="kanban">
              {columns.map((c) => (
                <div key={c.status} className="kcol">
                  <div className="ktitle">{c.status} ({c.items.length})</div>
                  {c.items.map((t) => (
                    <div key={t.id} className="ktask">
                      <div style={{ fontSize: 12 }}>{t.title.slice(0, 60)}</div>
                      <div className="assignee">@{t.assignee}</div>
                      {t.deps?.length > 0 && <div className="dim" style={{ fontSize: 10 }}>deps: {t.deps.join(', ')}</div>}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        {selected && (
          <div>
            <div className="card">
              <div className="flex-between">
                <h3 style={{ margin: 0 }}>Thread {selected}</h3>
                <button className="btn sm" onClick={() => { setSelected(null); setThread(null); }}>✕ tutup</button>
              </div>
              {busy && <div className="empty">Memuat…</div>}
              {thread && (
                <>
                  {thread.task && (
                    <div className="dim mb" style={{ fontSize: 12 }}>
                      Task: <b>{thread.task.title}</b> · assignee @{thread.task.assignee} · status{' '}
                      <span className={`pill ${thread.task.status}`}>{thread.task.status}</span>
                    </div>
                  )}
                  {thread.delegations.length === 0 && <div className="empty">Tidak ada delegasi untuk task ini.</div>}
                  {thread.delegations.map((d: any) => (
                    <div key={d.id} className="mb">
                      <div className="flex-between">
                        <div className="mono dim" style={{ fontSize: 11 }}>DELEGASI {d.id} · {d.status}</div>
                        {d.status === 'error' && <button className="btn sm primary" onClick={() => retryAgent(d.hops.find((h: any) => h.status === 'error')?.to, d.id)}>🔁 Retry agent ini</button>}
                        {d.status === 'partial' && <span className="pill api-limit">Partial Completion</span>}
                      </div>
                      <div className="thread mt">
                        {d.hops.map((h: any) => (
                          <div key={h.hopIndex} className={`hop ${h.status === 'completed' ? 'done' : h.status === 'error' ? 'error' : ''}`}>
                            <div className="arrow">↓</div>
                            <div className="body">
                              <div className="flex" style={{ gap: 8 }}>
                                <b className="mono">{h.from}</b>
                                <span className="dim">→</span>
                                <b className="mono">{h.to}</b>
                                <span className="dim" style={{ fontSize: 11 }}>{fmtDate(h.ts)}</span>
                                {h.status === 'completed' && <span className="pill running">done</span>}
                                {h.status === 'pending' && <span className="pill idle">⏳</span>}
                              </div>
                              <div className="msg">📨 asli ({h.from}): {h.original}</div>
                              <div className="msg recon">🔀 rekonstruksi ({h.from} → {h.to}): {h.reconstructed}</div>
                              {h.receivedReconstructed && (
                                <div className="msg" style={{ borderLeftColor: 'var(--green)' }}>
                                  💬 rekonstruksi penerima ({h.to}): {h.receivedReconstructed}
                                </div>
                              )}
                              {h.result && <div className="msg" style={{ borderLeftColor: 'var(--green)' }}>✅ hasil: {h.result}</div>}
                              {h.error && (
                                <>
                                  <div className="err">❌ error: {h.error}</div>
                                  <button className="btn sm danger" onClick={() => retryAgent(h.to, d.id)}>🔁 Retry {h.to} (tanpa restart chain)</button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                      {d.result && (
                        <div className="msg" style={{ marginLeft: 40 }}>📦 <b>Hasil akhir delegasi:</b> {d.result}</div>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
