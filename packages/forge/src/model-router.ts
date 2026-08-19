/**
 * ModelRouter — dsh-forge component (reimplemented).
 *
 * Multi-provider model delegation:
 *   - list models from any provider's /v1/models endpoint
 *   - call any provider/model through one unified chat() API
 *   - rate-limit header parsing → quota tracking
 *   - circuit breaker (open at threshold usage, cooldown window)
 *   - task-aware first-message classification (spec/plan/react/weak)
 *
 * Providers: OpenAI, Anthropic (native), Qwen, Google Gemini (OpenAI-compatible
 * endpoint), Grok, Custom (any OpenAI-compatible base URL), Mock (keyless demo).
 */

import type { Context } from '@plugent/kernel';
import { ProviderConfig } from '@plugent/kernel';
import { JsonStore, uid, now, clamp } from './util';

// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

export interface ChatResult {
  provider: string;
  model: string;
  content: string;
  reasoning?: string;
  toolCalls: ToolCall[];
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  raw?: any;
  finishReason?: string;
}

export interface ProviderQuota {
  provider: string;
  remaining?: number;
  limit?: number;
  resetAt?: number;
  usedRatio?: number;
}

export class ProviderBreakerError extends Error {
  constructor(
    readonly provider: string,
    readonly reason: string,
    readonly cooldownMs: number,
  ) {
    super(`Circuit breaker OPEN for provider "${provider}": ${reason}. Cooldown ${cooldownMs}ms.`);
    this.name = 'ProviderBreakerError';
  }
}

export class ProviderApiError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Provider "${provider}" returned HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = 'ProviderApiError';
  }
}

// ---------------------------------------------------------------------------

export const BUILTIN_PROVIDERS: Record<string, ProviderConfig> = {
  openai: {
    id: 'openai', name: 'OpenAI', type: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1', tier: 'premium', enabled: false,
  },
  anthropic: {
    id: 'anthropic', name: 'Anthropic', type: 'anthropic',
    baseUrl: 'https://api.anthropic.com', tier: 'premium', enabled: false,
  },
  qwen: {
    id: 'qwen', name: 'Qwen (DashScope)', type: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', tier: 'medium', enabled: false,
  },
  gemini: {
    id: 'gemini', name: 'Google Gemini', type: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', tier: 'medium', enabled: false,
  },
  grok: {
    id: 'grok', name: 'Grok (xAI)', type: 'openai-compatible',
    baseUrl: 'https://api.x.ai/v1', tier: 'premium', enabled: false,
  },
  mock: {
    id: 'mock', name: 'Mock (keyless demo)', type: 'mock',
    baseUrl: 'mock://local', tier: 'cheap', enabled: true,
    note: 'Deterministic scripted provider for demos & tests. No API key needed.',
  },
};

export interface ModelInfo {
  id: string;
  owned_by?: string;
  provider: string;
}

interface BreakerState {
  status: 'closed' | 'open' | 'half-open';
  openedAt?: number;
  reason?: string;
  cooldownMs: number;
}

interface RouterState {
  providers: Record<string, ProviderConfig>;
  quotas: Record<string, ProviderQuota>;
}

// ---------------------------------------------------------------------------

