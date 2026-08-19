import { useState } from 'react';
import { usePlatform } from '../store';
import { api } from '../api';
import { ALL_TOOL_NAMES } from './toolNames';

export function Skills({ toast }: { toast: (t: string, k?: string) => void }) {
  const { skills, refresh } = usePlatform();
  const [editing, setEditing] = useState<any>(null);
  const [preview, setPreview] = useState<any>(null);
  const [form, setForm] = useState({ name: '', description: '', tools: [] as string[], content: '', runtime: '' });

  async function toggle(id: string) {
    await api(`/api/skills/${id}/toggle`, { method: 'POST' });
    refresh();
  }

  async function remove(id: string, name: string) {
    if (!confirm(`Hapus skill "${name}"?`)) return;
    await api(`/api/skills/${id}`, { method: 'DELETE' });
    refresh();
  }

  function openNew() {
    setEditing({ _new: true });
    setForm({ name: '', description: '', tools: [], content: '# Skill baru\n\nDeskripsi…', runtime: '' });
  }

  function openEdit(s: any) {
    setEditing(s);
    setForm({ name: s.name, description: s.description, tools: s.tools || [], content: s.content || '', runtime: s.runtime || '' });
  }

  async function save() {
    if (!form.name.trim()) return toast('Nama skill wajib diisi', 'error');
    try {
      if (editing?._new) {
        await api('/api/skills', { method: 'POST', body: form });
        toast('✅ Skill dibuat');
      } else {
        await api(`/api/skills/${editing.id}`, { method: 'PUT', body: form });
        toast('✅ Skill diperbarui');
      }
      setEditing(null);
      refresh();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function showPreview(id: string) {
    const p = await api(`/api/skills/${id}/preview`);
    setPreview(p);
  }

  return (
    <div>
      <div className="card">
        <div className="flex-between">
          <h3 style={{ margin: 0 }}>Skill Manager — CRUD, enable/disable, preview, runtime</h3>
          <button className="btn primary" onClick={openNew}>+ Skill baru</button>
        </div>
        <table className="mt">
          <thead>
            <tr><th>Skill</th><th>Deskripsi</th><th>Tools</th><th>Status</th><th>Aksi</th></tr>
          </thead>
          <tbody>
            {skills.map((s) => (
              <tr key={s.id}>
                <td><b>{s.name}</b><div className="dim mono" style={{ fontSize: 10 }}>{s.id} · v{s.version}</div></td>
                <td style={{ maxWidth: 280 }}>{s.description}</td>
                <td className="mono" style={{ fontSize: 11 }}>{s.tools.join(', ')}</td>
                <td>
                  <button className={`btn sm ${s.enabled ? '' : 'danger'}`} onClick={() => toggle(s.id)}>
                    {s.enabled ? '✅ aktif' : '⛔ nonaktif'}
                  </button>
                </td>
                <td>
                  <div className="flex wrap">
                    <button className="btn sm" onClick={() => showPreview(s.id)}>👁 preview</button>
                    <button className="btn sm" onClick={() => openEdit(s)}>✏️ edit</button>
                    <button className="btn sm danger" onClick={() => remove(s.id, s.name)}>🗑</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{editing._new ? 'Buat Skill Baru' : `Edit ${editing.name}`}</h3>
            <label className="field"><span>Nama</span><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field"><span>Deskripsi</span><input type="text" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
            <label className="field">
              <span>Tools yang dibundel</span>
              <div className="flex wrap">
                {ALL_TOOL_NAMES.map((t) => (
                  <label key={t} style={{ fontSize: 12, display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input type="checkbox" checked={form.tools.includes(t)} onChange={(e) => {
                      const next = e.target.checked ? [...form.tools, t] : form.tools.filter((x) => x !== t);
                      setForm({ ...form, tools: next });
                    }} />
                    <span className="mono">{t}</span>
                  </label>
                ))}
              </div>
            </label>
            <label className="field"><span>Konten preview (Markdown)</span><textarea rows={5} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></label>
            <label className="field">
                <span>Runtime code (opsional — dieksekusi di sandbox VM). Export fungsi: <code>{'module.exports = async (ctx, input) => result'}</code></span>
              <textarea rows={4} value={form.runtime} onChange={(e) => setForm({ ...form, runtime: e.target.value })} placeholder={'module.exports = async (ctx, input) => {\n  return `Halo ${input.name}!`;\n}'} />
            </label>
            <div className="flex">
              <button className="btn primary" onClick={save}>💾 Simpan</button>
              <button className="btn" onClick={() => setEditing(null)}>Batal</button>
            </div>
          </div>
        </div>
      )}

      {preview && (
        <div className="modal-backdrop" onClick={() => setPreview(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Preview: {preview.name}</h3>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{preview.content}</pre>
            <button className="btn" onClick={() => setPreview(null)}>Tutup</button>
          </div>
        </div>
      )}
    </div>
  );
}
