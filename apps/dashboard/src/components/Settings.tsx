import { useEffect, useState } from 'react';
import { usePlatform } from '../store';
import { api } from '../api';

export function Settings() {
  const { snapshot } = usePlatform();
  const [templates, setTemplates] = useState<any>(null);

  useEffect(() => {
    api('/api/templates').then(setTemplates).catch(() => {});
  }, []);

  return (
    <div>
      <div className="card">
        <h3>Project</h3>
        <table>
          <tbody>
            <tr><td style={{ width: 180 }}>Nama project</td><td><b>{snapshot?.projectName}</b></td></tr>
            <tr><td>Versi platform</td><td>{snapshot?.version}</td></tr>
            <tr><td>Agent terdaftar</td><td>{snapshot?.agents}</td></tr>
            <tr><td>Provider</td><td>{snapshot?.providers}</td></tr>
            <tr><td>Plugin</td><td>{snapshot?.plugins}</td></tr>
            <tr><td>Skill</td><td>{snapshot?.skills}</td></tr>
            <tr><td>Entri audit</td><td>{snapshot?.audit?.total}</td></tr>
            <tr><td>Mulai</td><td>{snapshot?.startedAt ? new Date(snapshot.startedAt).toLocaleString() : '—'}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="grid thirds">
        <div className="card">
          <h3>Template Agent (P2)</h3>
          {templates?.agents?.map((t: any) => (
            <div key={t.role} className="ktask">
              <b>{t.name}</b> <span className="dim" style={{ fontSize: 11 }}>· {t.role}</span>
              <div className="dim" style={{ fontSize: 11 }}>{t.description}</div>
              <div className="dim mono" style={{ fontSize: 10 }}>delegation: {String(t.delegation)} · preset: {t.preset}</div>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>Template Skill (P2)</h3>
          {templates?.skills?.map((s: any) => (
            <div key={s.id} className="ktask">
              <b>{s.name}</b>
              <div className="dim" style={{ fontSize: 11 }}>{s.description}</div>
              <div className="dim mono" style={{ fontSize: 10 }}>{s.tools.join(', ')}</div>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>Preset (P2)</h3>
          {templates?.presets?.map((p: any) => (
            <div key={p.id} className="ktask">
              <b>{p.name}</b> <span className="dim" style={{ fontSize: 11 }}>· {p.id}</span>
              <div className="dim" style={{ fontSize: 11 }}>{p.description}</div>
              <div className="dim mono" style={{ fontSize: 10 }}>{p.tools.join(', ')}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Arsitektur</h3>
        <pre>{`User (Telegram / Dashboard)
  ↓
Telegram Bot Plugin (Cordis plugin)
  ↓
CEO Agent (Cordis plugin) — orchestrator, delegator
  ↓ (TeamHub: delegasi + audit per hop)
CTO / CMO Agent (Cordis plugin)
  ↓ (SkillManager: skill runtime)
Dev / Content Agent (Cordis plugin)
  ↓ (MailBridge: cross-session messaging)
Dashboard (React + WebSocket real-time)

Kernel: Cordis (plugin loader + service container + typed event bus + reversible effects)
Forge : TeamHub · MailBridge · ModelRouter · Injector · SkillManager · AuditLog`}</pre>
      </div>
    </div>
  );
}
