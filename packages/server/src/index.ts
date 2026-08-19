/**
 * DashboardServer — REST API + WebSocket + static dashboard hosting.
 *
 * Real-time: every platform event (agent status, tool calls, delegation,
 * token usage, …) is broadcast to all WebSocket clients as it happens.
 */

import type { Context, PlatformEvents } from '@plugent/kernel';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { now, maskKey } from '@plugent/forge';

/** Curated dsh-plugin repos shown when the GitHub API is unreachable. */
const CURATED_PLUGINS = [
  { name: 'dsh-forge', full_name: 'alex04130/dsh-forge', description: 'dsh-forge suite — TeamHub, MailBridge, ModelRouter, Injector, Skill Manager', html_url: 'https://github.com/alex04130/dsh-forge', stars: 0, topics: ['dsh-plugin', 'agent', 'orchestration'] },
  { name: 'agent-team-orchestrator', full_name: 'DeclanJeon/agent-team-orchestrator', description: 'Agent Team Orchestrator — multi-agent delegation & task boards', html_url: 'https://github.com/DeclanJeon/agent-team-orchestrator', stars: 0, topics: ['dsh-plugin', 'agent'] },
  { name: 'hermes-dashboard', full_name: 'Kori-x/hermes-dashboard', description: 'Hermes Dashboard — real-time session & tool usage monitoring', html_url: 'https://github.com/Kori-x/hermes-dashboard', stars: 0, topics: ['dsh-plugin', 'dashboard'] },
  { name: 'hermes-kanban', full_name: 'Kori-x/hermes-kanban', description: 'Hermes Kanban — persistent task board with dependency management', html_url: 'https://github.com/Kori-x/hermes-kanban', stars: 0, topics: ['dsh-plugin', 'kanban'] },
  { name: 'hermes-bot-mode', full_name: 'Kori-x/hermes-bot-mode', description: 'Hermes Bot Mode — multi-agent collaboration with @mention', html_url: 'https://github.com/Kori-x/hermes-bot-mode', stars: 0, topics: ['dsh-plugin', 'bot'] },
];

/** Find apps/dashboard/dist by walking up from the project dir. */
function resolveDashboardDir(projectDir: string): string {
  let dir = path.resolve(projectDir);
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'apps', 'dashboard', 'dist');
    if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(projectDir, '../../apps/dashboard/dist');
}

