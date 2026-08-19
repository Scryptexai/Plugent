import { useEffect, useMemo, useState } from 'react';
import { usePlatform } from '../store';
import { api, fmtDate } from '../api';

const TYPE_LABEL: Record<string, string> = {
  'agent/status': 'status',
  'agent/message': 'pesan',
  'agent/tool-call': 'tool call',
  'agent/tool-result': 'tool result',
  'agent/token-usage': 'token',
  'agent/error': 'error',
  'agent/session': 'session',
  'delegation/new': 'delegasi',
  'delegation/update': 'delegasi update',
  'task/update': 'task',
  'mail/sent': 'mail',
  'plugin/status': 'plugin',
  'skill/status': 'skill',
  'provider/status': 'provider',
  'audit/context': 'konteks',
  'system/log': 'log',
};

const TYPE_COLORS: Record<string, string> = {
  'agent/error': 'error',
  'agent/tool-result': 'ok',
  'mail/sent': 'ok',
  'system/log': 'warn',
};

export function Audit() {
  const { agents } = usePlatform();
  const [entries, setEntries] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [type, setType] = useState('');
  const [agentId, setAgentId] = useState('');
  const [limit, setLimit] = useState(300);
  const [sessionAgent, setSessionAgent] = useState('');
  const [sessions, setSessions] = useState<any>(null);
  const [tokens, setTokens] = useState<Record<string, any>>({});

  async function load() {
    const params = new URLSearchParams();
    if (type) params.set('types', type);
    if (agentId) params.set('agentId', agentId);
    params.set('limit', String(limit));
    const data = await api(`/api/audit?${params}`);
    setEntries(data.entries || []);
    setStats(data.stats);
  }

  async function loadTokens() {
    setTokens(await api('/api/tokens'));
  }

  async function loadSessions(agent: string) {
    if (!agent) return;
    const data = await api(`/api/sessions?agentId=${agent}`);
    setSessions(data);
  }

  useEffect(() => {
    load();
    loadTokens();
  }, [type, agentId, limit]);

  const maxTokens = useMemo(() => Math.max(1, ...Object.values(tokens).map((t: any) => t.totalTokens || 0)), [tokens]);

  return (
    <div>
      <div className="grid" style={{ gridTemplateColumns: '1.5fr 1fr' }}>
        <div className="card">
          <h3>Session Timeline (append-only audit log)</h3>
          <div className="flex mb wrap">
            <select value={type} onChange={(e) => setType(e.target.value)} style={{ maxWidth: 200 }}>
              <option value="">Semua tipe</option>
              {Object.keys(TYPE_LABEL).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            <select value={agentId} onChange={(e) => setAgentId(e.target.value)} style={{ maxWidth: 160 }}>
              <option value="">Semua agent</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
            </select>
            <select value={String(limit)} onChange={(e) => setLimit(Number(e.target.value))} style={{ maxWidth: 100 }}>
              <option value="100">100</option><option value="300">300</option><option value="1000">1000</option>
            </select>
            <span className="dim" style={{ fontSize: 12 }}>total: {stats?.total ?? '…'}</span>
          </div>
          <div className="timeline" style={{ maxHeight: '58vh', overflowY: 'auto' }}>
            {entries.length === 0 && <div className="empty">Belum ada entri.</div>}
            {entries.map((e, i) => {
              const cls = TYPE_COLORS[e.type] || '';
              let body = '';
              if (e.type === 'agent/message') body = `[${e.role}] ${(e.content || '').slice(0, 180)}`;
              else if (e.type === 'agent/tool-call') body = `${e.tool} ${JSON.stringify(e.input || {}).slice(0, 140)}`;
              else if (e.type === 'agent/tool-result') body = `${e.tool} → ${e.ok ? 'ok' : 'FAIL'} (${e.durationMs}ms) ${JSON.stringify(e.output || '').slice(0, 140)}`;
              else if (e.type === 'agent/error') body = e.error;
              else if (e.type === 'delegation/new') body = `${e.from} → ${e.to}: ${(e.reconstructed || '').slice(0, 120)}`;
              else if (e.type === 'audit/context') body = `[${e.kind}] ${(e.content || '').slice(0, 180)}`;
              else if (e.type === 'system/log') body = `[${e.module}] ${e.message}`;
              else if (e.type === 'agent/status') body = `${e.status} (${e.phase}) queue=${e.queueDepth} task="${(e.currentTask || '').slice(0, 80)}"`;
              else if (e.type === 'agent/token-usage') body = `+${e.totalTokens} token (${e.model})`;
              else body = JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => ['message', 'result', 'error', 'title', 'subject'].includes(k)))).slice(0, 160);
              return (
                <div key={e.seq ?? i} className={`tl-item ${cls}`}>
                  <div className="tl-head">
                    <span className="tl-type">{e.type}</span>
                    {e.agentId && <span className="mono" style={{ fontSize: 11, color: 'var(--green)' }}>@{e.agentId}</span>}
                    {e.taskId && <span className="mono dim" style={{ fontSize: 10 }}>{e.taskId}</span>}
                    <span className="tl-time">{fmtDate(e.ts)}</span>
                  </div>
                  <div className="tl-body">{body}</div>
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <div className="card">
            <h3>Token Usage Breakdown</h3>
            {Object.entries(tokens).length === 0 && <div className="empty">Belum ada pemakaian token.</div>}
            {Object.entries(tokens).map(([id, t]: [string, any]) => (
              <div key={id} className="mb">
                <div className="flex-between" style={{ fontSize: 12 }}>
                  <b className="mono">@{id}</b>
                  <span className="dim">{t.calls} call · {t.totalTokens?.toLocaleString()} tok</span>
                </div>
                <div style={{ background: 'var(--bg-3)', borderRadius: 6, height: 8, marginTop: 4 }}>
                  <div style={{ background: 'var(--accent)', borderRadius: 6, height: 8, width: `${((t.totalTokens || 0) / maxTokens) * 100}%` }} />
                </div>
                <div className="dim" style={{ fontSize: 10 }}>prompt {t.promptTokens?.toLocaleString()} · completion {t.completionTokens?.toLocaleString()}</div>
              </div>
            ))}
          </div>

          <div className="card">
            <h3>Sessions per Agent</h3>
            <div className="flex mb">
              <select value={sessionAgent} onChange={(e) => { setSessionAgent(e.target.value); loadSessions(e.target.value); }}>
                <option value="">Pilih agent…</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
              </select>
            </div>
            {sessions && (
              <div style={{ maxHeight: 300, overflowY: 'auto' }}>
                {Object.entries(sessions).map(([sid, msgs]: [string, any]) => (
                  <div key={sid} className="mb">
                    <div className="mono dim" style={{ fontSize: 10 }}>{sid}</div>
                    {(msgs || []).map((m: any, i: number) => (
                      <div key={i} className="ktask" style={{ marginBottom: 4 }}>
                        <span className={`pill ${m.role === 'assistant' ? 'running' : m.role === 'tool' ? 'api-limit' : 'idle'}`} style={{ fontSize: 9, padding: '1px 6px' }}>{m.role}</span>
                        <span className="dim" style={{ fontSize: 11 }}> {(m.content || '').slice(0, 140)}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