export function ModelRouter(ctx: Context, config: { providers?: Record<string, ProviderConfig> } = {}) {
  const store = new JsonStore<RouterState>(ctx.platform.projectDir + '/data/model-router.json');
  const state = store.load({
    providers: { ...BUILTIN_PROVIDERS, ...(config.providers || {}) },
    quotas: {},
  } as RouterState);

  const breakers = new Map<string, BreakerState>();
  const pending = new Map<string, Promise<any>>();

  function breakerFor(provider: string): BreakerState {
    let b = breakers.get(provider);
    if (!b) {
      b = {
        status: 'closed',
        cooldownMs: ctx.platform.config.circuitBreaker?.cooldownMs ?? 120_000,
      };
      breakers.set(provider, b);
    }
    // auto half-open after cooldown
    if (b.status === 'open' && b.openedAt && Date.now() - b.openedAt >= b.cooldownMs) {
      b.status = 'half-open';
      emitStatus(provider, b);
    }
    return b;
  }

  function emitStatus(provider: string, b: BreakerState) {
    const quota = state.quotas[provider];
    ctx.emit('provider/status', {
      provider,
      status: b.status === 'open' ? 'api-limit' : 'ok',
      remaining: quota?.remaining,
      resetAt: quota?.resetAt,
      breaker: b.status,
      ts: now(),
    });
  }

  function checkBreaker(provider: string): void {
    const b = breakerFor(provider);
    if (b.status === 'open') {
      throw new ProviderBreakerError(provider, b.reason || 'quota exceeded', b.cooldownMs);
    }
  }

  function trackRateLimit(provider: string, headers: Headers): void {
    const get = (...names: string[]) => {
      for (const n of names) {
        const v = headers.get(n);
        if (v !== null && v !== '') return v;
      }
      return null;
    };
    const remainingRaw = get('x-ratelimit-remaining-requests', 'x-ratelimit-remaining-tokens', 'ratelimit-remaining', 'x-ratelimit-remaining');
    const limitRaw = get('x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens', 'ratelimit-limit', 'x-ratelimit-limit');
    const resetRaw = get('x-ratelimit-reset-requests', 'ratelimit-reset', 'x-ratelimit-reset', 'retry-after');
    if (remainingRaw === null && limitRaw === null && resetRaw === null) return;

    const quota: ProviderQuota = state.quotas[provider] || { provider };
    if (remainingRaw !== null) {
      const remaining = Number(remainingRaw);
      if (!Number.isNaN(remaining)) quota.remaining = remaining;
    }
    if (limitRaw !== null) {
      const limit = Number(limitRaw);
      if (!Number.isNaN(limit)) quota.limit = limit;
    }
    if (resetRaw !== null) {
      const reset = Number(resetRaw);
      if (!Number.isNaN(reset)) {
        // could be epoch seconds or seconds-from-now
        quota.resetAt = reset > 1_000_000_000_000 ? reset : Date.now() + reset * 1000;
      }
    }
    if (quota.limit && quota.remaining !== undefined) {
      quota.usedRatio = clamp(1 - quota.remaining / quota.limit, 0, 1);
    }
    state.quotas[provider] = quota;
    store.save(state);

    // circuit breaker: open when used >= threshold (default 80%)
    const threshold = ctx.platform.config.circuitBreaker?.threshold ?? 0.8;
    const b = breakerFor(provider);
    if (quota.usedRatio !== undefined && quota.usedRatio >= threshold) {
      if (b.status === 'closed') {
        b.status = 'open';
        b.openedAt = Date.now();
        b.reason = `quota used ${Math.round(quota.usedRatio * 100)}% (>= ${Math.round(threshold * 100)}%)`;
        emitStatus(provider, b);
      }
    } else if (b.status === 'open' && b.openedAt && Date.now() - b.openedAt >= b.cooldownMs) {
      b.status = 'half-open';
      emitStatus(provider, b);
    }
  }

  // ---------------------------------------------------------------- LLM calls

  async function openAiChat(
    provider: ProviderConfig,
    model: string,
    messages: ChatMessage[],
    tools?: ToolDef[],
    opts: { temperature?: number; maxTokens?: number } = {},
  ): Promise<ChatResult> {
    checkBreaker(provider.id);
    const base = provider.baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        temperature: opts.temperature ?? 0.7,
        ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      }),
    });
    trackRateLimit(provider.id, res.headers);
    if (!res.ok) {
      const body = await res.text();
      emitStatus(provider.id, breakerFor(provider.id));
      throw new ProviderApiError(provider.id, res.status, body);
    }
    const data: any = await res.json();
    const choice = data.choices?.[0]?.message || {};
    const usage = data.usage || {};
    emitStatus(provider.id, breakerFor(provider.id));
    return {
      provider: provider.id,
      model,
      content: choice.content || '',
      reasoning: choice.reasoning_content || choice.reasoning || undefined,
      toolCalls: (choice.tool_calls || []).map((tc: any) => ({
        id: tc.id || uid('tc_'),
        type: 'function',
        function: { name: tc.function?.name || '', arguments: tc.function?.arguments || '{}' },
      })),
      usage: {
        promptTokens: usage.prompt_tokens || 0,
        completionTokens: usage.completion_tokens || 0,
        totalTokens: usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
      },
      raw: data,
      finishReason: data.choices?.[0]?.finish_reason,
    };
  }

  // ---- Anthropic native adapter (converted to the OpenAI message shape) ----

  function toAnthropicMessages(messages: ChatMessage[]) {
    const out: any[] = [];
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'tool') {
        // tool result → append to last user block
        const last = out[out.length - 1];
        const block = {
          type: 'tool_result',
          tool_use_id: m.tool_call_id,
          content: m.content,
        };
        if (last && last.role === 'user') {
          if (Array.isArray(last.content)) last.content.push(block);
          else last.content = [{ type: 'text', text: last.content }, block];
        } else {
          out.push({ role: 'user', content: [block] });
        }
        continue;
      }
      if (m.role === 'assistant' && m.tool_calls?.length) {
        const content: any[] = [];
        if (m.content) content.push({ type: 'text', text: m.content });
        for (const tc of m.tool_calls) {
          content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: JSON.parse(tc.function.arguments || '{}') });
        }
        out.push({ role: 'assistant', content });
        continue;
      }
      const last = out[out.length - 1];
      if (last && last.role === m.role && typeof last.content === 'string' && m.role !== 'assistant') {
        last.content += '\n\n' + m.content;
      } else {
        out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
      }
    }
    return out;
  }

  async function anthropicChat(
    provider: ProviderConfig,
    model: string,
    messages: ChatMessage[],
    tools?: ToolDef[],
    opts: { temperature?: number; maxTokens?: number } = {},
  ): Promise<ChatResult> {
    checkBreaker(provider.id);
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const base = provider.baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': provider.apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: opts.maxTokens ?? 2048,
        system: system || undefined,
        messages: toAnthropicMessages(messages),
        ...(tools?.length
          ? { tools: tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })) }
          : {}),
        temperature: opts.temperature ?? 0.7,
      }),
    });
    trackRateLimit(provider.id, res.headers);
    if (!res.ok) {
      const body = await res.text();
      emitStatus(provider.id, breakerFor(provider.id));
      throw new ProviderApiError(provider.id, res.status, body);
    }
    const data: any = await res.json();
    const toolCalls: ToolCall[] = [];
    let content = '';
    for (const block of data.content || []) {
      if (block.type === 'text') content += block.text;
      if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input || {}) },
        });
      }
    }
    const usage = data.usage || {};
    emitStatus(provider.id, breakerFor(provider.id));
    return {
      provider: provider.id,
      model,
      content,
      toolCalls,
      usage: {
        promptTokens: usage.input_tokens || 0,
        completionTokens: usage.output_tokens || 0,
        totalTokens: (usage.input_tokens || 0) + (usage.output_tokens || 0),
      },
      raw: data,
      finishReason: data.stop_reason,
    };
  }

  // ---- Mock provider (scripted, deterministic, keyless) ----
  //
  // The mock is *tool-result aware*: it inspects the full message history, so
  // captains delegate in phases (1 delegation per iteration) and compose their
  // final summary once all delegated results are back. This keeps the demo
  // deterministic while exercising the real delegation/tool machinery.

  function mockChat(provider: ProviderConfig, model: string, messages: ChatMessage[], tools?: ToolDef[]): ChatResult {
    const toolNames = new Set((tools || []).map((t) => t.function.name));
    const system = messages.find((m) => m.role === 'system')?.content || '';
    const roleMatch = system.match(/AGENT ROLE: (\S+)/);
    const role = roleMatch ? roleMatch[1] : 'assistant';
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const text = lastUser?.content || '';
    const hasTool = (name: string) => toolNames.has(name);
    const toolCalls: ToolCall[] = [];

    const mk = (name: string, args: any) => ({
      id: uid('tc_'),
      type: 'function' as const,
      function: { name, arguments: JSON.stringify(args) },
    });

    // delegation results returned to this agent (tool results carrying delegationId)
    const delResults = messages
      .filter((m) => m.role === 'tool')
      .map((m) => {
        try {
          const parsed = JSON.parse(m.content);
          return parsed && typeof parsed === 'object' && parsed.delegationId ? parsed : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const delErrors = delResults.filter((r: any) => r.ok === false);
    const anyToolResults = messages.some((m) => m.role === 'tool');

    // ---------------- captains: phase-based delegation ----------------

    if (role === 'ceo') {
      if (hasTool('team.delegate')) {
        if (!delResults.length) {
          // phase 1: delegate technical work to CTO
          toolCalls.push(mk('team.delegate', {
            to: 'cto', message: `Tugas teknis untuk CTO: ${truncate(text, 200)}\n\nKonteks: diminta oleh CEO atas nama user.`, context: 'technical review',
          }));
          return { provider: provider.id, model, content: 'Saya delegasikan aspek teknis ke CTO terlebih dahulu.', toolCalls, usage: mockUsage(text), finishReason: 'tool_calls' };
        }
        if (delResults.length === 1 && !delErrors.length) {
          // phase 2: delegate marketing to CMO
          toolCalls.push(mk('team.delegate', {
            to: 'cmo', message: `Tugas pemasaran untuk CMO: ${truncate(text, 200)}\n\nKonteks: diminta oleh CEO atas nama user.`, context: 'marketing plan',
          }));
          return { provider: provider.id, model, content: 'Aspek teknis selesai. Sekarang saya delegasikan aspek pemasaran ke CMO.', toolCalls, usage: mockUsage(text), finishReason: 'tool_calls' };
        }
        // phase 3: all results back → compose final answer
        if (delErrors.length) {
          const detail = delErrors.map((r: any) => `${r.delegationId}: ${r.error}`).join('\n');
          const okParts = delResults.filter((r: any) => r.ok !== false).map((r: any) => r.result).filter(Boolean);
          return {
            provider: provider.id, model,
            content: `⚠️ *Partial Completion* — sebagian anggota tim mengalami error:\n${detail}\n\nBerhasil:\n${okParts.join('\n---\n')}\n\nSaya akan melaporkan status parsial ke user.`,
            toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
          };
        }
        const parts = delResults.map((r: any) => r.result).filter(Boolean);
        return {
          provider: provider.id, model,
          content: `Ringkasan akhir dari tim untuk: "${truncate(text, 120)}"\n\n${parts.join('\n\n---\n\n')}`,
          toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
        };
      }
      return { provider: provider.id, model, content: roleResponse('ceo', text), toolCalls: [], usage: mockUsage(text), finishReason: 'stop' };
    }

    if (role === 'cto') {
      if (hasTool('team.delegate')) {
        if (!delResults.length) {
          const wantsCode = /code|kode|implement|build|bug|fix|app|api|backend|frontend|program|script|landing|website|sistem|aplikasi|develop/i.test(text);
          if (wantsCode) {
            toolCalls.push(mk('team.delegate', {
              to: 'dev', message: `Implementasi teknis: ${truncate(text, 200)}`, context: 'implementation',
            }));
            return { provider: provider.id, model, content: 'Saya delegasikan implementasi ke Dev Agent.', toolCalls, usage: mockUsage(text), finishReason: 'tool_calls' };
          }
        } else if (delErrors.length) {
          return {
            provider: provider.id, model,
            content: `⚠️ Dev mengalami error: ${delErrors[0].error}\n\nSaya merangkum status parsial untuk CEO.`,
            toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
          };
        } else {
          return {
            provider: provider.id, model,
            content: `Hasil dari Dev:\n\n${delResults[0].result}`,
            toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
          };
        }
      }
      return { provider: provider.id, model, content: roleResponse('cto', text), toolCalls: [], usage: mockUsage(text), finishReason: 'stop' };
    }

    if (role === 'cmo') {
      if (hasTool('team.delegate')) {
        if (!delResults.length) {
          const wantsContent = /market|marketing|content|konten|brand|promo|kampanye|campaign|sosial|social|iklan|audiens|landing/i.test(text);
          if (wantsContent) {
            toolCalls.push(mk('team.delegate', {
              to: 'content', message: `Buat materi konten: ${truncate(text, 200)}`, context: 'content creation',
            }));
            return { provider: provider.id, model, content: 'Saya delegasikan pembuatan konten ke Content Agent.', toolCalls, usage: mockUsage(text), finishReason: 'tool_calls' };
          }
        } else if (delErrors.length) {
          return {
            provider: provider.id, model,
            content: `⚠️ Content mengalami error: ${delErrors[0].error}\n\nSaya merangkum status parsial untuk CEO.`,
            toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
          };
        } else {
          return {
            provider: provider.id, model,
            content: `Hasil dari Content:\n\n${delResults[0].result}`,
            toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
          };
        }
      }
      return { provider: provider.id, model, content: roleResponse('cmo', text), toolCalls: [], usage: mockUsage(text), finishReason: 'stop' };
    }

    // ---------------- leaf agents ----------------

    if (role === 'dev' || role === 'qa' || role === 'content' || role === 'social' || role === 'product-owner' || role === 'assistant') {
      if (!anyToolResults && /tulis|write|create|buat file|file|code|kode|script/i.test(text) && (hasTool('file.write') || hasTool('file.edit'))) {
        const tool = hasTool('file.write') ? 'file.write' : 'file.edit';
        toolCalls.push(mk(tool, { path: `artifacts/${slug(role)}-output.txt`, content: `Hasil ${role}:\n${text.slice(0, 500)}` }));
        return { provider: provider.id, model, content: 'Saya tuliskan hasilnya ke file.', toolCalls, usage: mockUsage(text), finishReason: 'tool_calls' };
      }
      if (anyToolResults) {
        const lastTool = [...messages].reverse().find((m) => m.role === 'tool');
        let filePath = '';
        try {
          filePath = JSON.parse(lastTool?.content || '{}')?.path || '';
        } catch { /* ignore */ }
        return {
          provider: provider.id, model,
          content: `Selesai. Hasil saya sudah ditulis ke \`${filePath || 'artifacts/'}\` di workspace.\n\n${roleResponse(role, text)}`,
          toolCalls: [], usage: mockUsage(text), finishReason: 'stop',
        };
      }
      return { provider: provider.id, model, content: roleResponse(role, text), toolCalls: [], usage: mockUsage(text), finishReason: 'stop' };
    }

    return { provider: provider.id, model, content: roleResponse(role, text), toolCalls: [], usage: mockUsage(text), finishReason: 'stop' };
  }

  function roleResponse(role: string, text: string): string {
    const t = truncate(text, 160);
    const byRole: Record<string, string> = {
      ceo: `[CEO] Tugas diterima: "${t}". Saya selaku orchestrator akan mengarahkan anggota tim yang tepat, memastikan delegasi teraudit, dan menyusun jawaban akhir untuk user.`,
      cto: `[CTO] Evaluasi teknis untuk: "${t}". Saya akan menilai arsitektur, risiko, dan menurunkan tugas implementasi ke Dev Agent.`,
      cmo: `[CMO] Strategi untuk: "${t}". Saya akan menyusun rencana pemasaran dan menurunkan eksekusi ke Content/Social Agent.`,
      dev: `[Dev] Implementasi untuk: "${t}". Saya akan menulis kode, menjalankan pengujian, dan melaporkan hasil secara konkret.`,
      qa: `[QA] Pengujian untuk: "${t}". Saya akan menyusun skenario uji, mengecek kualitas, dan melaporkan temuan.`,
      content: `[Content] Materi untuk: "${t}". Saya akan menyusun draf konten yang menarik dan sesuai arahan.`,
      social: `[Social] Rencana sosial media untuk: "${t}". Saya akan menyusun kalender konten dan copy untuk tiap kanal.`,
      'product-owner': `[PO] Backlog untuk: "${t}". Saya akan memprioritaskan requirement dan menyusun user stories.`,
      assistant: `[Assistant] Menjawab: "${t}"`,
    };
    return byRole[role] || `[${role}] Memproses: "${t}"`;
  }

  function mockUsage(text: string) {
    const n = Math.max(40, Math.round(text.length / 3));
    return {
      promptTokens: n,
      completionTokens: Math.max(30, Math.round(n / 2)),
      totalTokens: n + Math.max(30, Math.round(n / 2)),
    };
  }

  function truncate(s: string, n: number): string {
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function slug(s: string): string {
    return s.replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-+|-+$/g, '');
  }

  // ------------------------------------------------------------------ service

  const service = {
    /** List all providers. */
    listProviders(): ProviderConfig[] {
      return Object.values(state.providers);
    },

    getProvider(id: string): ProviderConfig | undefined {
      return state.providers[id];
    },

    upsertProvider(cfg: ProviderConfig): ProviderConfig {
      state.providers[cfg.id] = cfg;
      store.save(state);
      return cfg;
    },

    removeProvider(id: string): boolean {
      if (BUILTIN_PROVIDERS[id] && id !== 'mock') return false;
      const ok = delete state.providers[id];
      store.save(state);
      return ok;
    },

    /** Fetch model list from a provider's /v1/models endpoint. */
    async listModels(providerId: string): Promise<ModelInfo[]> {
      const p = state.providers[providerId];
      if (!p) throw new Error(`provider "${providerId}" not found`);
      if (p.type === 'mock') {
        return [
          { id: 'mock-1', owned_by: 'plugent', provider: providerId },
          { id: 'mock-2', owned_by: 'plugent', provider: providerId },
        ];
      }
      const base = p.baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/models`, {
        headers: { ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}) },
      });
      if (!res.ok) throw new ProviderApiError(providerId, res.status, await res.text());
      const data: any = await res.json();
      const list: any[] = Array.isArray(data) ? data : data.data || [];
      return list.map((m) => ({ id: m.id, owned_by: m.owned_by, provider: providerId }));
    },

    /** Unified chat across all providers. */
    async chat(
      providerId: string,
      model: string,
      messages: ChatMessage[],
      tools?: ToolDef[],
      opts: { temperature?: number; maxTokens?: number } = {},
    ): Promise<ChatResult> {
      const p = state.providers[providerId];
      if (!p) throw new Error(`provider "${providerId}" not found`);
      if (!p.enabled) throw new Error(`provider "${providerId}" is disabled`);
      if (p.type === 'mock') return mockChat(p, model, messages, tools);
      if (p.type === 'anthropic') return anthropicChat(p, model, messages, tools, opts);
      return openAiChat(p, model, messages, tools, opts);
    },

    /** Validate a provider connection: reachable, key valid, model available, response sample. */
    async testConnection(providerId: string, model?: string): Promise<{ ok: boolean; sample?: string; models?: string[]; error?: string; latencyMs?: number }> {
      const t0 = Date.now();
      try {
        const models = await this.listModels(providerId);
        const ids = models.map((m) => m.id);
        const target = model || ids[0];
        const res = await this.chat(providerId, target, [
          { role: 'user', content: 'Ping. Reply with exactly: pong' },
        ], undefined, { maxTokens: 16, temperature: 0 });
        return {
          ok: true,
          sample: res.content || '(empty response)',
          models: ids,
          latencyMs: Date.now() - t0,
        };
      } catch (err: any) {
        return { ok: false, error: err.message, latencyMs: Date.now() - t0 };
      }
    },

    getQuota(providerId: string): ProviderQuota | undefined {
      return state.quotas[providerId];
    },

    getAllQuotas(): Record<string, ProviderQuota> {
      return state.quotas;
    },

    getBreaker(providerId: string): BreakerState | undefined {
      const b = breakers.get(providerId);
      return b ? { ...b } : undefined;
    },

    resetBreaker(providerId: string): void {
      const b = breakerFor(providerId);
      b.status = 'closed';
      b.openedAt = undefined;
      b.reason = undefined;
      emitStatus(providerId, b);
    },

    getModelTier(model: string): 'cheap' | 'medium' | 'premium' {
      const m = model.toLowerCase();
      if (/mini|nano|flash-lite|tiny/i.test(m)) return 'cheap';
      if (/flash|turbo|sonnet|dashscope|qwen-max|grok-2/i.test(m)) return 'medium';
      return 'premium';
    },

    /** Task-aware first-message classification: spec / plan / react / weak. */
    classifyTask(text: string): 'spec' | 'plan' | 'react' | 'weak' {
      const t = text.toLowerCase();
      if (/(spec|spesifikasi|requirement|buatkan|buatlah|develop|implement|bangun|tulis|perbaiki|fix)/i.test(t)) return 'spec';
      if (/(plan|rencana|strategi|roadmap|jadwal|aransemen)/i.test(t)) return 'plan';
      if (/(langsung|cepat|segera|urgent|react|tanggapi)/i.test(t)) return 'react';
      return 'weak';
    },

    /** Manual quota injection (for dashboard/testing). */
    _setQuota(providerId: string, quota: ProviderQuota) {
      state.quotas[providerId] = quota;
      store.save(state);
    },
  };

  ctx.platform.provideService('modelRouter', service);

  // every 30s, refresh breaker status events
  const timer = setInterval(() => {
    for (const [id, b] of breakers) emitStatus(id, b);
  }, 30_000);

  ctx.effect(() => () => clearInterval(timer));

  return service;
}

ModelRouter.Config = undefined;
ModelRouter.inject = ['platform']; // only 'platform' is needed at mount; services via ctx.platform.services
