/**
 * AgentRuntime — registers agents, manages their lifecycle, resolves
 * provider/model, and connects them to TeamHub + MailBridge.
 *
 * Everything is pluggable:
 *   - agent templates (CEO/CTO/CMO/Dev/QA/PO) come from templates.ts
 *   - skills come from SkillManager (seeded from templates + config)
 *   - providers/models come from ModelRouter (switchable at runtime)
 */

import type { Context, AgentConfig } from '@plugent/kernel';
import { JsonStore, now } from '@plugent/forge';
import { Agent, RunOptions } from './agent';
import { AGENT_TEMPLATES, defaultSkillTemplates } from './templates';
import { Tool } from './tools';

export { Agent } from './agent';
export type { RunOptions, RunResult } from './agent';
export * from './tools';
export * from './templates';

export interface AgentsService {
  list(): Agent[];
  get(id: string): Agent | undefined;
  register(agent: Agent, opts?: { announce?: boolean }): void;
  unregister(id: string): boolean;
  buildFromConfig(cfg: AgentConfig, parent?: Agent): Agent;
  runTask(id: string, text: string, opts?: RunOptions): Promise<{ ok: boolean; text: string; error?: string }>;
  retry(agentId: string, delegationId: string): boolean;
  setModel(id: string, provider: string, model: string): Agent | undefined;
  setPaused(id: string, paused: boolean): Agent | undefined;
  testConnection(id: string): Promise<any>;
  getTokens(): Record<string, { promptTokens: number; completionTokens: number; totalTokens: number; calls: number }>;
  getSessions(id?: string): Record<string, any>;
  defaultProvider(): string;
  defaultModel(provider: string): string;
}