export function DashboardServer(ctx: Context, config: { port?: number; host?: string; dashboardDir?: string; authToken?: string } = {}) {
  const root = ctx.platform; // PlatformApp
  const cfg = ctx.platform.config;
  const port = config.port ?? cfg.server.port ?? 3001;
  const host = config.host ?? cfg.server.host ?? '0.0.0.0';
  const authToken = config.authToken ?? cfg.server.authToken;
  const dashboardDir = config.dashboardDir
    ? path.resolve(config.dashboardDir)
    : resolveDashboardDir(ctx.platform.projectDir);

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.map': 'application/json',
  };

  // ------------------------------------------------------------- routing

  function sendJson(res: http.ServerResponse, status: number, data: any): void {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  function readBody(req: http.IncomingMessage): Promise<any> {
    return new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
        if (raw.length > 5 * 1024 * 1024) reject(new Error('body too large'));
      });
      req.on('end', () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch {
          reject(new Error('invalid JSON body'));
        }
      });
      req.on('error', reject);
    });
  }

  function authorized(req: http.IncomingMessage): boolean {
    if (!authToken) return true;
    const header = req.headers.authorization || '';
    return header === `Bearer ${authToken}`;
  }

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!authorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    const method = req.method || 'GET';
    const parts = url.pathname.split('/').filter(Boolean); // e.g. ['api','agents','ceo','model']
    const apiIdx = parts.indexOf('api');
    const seg = parts.slice(apiIdx + 1);
    const svc = root.services as any;
    try {
      // -------------------------------------------------------- status
      if (seg[0] === 'status') {
        return sendJson(res, 200, {
          ok: true,
          projectName: cfg.projectName,
          version: cfg.version,
          startedAt: root.startedAt,
          uptimeMs: Date.now() - root.startedAt,
          agents: svc.agents.list().length,
          providers: svc.modelRouter.listProviders().length,
          plugins: svc.injector.list().length,
          skills: svc.skillManager.list().length,
          audit: svc.auditLog.getStats(),
        });
      }

      // -------------------------------------------------------- agents
      if (seg[0] === 'agents' && method === 'GET' && seg.length === 1) {
        const list = svc.agents.list().map((a: any) => ({
          id: a.id, name: a.name, role: a.role, description: a.description, captain: a.captain,
          provider: a.provider, model: a.model, skills: a.skills, preset: a.preset,
          status: a.status, phase: a.phase, queueDepth: a.queueDepth, currentTask: a.currentTask,
          lastActivity: a.lastActivity, paused: a.isPaused, tokens: a.tokenUsage,
          tools: a.tools.map((t: any) => t.name),
        }));
        return sendJson(res, 200, list);
      }
      if (seg[0] === 'agents' && method === 'POST' && seg.length === 1) {
        const body = await readBody(req);
        const agent = svc.agents.buildFromConfig(body);
        svc.agents.register(agent);
        return sendJson(res, 201, { ok: true, id: agent.id });
      }
      if (seg[0] === 'agents' && seg.length >= 2 && method === 'POST') {
        const id = seg[1];
        const action = seg[2] || '';
        const body = await readBody(req);
        if (action === 'model') {
          const updated = svc.agents.setModel(id, body.provider, body.model);
          return sendJson(res, 200, updated ? { ok: true } : { ok: false, error: 'agent not found' });
        }
        if (action === 'pause') return sendJson(res, 200, svc.agents.setPaused(id, true) ? { ok: true } : { ok: false });
        if (action === 'resume') return sendJson(res, 200, svc.agents.setPaused(id, false) ? { ok: true } : { ok: false });
        if (action === 'retry') {
          const ok = svc.agents.retry(id, body.delegationId);
          return sendJson(res, 200, { ok });
        }
        if (action === 'test') {
          const result = await svc.agents.testConnection(id);
          return sendJson(res, 200, result);
        }
        if (action === 'run') {
          const result = await svc.agents.runTask(id, String(body.text || ''), { taskId: body.taskId, source: 'dashboard' });
          return sendJson(res, 200, result);
        }
        return sendJson(res, 404, { ok: false, error: 'unknown agent action' });
      }
      if (seg[0] === 'agents' && seg.length === 2 && method === 'DELETE') {
        return sendJson(res, 200, { ok: svc.agents.unregister(seg[1]) });
      }

      // -------------------------------------------------------- providers
      if (seg[0] === 'providers' && method === 'GET' && seg.length === 1) {
        const list = svc.modelRouter.listProviders().map((p: any) => ({
          ...p, apiKey: p.apiKey ? maskKey(p.apiKey) : undefined,
          quota: svc.modelRouter.getQuota(p.id),
          breaker: svc.modelRouter.getBreaker(p.id),
        }));
        return sendJson(res, 200, list);
      }
      if (seg[0] === 'providers' && method === 'POST' && seg.length === 1) {
        const body = await readBody(req);
        const existing = svc.modelRouter.getProvider(body.id);
        const saved = svc.modelRouter.upsertProvider({
          ...existing,
          ...body,
          id: body.id || `custom-${Date.now().toString(36)}`,
          apiKey: body.apiKey && !body.apiKey.startsWith('••••') ? body.apiKey : existing?.apiKey,
        });
        return sendJson(res, 200, { ok: true, id: saved.id });
      }
      if (seg[0] === 'providers' && seg[1] && method === 'GET') {
        const id = seg[1];
        if (seg[2] === 'models') {
          try {
            const models = await svc.modelRouter.listModels(id);
            return sendJson(res, 200, { ok: true, models });
          } catch (err: any) {
            return sendJson(res, 200, { ok: false, models: [], error: err.message });
          }
        }
        return sendJson(res, 200, { ok: false, error: 'unknown provider route' });
      }
      if (seg[0] === 'providers' && seg[1] && seg[2] === 'test' && method === 'POST') {
        const body = await readBody(req);
        const result = await svc.modelRouter.testConnection(seg[1], body.model);
        return sendJson(res, 200, result);
      }
      if (seg[0] === 'providers' && seg[1] && seg[2] === 'reset' && method === 'POST') {
        svc.modelRouter.resetBreaker(seg[1]);
        return sendJson(res, 200, { ok: true });
      }
      if (seg[0] === 'providers' && seg[1] && method === 'DELETE') {
        return sendJson(res, 200, { ok: svc.modelRouter.removeProvider(seg[1]) });
      }

      // -------------------------------------------------------- plugins
      if (seg[0] === 'plugins' && method === 'GET' && seg.length === 1) {
        return sendJson(res, 200, svc.injector.list());
      }
      if (seg[0] === 'plugins' && seg[1] === 'market' && method === 'GET') {
        const q = url.searchParams.get('q') || 'agent';
        try {
          const gh = await fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(`topic:dsh-plugin ${q}`)}&sort=stars&per_page=12`, {
            headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'plugent' },
          });
          if (!gh.ok) return sendJson(res, 200, { ok: false, items: [], error: `github api ${gh.status}` });
          const data: any = await gh.json();
          return sendJson(res, 200, {
            ok: true,
            items: (data.items || []).map((r: any) => ({
              name: r.name, full_name: r.full_name, description: r.description,
              html_url: r.html_url, stars: r.stargazers_count, topics: r.topics || [],
            })),
          });
        } catch {
          // GitHub unreachable (offline / restricted network) → curated fallback
          return sendJson(res, 200, {
            ok: true,
            degraded: true,
            items: CURATED_PLUGINS.filter((p) => (p.full_name + p.description).toLowerCase().includes(q.toLowerCase())),
          });
        }
      }
      if (seg[0] === 'plugins' && seg[1] === 'install' && method === 'POST') {
        const body = await readBody(req);
        try {
          const record = await svc.injector.install(body.source);
          return sendJson(res, 200, { ok: true, plugin: record });
        } catch (err: any) {
          return sendJson(res, 200, { ok: false, error: err.message });
        }
      }
      if (seg[0] === 'plugins' && seg.length >= 3 && method === 'POST') {
        const name = decodeURIComponent(seg[1]);
        const action = seg[2];
        if (action === 'start') return sendJson(res, 200, { ok: svc.injector.start(name) });
        if (action === 'stop') return sendJson(res, 200, { ok: svc.injector.stop(name) });
        if (action === 'delete') return sendJson(res, 200, { ok: svc.injector.remove(name) });
        return sendJson(res, 404, { ok: false, error: 'unknown plugin action' });
      }

      // -------------------------------------------------------- skills
      if (seg[0] === 'skills' && method === 'GET' && seg.length === 1) {
        return sendJson(res, 200, svc.skillManager.list());
      }
      if (seg[0] === 'skills' && method === 'POST' && seg.length === 1) {
        const body = await readBody(req);
        const skill = svc.skillManager.create(body);
        return sendJson(res, 201, { ok: true, skill });
      }
      if (seg[0] === 'skills' && seg.length >= 2 && method === 'PUT') {
        const skill = svc.skillManager.update(seg[1], await readBody(req));
        return sendJson(res, 200, skill ? { ok: true, skill } : { ok: false });
      }
      if (seg[0] === 'skills' && seg.length >= 2 && method === 'DELETE') {
        return sendJson(res, 200, { ok: svc.skillManager.remove(seg[1]) });
      }
      if (seg[0] === 'skills' && seg.length >= 3 && (method === 'POST' || method === 'GET')) {
        const id = seg[1];
        const action = seg[2];
        if (action === 'toggle' && method === 'POST') {
          const skill = svc.skillManager.get(id);
          if (!skill) return sendJson(res, 404, { ok: false });
          const updated = svc.skillManager.setEnabled(id, !skill.enabled);
          return sendJson(res, 200, { ok: true, skill: updated });
        }
        if (action === 'preview') {
          const preview = svc.skillManager.preview(id);
          return sendJson(res, 200, preview || { ok: false });
        }
        if (action === 'run') {
          const body = await readBody(req);
          try {
            const result = await svc.skillManager.runRuntimeSkill(id, body.input, { agent: body.agentId });
            return sendJson(res, 200, { ok: true, result });
          } catch (err: any) {
            return sendJson(res, 200, { ok: false, error: err.message });
          }
        }
        return sendJson(res, 404, { ok: false });
      }

      // -------------------------------------------------------- team / delegation
      if (seg[0] === 'team' && method === 'GET') {
        const agents = svc.teamHub.listAgents();
        return sendJson(res, 200, { tree: svc.teamHub.getTree(), agents });
      }
      if (seg[0] === 'delegations' && method === 'GET') {
        const taskId = url.searchParams.get('taskId') || undefined;
        const agentId = url.searchParams.get('agentId') || undefined;
        return sendJson(res, 200, svc.teamHub.getDelegations({ taskId, agentId }));
      }
      if (seg[0] === 'delegations' && seg[1] === 'thread' && seg[2] && method === 'GET') {
        return sendJson(res, 200, svc.teamHub.getThread(seg[2]));
      }
      if (seg[0] === 'delegations' && seg[1] === 'retry' && method === 'POST') {
        const body = await readBody(req);
        const delegationId = body.delegationId || seg[2];
        const ok = svc.teamHub.retryHop(delegationId, body.agentId);
        return sendJson(res, 200, { ok });
      }

      // -------------------------------------------------------- tasks
      if (seg[0] === 'tasks' && method === 'GET') {
        return sendJson(res, 200, svc.teamHub.listTasks());
      }
      if (seg[0] === 'tasks' && method === 'POST' && seg.length === 1) {
        const task = svc.teamHub.createTask(await readBody(req));
        return sendJson(res, 201, { ok: true, task });
      }
      if (seg[0] === 'tasks' && seg[1] && method === 'POST') {
        const task = svc.teamHub.updateTask(seg[1], await readBody(req));
        return sendJson(res, 200, task ? { ok: true, task } : { ok: false });
      }

      // -------------------------------------------------------- audit / sessions / tokens
      if (seg[0] === 'audit' && method === 'GET') {
        const q = url.searchParams;
        const entries = svc.auditLog.query({
          types: q.get('types')?.split(',') || undefined,
          agentId: q.get('agentId') || undefined,
          taskId: q.get('taskId') || undefined,
          sessionId: q.get('sessionId') || undefined,
          limit: Number(q.get('limit')) || 300,
        });
        return sendJson(res, 200, { entries, stats: svc.auditLog.getStats() });
      }
      if (seg[0] === 'sessions' && method === 'GET') {
        const agentId = url.searchParams.get('agentId') || undefined;
        return sendJson(res, 200, svc.agents.getSessions(agentId));
      }
      if (seg[0] === 'tokens' && method === 'GET') {
        return sendJson(res, 200, svc.agents.getTokens());
      }

      // -------------------------------------------------------- templates
      if (seg[0] === 'templates' && method === 'GET') {
        const { AGENT_TEMPLATES, PRESETS, SKILL_TEMPLATES } = require('@plugent/runtime');
        return sendJson(res, 200, {
          agents: Object.values(AGENT_TEMPLATES).map((t: any) => ({ role: t.role, name: t.name, description: t.description, delegation: t.delegation, preset: t.preset, defaultSkills: t.defaultSkills })),
          presets: Object.values(PRESETS),
          skills: Object.values(SKILL_TEMPLATES).map((s: any) => ({ id: s.id, name: s.name, description: s.description, tools: s.tools })),
        });
      }

      // -------------------------------------------------------- demo
      if (seg[0] === 'demo' && seg[1] === 'run' && method === 'POST') {
        const body = await readBody(req);
        const text = body.text || 'Buatkan landing page untuk produk SaaS baru, lengkap dengan rencana pemasaran.';
        const result = await svc.agents.runTask(body.entryAgent || 'ceo', text, { source: 'dashboard' });
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { ok: false, error: `no route: ${method} ${url.pathname}` });
    } catch (err: any) {
      root.emit('system/log', { level: 'error', module: 'server', message: `api ${method} ${url.pathname}: ${err.message}`, ts: now() });
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // ------------------------------------------------------------- static

  function serveStatic(res: http.ServerResponse, urlPath: string): void {
    const safe = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
    let file = path.join(dashboardDir, safe);
    if (!file.startsWith(dashboardDir)) file = dashboardDir;
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(file, 'index.html');
    }
    if (!fs.existsSync(file)) {
      // SPA fallback
      const index = path.join(dashboardDir, 'index.html');
      if (fs.existsSync(index)) file = index;
      else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h1>Plugent API running</h1><p>Dashboard belum di-build. Jalankan <code>npm run build</code> atau buka endpoint API di <a href="/api/status">/api/status</a>.</p></body></html>');
        return;
      }
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(file).pipe(res);
  }

  // ------------------------------------------------------------- server

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
    } else {
      serveStatic(res, url.pathname);
    }
  });

  const wss = new WebSocketServer({ server, path: '/ws' });

  function broadcast(type: string, data: any): void {
    const payload = JSON.stringify({ type, data, ts: now() });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  }

  wss.on('connection', (ws, req) => {
    if (authToken) {
      const ok = new URL(req.url || '/', 'http://x').searchParams.get('token') === authToken;
      if (!ok) {
        ws.close(4001, 'unauthorized');
        return;
      }
    }
    // snapshot on connect
    const snapshot = buildSnapshot();
    ws.send(JSON.stringify({ type: 'snapshot', data: snapshot, ts: now() }));
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', ts: now() }));
      } catch { /* ignore */ }
    });
  });

  function buildSnapshot(): any {
    const svc = root.services as any;
    return {
      projectName: cfg.projectName,
      version: cfg.version,
      startedAt: root.startedAt,
      agents: svc.agents.list().map((a: any) => ({
        id: a.id, name: a.name, role: a.role, captain: a.captain, provider: a.provider, model: a.model,
        status: a.status, phase: a.phase, queueDepth: a.queueDepth, currentTask: a.currentTask,
        lastActivity: a.lastActivity, paused: a.isPaused, skills: a.skills, preset: a.preset, tokens: a.tokenUsage,
      })),
      team: svc.teamHub.listAgents(),
      providers: svc.modelRouter.listProviders().map((p: any) => ({ ...p, apiKey: p.apiKey ? maskKey(p.apiKey) : undefined })),
      plugins: svc.injector.list(),
      skills: svc.skillManager.list(),
      tasks: svc.teamHub.listTasks(),
      tokens: svc.agents.getTokens(),
    };
  }

  // broadcast all platform events to websocket clients
  const EVENT_TYPES: (keyof PlatformEvents)[] = [
    'agent/status', 'agent/message', 'agent/tool-call', 'agent/tool-result', 'agent/token-usage',
    'agent/error', 'agent/session', 'agent/registered', 'agent/removed',
    'delegation/new', 'delegation/update', 'task/update', 'mail/sent',
    'plugin/status', 'skill/status', 'provider/status', 'audit/context', 'system/log',
  ];
  for (const type of EVENT_TYPES) {
    root.on(type as any, (data: any) => broadcast(type as string, data));
  }

  ctx.on('ready', () => {
    server.listen(port, host, () => {
      ctx.emit('system/log', {
        level: 'info', module: 'server',
        message: `dashboard & API listening on http://${host}:${port} (ws /ws)`, ts: now(),
      });
    });
  });

  ctx.effect(() => () => {
    try {
      wss.close();
      server.close();
    } catch { /* ignore */ }
  });

  ctx.provide('dashboardServer', { port, broadcast, buildSnapshot });
}

DashboardServer.inject = ['platform'];
