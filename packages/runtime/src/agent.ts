/**
 * Agent — a single runtime agent.
 *
 * Loop: classify → LLM chat (with tools) → execute tool calls → audit everything
 * (system prompt, reasoning, tool calls & results, delegation, context injections).
 * Phases: processing / idle / awaiting-input / needs-approval.
 * Statuses: running / idle / error / api-limit / awaiting-approval.
 */

import type { Context } from '@plugent/kernel';
import { ChatMessage, ToolCall, JsonStore, now, uid } from '@plugent/forge';
import { Tool, ToolContext, toolToDef, ALL_TOOLS } from './tools';
import { AgentTemplate, SKILL_TEMPLATES } from './templates';
import { AgentInfo } from './types';

export interface RunOptions {
  taskId?: string;
  sessionId?: string;
  from?: string;
  delegationId?: string;
  hopIndex?: number;
  source?: 'user' | 'mail' | 'subagent' | 'retry' | 'telegram';
}

export interface RunResult {
  text: string;
  sessionId: string;
  taskId?: string;
  ok: boolean;
  error?: string;
}

interface AgentState {
  sessions: Record<string, Record<string, ChatMessage[]>>;
}

export class Agent {
  id: string;
  name: string;
  role: string;
  description?: string;
  captain?: string;
  provider: string;
  model: string;
  skills: string[];
  preset: string;
  status: 'running' | 'idle' | 'error' | 'api-limit' | 'awaiting-approval' = 'idle';
  phase: 'processing' | 'idle' | 'awaiting-input' | 'needs-approval' = 'idle';
  queue: any[] = [];
  currentTask?: string;
  lastActivity = now();
  sessionId?: string;
  tokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0 };
  systemPrompt: string;
  tools: Tool[] = [];
  error?: string;

  private running = false;
  private paused = false;

  constructor(
    readonly ctx: Context,
    readonly info: AgentInfo,
    readonly template: AgentTemplate,
    private readonly stateStore: JsonStore<AgentState>,
    private readonly env: Record<string, string>,
  ) {
    this.id = info.id;
    this.name = info.name;
    this.role = info.role;
    this.captain = info.captain;
    this.provider = info.provider;
    this.model = info.model;
    this.skills = info.skills;
    this.preset = info.preset;
    this.systemPrompt = template.systemPrompt(info);
    this.resolveTools();
  }

  /** Resolve the tool set from preset + skills + role. */
  private resolveTools(): void {
    const preset = PRESETS_LOOKUP[this.preset];
    const ids = new Set<string>([...(preset?.tools || [])]);
    for (const skillId of this.skills) {
      const template = SKILL_TEMPLATES[skillId];
      if (template) template.tools.forEach((t) => ids.add(t));
    }
    if (this.template.delegation) {
      ids.add('team.delegate');
      ids.add('team.message');
    }
    this.tools = [...ids].map((id) => ALL_TOOLS[id]).filter(Boolean);
  }

  get isCaptain(): boolean {
    return this.template.delegation;
  }

  get queueDepth(): number {
    return this.queue.length;
  }

  setStatus(status: Agent['status'], phase: Agent['phase'], extra: Partial<{ currentTask: string; error: string }> = {}): void {
    this.status = status;
    this.phase = phase;
    this.lastActivity = now();
    if (extra.currentTask !== undefined) this.currentTask = extra.currentTask;
    if (extra.error !== undefined) this.error = extra.error;
    this.ctx.emit('agent/status', {
      agentId: this.id,
      status: this.status,
      phase: this.phase,
      model: this.model,
      provider: this.provider,
      queueDepth: this.queueDepth,
      lastActivity: this.lastActivity,
      currentTask: this.currentTask,
      error: this.error,
    });
    this.ctx.platform.services.teamHub?.upsertAgent?.({
      id: this.id, name: this.name, role: this.role, captain: this.captain,
      provider: this.provider, model: this.model, skills: this.skills, preset: this.preset,
      status: this.status, phase: this.phase, queueDepth: this.queueDepth,
      currentTask: this.currentTask, lastActivity: this.lastActivity,
    });
  }

  /** The session history for this agent (persisted). */
  getSession(sessionId?: string): ChatMessage[] {
    const state = this.stateStore.load({ sessions: {} });
    const agentSessions = state.sessions[this.id] || {};
    if (!sessionId) {
      const keys = Object.keys(agentSessions);
      const last = keys[keys.length - 1];
      this.sessionId = last;
      return last ? agentSessions[last] : [];
    }
    this.sessionId = sessionId;
    return agentSessions[sessionId] || [];
  }

  persistSession(messages: ChatMessage[], sessionId: string): void {
    this.stateStore.update((state) => {
      if (!state.sessions[this.id]) state.sessions[this.id] = {};
      state.sessions[this.id][sessionId] = messages;
    }, { sessions: {} } as AgentState);
  }

  appendMessage(role: ChatMessage['role'], content: string): ChatMessage {
    const msg: ChatMessage = { role, content };
    const sessionId = this.sessionId || `sess_${this.id}_${Date.now().toString(36)}`;
    this.sessionId = sessionId;
    const messages = this.getSession(sessionId);
    messages.push(msg);
    this.persistSession(messages.slice(-40), sessionId);
    return msg;
  }

  emitMessage(role: ChatMessage['role'] | 'reasoning', content: string): void {
    this.ctx.emit('agent/message', {
      agentId: this.id, sessionId: this.sessionId, role: role as any, content, ts: now(),
    });
  }

  /** Receiver-side reconstruction: rephrase the delegated task in the receiver's own words. */
  async reconstruct(original: string, from: string): Promise<string> {
    try {
      const res = await this.ctx.platform.services.modelRouter.chat(this.provider, this.model, [
        { role: 'system', content: this.systemPrompt },
        { role: 'user', content: `Tugas dari ${from}:\n\n${original}\n\nTulis ulang tugas ini dengan kata-katamu sendiri (1-3 kalimat).` },
      ], undefined, { temperature: 0.2, maxTokens: 160 });
      const text = res.content.trim() || original;
      this.emitMessage('reasoning', `[rekonstruksi oleh penerima] ${text}`);
      return text;
    } catch {
      return original;
    }
  }

  async runTask(input: string, opts: RunOptions = {}): Promise<RunResult> {
    const taskId = opts.taskId || uid('task_');
    this.currentTask = input.slice(0, 160);
    this.setStatus('running', 'processing', { currentTask: input.slice(0, 160) });
    this.emitMessage('user', input);

    // audit: system prompt + context injection
    this.ctx.emit('audit/context', {
      agentId: this.id, taskId, kind: 'system-prompt', content: this.systemPrompt, ts: now(),
    });
    if (opts.from) {
      this.ctx.emit('audit/context', {
        agentId: this.id, taskId, kind: 'context-injection',
        content: `delegated from ${opts.from}${opts.delegationId ? ` (delegation ${opts.delegationId})` : ''}`, ts: now(),
      });
    }

    // fresh session per task unless the caller explicitly continues one
    // (a previous run's tool results must never leak into a new task)
    const sessionId = opts.sessionId || `sess_${this.id}_${Date.now().toString(36)}`;
    this.sessionId = sessionId;
    this.ctx.emit('agent/session', { agentId: this.id, sessionId, ts: now() });

    // receiver reconstruction (spec: "Pesan hasil rekonstruksi oleh penerima")
    if (opts.delegationId && opts.from) {
      const reconstructed = await this.reconstruct(input, opts.from);
      try {
        this.ctx.platform.services.teamHub.recordHopReconstruction?.(opts.delegationId, this.id, reconstructed);
      } catch { /* ignore */ }
    }

    const toolCtx: ToolContext = {
      ctx: this.ctx,
      agentId: this.id,
      sessionId,
      taskId,
      workspaceDir: this.ctx.platform.projectDir + '/workspace',
      env: this.env,
      delegate: this.isCaptain ? async (to, message, context) => {
        const { record, promise } = this.ctx.platform.services.teamHub.delegate(this.id, to, input, message, { taskId, context });
        try {
          const result = await promise;
          return { delegationId: record.id, result, ok: true };
        } catch (err: any) {
          return { delegationId: record.id, result: '', ok: false, error: err.message };
        }
      } : undefined,
      message: async (to, body) => {
        await this.ctx.platform.services.mailBridge.send(this.id, to, body, { subject: 'direct' });
      },
      spawnSubagent: async (task, subOpts) => {
        // model inheritance: child uses the parent's provider/model (no silent upgrade)
        const childId = `sub_${this.id}_${Date.now().toString(36).slice(-5)}`;
        const childRole = subOpts?.role || 'assistant';
        const childTemplate = AGENT_TEMPLATES_LOOKUP[childRole] || AGENT_TEMPLATES_LOOKUP['assistant'];
        const child = new Agent(
          this.ctx,
          {
            id: childId, name: `Subagent ${childRole}`, role: childRole, captain: this.id,
            provider: subOpts?.provider || this.provider,
            model: subOpts?.model || this.model,
            skills: ['file-editor'], preset: 'minimal', members: [],
          },
          childTemplate,
          this.stateStore,
          this.env,
        );
        this.ctx.platform.services.agents.register(child, { announce: false });
        this.ctx.emit('audit/context', {
          agentId: this.id, taskId, kind: 'subagent-scheduling',
          content: `spawned subagent ${childId} (role=${childRole}, model=${child.model} inherited from parent ${this.model})`, ts: now(),
        });
        const res = await child.runTask(task, { taskId, source: 'subagent' });
        if (!res.ok) throw new Error(res.error || 'subagent failed');
        return res.text;
      },
    };

    const tools = this.tools.map(toolToDef);
    const history = this.getSession(sessionId);
    // the user message must be part of the LLM context
    const messages: ChatMessage[] = [
      { role: 'system', content: this.systemPrompt },
      ...history,
      { role: 'user', content: input },
    ];
    let finalText = '';
    let lastError: Error | undefined;

    try {
      for (let step = 0; step < 12; step++) {
        this.setStatus('running', 'processing');
        const res = await this.ctx.platform.services.modelRouter.chat(this.provider, this.model, messages, tools, {
          temperature: 0.6,
        });

        this.recordUsage(res.usage);
        if (res.reasoning) this.emitMessage('reasoning', res.reasoning);
        if (res.content) {
          this.emitMessage('assistant', res.content);
          finalText = res.content;
          messages.push({ role: 'assistant', content: res.content });
        }

        if (!res.toolCalls?.length) break;

        for (const call of res.toolCalls) {
          this.emitMessage('assistant', `[tool_call] ${call.function.name} ${call.function.arguments}`);
          this.ctx.emit('agent/tool-call', {
            agentId: this.id, sessionId, taskId, tool: call.function.name, input: safeParse(call.function.arguments), ts: now(),
          });
          const t0 = Date.now();
          let output: any;
          let ok = true;
          try {
            output = await this.executeTool(call, toolCtx);
          } catch (err: any) {
            ok = false;
            output = { error: err.message };
          }
          const durationMs = Date.now() - t0;
          this.ctx.emit('agent/tool-result', {
            agentId: this.id, sessionId, taskId, tool: call.function.name, ok,
            output: typeof output === 'string' ? output.slice(0, 5000) : output, durationMs, ts: now(),
          });
          const toolResult = typeof output === 'string' ? output : JSON.stringify(output);
          messages.push({ role: 'assistant', content: '', tool_calls: [call] });
          messages.push({ role: 'tool', tool_call_id: call.id, content: toolResult.slice(0, 20_000) });
        }
      }

      // persist the conversation (minus the system prompt)
      this.persistSession(messages.slice(1).slice(-40), sessionId);

      // mark delegation hop complete when this run was a delegated task
      if (opts.delegationId && opts.from) {
        if (lastError) {
          this.ctx.platform.services.teamHub.failHop(opts.delegationId, this.id, lastError.message);
        } else {
          this.ctx.platform.services.teamHub.completeHop(opts.delegationId, opts.from, this.id, finalText);
        }
      }

      this.setStatus('idle', 'idle');
      return { text: finalText, sessionId, taskId, ok: true };
    } catch (err: any) {
      lastError = err;
      const isBreaker = err.name === 'ProviderBreakerError';
      this.error = err.message;
      this.ctx.emit('agent/error', { agentId: this.id, taskId, error: err.message, stack: err.stack, ts: now() });
      this.setStatus(isBreaker ? 'api-limit' : 'error', 'idle', { error: err.message });

      if (opts.delegationId && opts.from) {
        this.ctx.platform.services.teamHub.failHop(opts.delegationId, this.id, err.message);
      }
      return { text: '', sessionId, taskId, ok: false, error: err.message };
    }
  }

  private async executeTool(call: ToolCall, toolCtx: ToolContext): Promise<any> {
    const tool = this.tools.find((t) => t.name === call.function.name);
    if (!tool) throw new Error(`unknown tool: ${call.function.name}`);
    const args = safeParse(call.function.arguments);
    return tool.execute(args || {}, toolCtx);
  }

  private recordUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number }): void {
    this.tokenUsage.promptTokens += usage.promptTokens;
    this.tokenUsage.completionTokens += usage.completionTokens;
    this.tokenUsage.totalTokens += usage.totalTokens;
    this.tokenUsage.calls += 1;
    this.ctx.emit('agent/token-usage', {
      agentId: this.id, model: this.model, provider: this.provider,
      promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens, ts: now(),
    });
  }

  /** Process queued mail messages one at a time. */
  async pump(): Promise<void> {
    if (this.running || this.paused) return;
    const msg = this.ctx.platform.services.mailBridge.next(this.id);
    if (!msg) return;
    this.running = true;
    try {
      await this.runTask(msg.body, {
        taskId: msg.meta?.taskId,
        from: msg.from,
        delegationId: msg.meta?.delegationId,
        hopIndex: msg.meta?.hopIndex,
        source: msg.meta?.retry ? 'retry' : 'mail',
      });
    } catch (err: any) {
      this.ctx.emit('system/log', { level: 'error', module: 'agent', message: `${this.id} pump error: ${err.message}`, ts: now() });
    } finally {
      this.ctx.platform.services.mailBridge.ack(msg.id);
      this.running = false;
      setImmediate(() => this.pump());
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) this.setStatus('awaiting-approval', 'needs-approval');
    else this.setStatus('idle', 'idle');
  }

  get isPaused(): boolean {
    return this.paused;
  }
}

// lookup tables (avoid circular imports at module top-level)
import { AGENT_TEMPLATES, PRESETS } from './templates';
const AGENT_TEMPLATES_LOOKUP: Record<string, AgentTemplate> = { ...AGENT_TEMPLATES };
const PRESETS_LOOKUP: Record<string, any> = { ...PRESETS };
PRESETS_LOOKUP['default'] = PRESETS_LOOKUP['standard'];

function safeParse(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return { _raw: s };
  }
}