export function AgentRuntime(ctx: Context, _config: any = {}) {
  const root = ctx.platform; // PlatformApp — services via root.services.*
  const stateStore = new JsonStore<any>(ctx.platform.projectDir + '/data/sessions.json');
  const tokenStore = new JsonStore<Record<string, any>>(ctx.platform.projectDir + '/data/tokens.json');
  const agents = new Map<string, Agent>();

  function defaultProvider(): string {
    const providers = root.services.modelRouter.listProviders();
    const enabled = providers.filter((p) => p.enabled);
    if (enabled.length) {
      const nonMock = enabled.find((p) => p.type !== 'mock');
      return nonMock?.id || enabled[0].id;
    }
    return 'mock';
  }

  function defaultModel(provider: string): string {
    const p = root.services.modelRouter.getProvider(provider);
    if (!p) return 'default';
    if (p.type === 'mock') return 'mock-1';
    if (p.type === 'anthropic') return 'claude-sonnet-4-20250514';
    switch (provider) {
      case 'openai': return 'gpt-4o-mini';
      case 'qwen': return 'qwen-plus';
      case 'gemini': return 'gemini-2.0-flash';
      case 'grok': return 'grok-2-latest';
      default: return 'default';
    }
  }

  function buildFromConfig(cfg: AgentConfig, parent?: Agent): Agent {
    const template = AGENT_TEMPLATES[cfg.role] || AGENT_TEMPLATES['assistant'];
    // model inheritance: child inherits parent's provider/model (no silent upgrade)
    const provider = cfg.provider || parent?.provider || defaultProvider();
    const model = cfg.model || parent?.model || defaultModel(provider);
    const captain = cfg.captain || parent?.id;
    const members = [...agents.values()].filter((a) => a.captain === cfg.id).map((a) => a.id);
    const agent = new Agent(
      ctx.platform.ctx,
      {
        id: cfg.id,
        name: cfg.name || template.name,
        role: cfg.role || 'assistant',
        captain,
        members,
        provider,
        model,
        skills: cfg.skills?.length ? cfg.skills : template.defaultSkills,
        preset: cfg.preset || template.preset,
      },
      template,
      stateStore,
      ctx.platform.env,
    );
    return agent;
  }

  function register(agent: Agent, opts: { announce?: boolean } = { announce: true }) {
    const prev = agents.get(agent.id);
    if (prev && prev !== agent) {
      root.services.mailBridge.setOnline(prev.id, false);
    }
    agents.set(agent.id, agent);
    root.services.mailBridge.setOnline(agent.id, true);
    agent.setStatus('idle', 'idle');
    if (opts.announce !== false) {
      root.emit('agent/registered', { agentId: agent.id, ts: now() });
      root.emit('system/log', { level: 'info', module: 'runtime', message: `agent ${agent.id} (${agent.role}) online — model ${agent.model} @ ${agent.provider}`, ts: now() });
    }
  }

  function unregister(id: string): boolean {
    const agent = agents.get(id);
    if (!agent) return false;
    root.services.mailBridge.setOnline(id, false);
    agents.delete(id);
    root.services.teamHub.removeAgent(id);
    root.emit('agent/removed', { agentId: id, ts: now() });
    return true;
  }

  async function runTask(id: string, text: string, opts: RunOptions = {}): Promise<{ ok: boolean; text: string; error?: string }> {
    const agent = agents.get(id);
    if (!agent) return { ok: false, text: '', error: `agent "${id}" not found` };
    if (agent.isPaused) {
      return { ok: false, text: '', error: `agent "${id}" is paused (awaiting approval)` };
    }
    const classification = root.services.modelRouter.classifyTask(text);
    root.emit('audit/context', {
      agentId: id, taskId: opts.taskId, kind: 'task-classification',
      content: `first-message classification: ${classification}`, ts: now(),
    });
    const result = await agent.runTask(text, { ...opts, source: opts.source || 'user' });
    // root completion → update task status (done / partial)
    if (result.ok && result.taskId) {
      const task = root.services.teamHub.getTask(result.taskId);
      if (task && task.assignee === id) {
        root.services.teamHub.markRootCompleted(result.taskId, result.text);
      }
    }
    return { ok: result.ok, text: result.text, error: result.error };
  }

  function retry(agentId: string, delegationId: string): boolean {
    const agent = agents.get(agentId);
    if (!agent) return false;
    return root.services.teamHub.retryHop(delegationId, agentId);
  }

  function setModel(id: string, provider: string, model: string) {
    const agent = agents.get(id);
    if (!agent) return undefined;
    agent.provider = provider;
    agent.model = model;
    agent.setStatus(agent.status, agent.phase);
    root.emit('system/log', {
      level: 'info', module: 'runtime',
      message: `agent ${id} switched to ${provider}/${model}`, ts: now(),
    });
    return agent;
  }

  function setPaused(id: string, paused: boolean) {
    const agent = agents.get(id);
    if (!agent) return undefined;
    agent.setPaused(paused);
    return agent;
  }

  async function testConnection(id: string): Promise<any> {
    const agent = agents.get(id);
    if (!agent) return { ok: false, error: 'agent not found' };
    const res = await root.services.modelRouter.testConnection(agent.provider, agent.model);
    return { ...res, agentId: id, provider: agent.provider, model: agent.model };
  }

  function getTokens() {
    const out: Record<string, any> = {};
    for (const [id, agent] of agents) {
      out[id] = { ...agent.tokenUsage };
    }
    // merge persisted totals
    const persisted = tokenStore.load({});
    for (const [id, totals] of Object.entries(persisted)) {
      if (!out[id]) out[id] = totals;
    }
    return out;
  }

  function getSessions(id?: string) {
    const state = stateStore.load({ sessions: {} });
    if (id) return state.sessions[id] || {};
    return state.sessions;
  }

  const service: AgentsService = {
    list: () => [...agents.values()],
    get: (id) => agents.get(id),
    register,
    unregister,
    buildFromConfig,
    runTask,
    retry,
    setModel,
    setPaused,
    testConnection,
    getTokens,
    getSessions,
    defaultProvider,
    defaultModel,
  };

  ctx.platform.provideService('agents', service);

  // ------------------------------------------------------------- wiring

  // seed skills from templates (once)
  ctx.on('ready', () => {
    const existing = root.services.skillManager.list();
    if (!existing.length) {
      root.services.skillManager.seed(defaultSkillTemplates());
    } else {
      // make sure template skills exist
      root.services.skillManager.seed(defaultSkillTemplates().filter((t) => !existing.some((s: any) => s.id === t.id)));
    }

    // register agents from config
    const config = ctx.platform.config;
    const parents = new Map<string, Agent>();
    // captains first, then members (topological by captain reference)
    const byCaptain = new Map<string, AgentConfig[]>();
    for (const cfg of config.agents || []) {
      if (!cfg.enabled && cfg.enabled !== undefined && cfg.enabled === false) continue;
      const key = cfg.captain || '';
      byCaptain.set(key, [...(byCaptain.get(key) || []), cfg]);
    }
    const registerLevel = (captainId: string | undefined, depth = 0) => {
      if (depth > 6) return;
      for (const cfg of byCaptain.get(captainId || '') || []) {
        const parent = captainId ? parents.get(captainId) : undefined;
        const agent = buildFromConfig(cfg, parent);
        parents.set(agent.id, agent);
        register(agent);
        registerLevel(agent.id, depth + 1);
      }
    };
    registerLevel(undefined);
    for (const agent of service.list()) {
      agent.setStatus('idle', 'idle');
    }
  });

  // deliver queued mail to agents when they come online
  ctx.on('agent/registered', (data) => {
    root.services.mailBridge.setOnline(data.agentId, true);
    // flush any persisted queue
    root.services.mailBridge.deliver(data.agentId);
  });

  // pump agents when mail arrives
  ctx.on('mail/sent', (data) => {
    const agent = agents.get(data.to);
    if (agent) {
      agent.queue.push(data.id);
      agent.setStatus('idle', 'awaiting-input');
      setImmediate(() => agent.pump());
    }
  });

  // persist token usage periodically
  const timer = setInterval(() => {
    const totals: Record<string, any> = {};
    for (const [id, agent] of agents) {
      totals[id] = { ...agent.tokenUsage };
    }
    tokenStore.save(totals);
  }, 15_000);
  ctx.effect(() => {
    const totals: Record<string, any> = {};
    for (const [id, agent] of agents) {
      totals[id] = { ...agent.tokenUsage };
    }
    tokenStore.save(totals);
    return () => clearInterval(timer);
  });

  return service;
}

AgentRuntime.inject = ['platform'];
