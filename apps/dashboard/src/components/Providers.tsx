import { useState } from 'react';
import { usePlatform } from '../store';
import { api } from '../api';

export function Providers({ toast }: { toast: (t: string, k?: string) => void }) {
  const { providers, refresh } = usePlatform();
  const [busy, setBusy] = useState<string | null>(null);
  const [models, setModels] = useState<Record<string, any[]>>({});
  const [form, setForm] = useState({ id: '', name: '', baseUrl: '', apiKey: '', type: 'openai-compatible', tier: 'medium' });
  const [showAdd, setShowAdd] = useState(false);

  async function fetchModels(id: string) {
    setBusy('models:' + id);
    const res = await api(`/api/providers/${id}/models`);
    setModels((m) => ({ ...m, [id]: res.models || [] }));
    setBusy(null);
  }

  async function test(id: string, model?: string) {
    setBusy('test:' + id);
    try {
      const res = await api(`/api/providers/${id}/test`, { method: 'POST', body: { model } });
      if (res.ok) toast(`✅ ${id} terhubung — sample: ${res.sample?.slice(0, 70)} (${res.latencyMs}ms)`);
      else toast(`❌ ${id}: ${res.error}`, 'error');
    } catch (err: any) {
      toast(`❌ ${id}: ${err.message}`, 'error');
    }
    setBusy(null);
  }

  async function saveProvider() {
    if (!form.id || !form.baseUrl) return toast('id & baseUrl wajib', 'error');
    try {
      await api('/api/providers', { method: 'POST', body: form });
      toast(`✅ Provider ${form.id} disimpan`);
      setShowAdd(false);
      setForm({ id: '', name: '', baseUrl: '', apiKey: '', type: 'openai-compatible', tier: 'medium' });
      refresh();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function toggleProvider(p: any) {
    await api('/api/providers', { method: 'POST', body: { id: p.id, enabled: !p.enabled, name: p.name, type: p.type, baseUrl: p.baseUrl, tier: p.tier } });
    refresh();
  }

  async function resetBreaker(id: string) {
    await api(`/api/providers/${id}/reset`, { method: 'POST' });
    toast(`🔓 Circuit breaker ${id} di-reset`);
    refresh();
  }

  async function removeProvider(id: string) {
    if (!confirm(`Hapus provider "${id}"?`)) return;
    await api(`/api/providers/${id}`, { method: 'DELETE' });
    refresh();
  }

  const TIERS: Record<string, string> = { cheap: '🟢 cheap', medium: '🟡 medium', premium: '🔴 premium' };

  return (
    <div>
      <div className="flex-between mb">
        <div className="dim" style={{ fontSize: 12 }}>
          Tanpa lock — tiap agent bebas memakai provider & model berbeda. Ganti lewat kartu agent di tab Agent Status.
        </div>
        <button className="btn primary" onClick={() => setShowAdd(!showAdd)}>{showAdd ? '✕' : '+ Custom Provider'}</button>
      </div>

      {showAdd && (
        <div className="card">
          <h3>Provider Baru (OpenAI-compatible / Custom)</h3>
          <div className="grid thirds">
            <label className="field"><span>ID</span><input type="text" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} placeholder="my-provider" /></label>
            <label className="field"><span>Nama</span><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field"><span>Tier (model inheritance)</span>
              <select value={form.tier} onChange={(e) => setForm({ ...form, tier: e.target.value })}>
                <option value="cheap">cheap</option><option value="medium">medium</option><option value="premium">premium</option>
              </select>
            </label>
            <label className="field"><span>Base URL</span><input type="text" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.example.com/v1" /></label>
            <label className="field"><span>API Key</span><input type="password" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} /></label>
            <div className="flex" style={{ alignItems: 'flex-end' }}>
              <button className="btn primary" onClick={saveProvider}>Simpan</button>
            </div>
          </div>
        </div>
      )}

      <div className="grid thirds">
        {providers.map((p) => (
          <div key={p.id} className="agent-card">
            <div className="head">
              <b>{p.name}</b>
              <span className="role mono">{p.id}</span>
              <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => toggleProvider(p)}>
                {p.enabled ? '✅ aktif' : '⛔ nonaktif'}
              </button>
            </div>
            <div className="row"><span>Type</span><b className="mono">{p.type}</b></div>
            <div className="row"><span>Base URL</span><b className="mono">{p.baseUrl}</b></div>
            <div className="row"><span>API Key</span><b className="mono">{p.apiKey}</b></div>
            <div className="row"><span>Tier</span><b>{TIERS[p.tier] || p.tier}</b></div>
            {p.quota && (p.quota.remaining !== undefined || p.quota.limit !== undefined) && (
              <>
                <div className="row">
                  <span>Quota</span>
                  <b>{p.quota.remaining ?? '?'} / {p.quota.limit ?? '?'}</b>
                  <span>used</span>
                  <b>{p.quota.usedRatio !== undefined ? Math.round(p.quota.usedRatio * 100) + '%' : '—'}</b>
                </div>
                {p.quota.resetAt && <div className="row"><span>Reset</span><b className="mono">{new Date(p.quota.resetAt).toLocaleTimeString()}</b></div>}
              </>
            )}
            <div className="row">
              <span>Circuit breaker</span>
              <span>
                <span className={`pill ${p.breaker?.status === 'open' ? 'api-limit' : p.breaker?.status === 'half-open' ? 'awaiting-approval' : 'running'}`}>
                  {p.breaker?.status || 'closed'}
                </span>
                {p.breaker?.status === 'open' && <button className="btn sm" onClick={() => resetBreaker(p.id)}>🔓 reset</button>}
              </span>
            </div>
            {p.breaker?.reason && <div className="dim" style={{ fontSize: 11 }}>{p.breaker.reason}</div>}
            <div className="row"><span>Model list</span><b>{models[p.id]?.length ?? 0} model</b></div>
            {models[p.id] && (
              <div className="mono dim" style={{ fontSize: 10, maxHeight: 80, overflowY: 'auto', marginTop: 4 }}>
                {models[p.id].slice(0, 30).map((m: any) => <div key={m.id}>{m.id}</div>)}
              </div>
            )}
            <div className="actions">
              <button className="btn sm" onClick={() => fetchModels(p.id)} disabled={busy === 'models:' + p.id}>
                {busy === 'models:' + p.id ? '⏳' : '📋'} List /v1/models
              </button>
              <button className="btn sm primary" onClick={() => test(p.id)} disabled={busy === 'test:' + p.id}>
                {busy === 'test:' + p.id ? '⏳' : '🔌'} Test koneksi
              </button>
              {!['openai', 'anthropic', 'qwen', 'gemini', 'grok', 'mock'].includes(p.id) && (
                <button className="btn sm danger" onClick={() => removeProvider(p.id)}>🗑</button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
