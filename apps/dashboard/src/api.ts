export async function api<T = any>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

export const fmtTime = (ts?: number) => (ts ? new Date(ts).toLocaleTimeString('id-ID') : '—');
export const fmtDate = (ts?: number) => (ts ? new Date(ts).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'medium' }) : '—');
export const fmtDuration = (ms: number) => {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
};
export const fmtAgo = (ts?: number) => {
  if (!ts) return '—';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 5) return 'baru saja';
  if (s < 60) return `${s}d yang lalu`;
  if (s < 3600) return `${Math.floor(s / 60)}m yang lalu`;
  return `${Math.floor(s / 3600)}j yang lalu`;
};
