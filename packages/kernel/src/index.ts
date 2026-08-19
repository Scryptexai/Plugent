/**
 * @plugent/kernel
 *
 * Cordis kernel facade for the Plugent Agent Orchestration Platform.
 *
 * Responsibilities (per the Cordis architecture):
 *   - Plugin loading / unloading — lifecycle management via ctx.plugin() + fork scopes
 *   - Dependency Injection (Service) — ctx.provide() / ctx.inject() / plugin `inject`
 *   - Typed Event Bus — ctx.on / ctx.emit / ctx.bail with a platform-wide typed event map
 *   - Reversible Effect — ctx.effect(), every plugin cleans up after itself on unload
 *
 * The kernel also owns project bootstrap: reading `.env` + `config.json` from a
 * project directory and wiring a root Context for the whole platform.
 */

import { Context } from 'cordis';
import * as fs from 'fs';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Typed platform events
// ---------------------------------------------------------------------------

export type AgentStatusValue = 'running' | 'idle' | 'error' | 'api-limit' | 'awaiting-approval';
export type AgentPhase = 'processing' | 'idle' | 'awaiting-input' | 'needs-approval';
export type TaskStatus = 'queued' | 'processing' | 'done' | 'error' | 'partial' | 'blocked';

export interface AgentStatusEvent {
  agentId: string;
  status: AgentStatusValue;
  phase: AgentPhase;
  model?: string;
  provider?: string;
  queueDepth: number;
  lastActivity: number;
  currentTask?: string;
  error?: string;
}

export interface AgentMessageEvent {
  agentId: string;
  sessionId?: string;
  role: 'system' | 'user' | 'assistant' | 'tool' | 'reasoning';
  content: string;
  ts: number;
}

export interface AgentToolEvent {
  agentId: string;
  sessionId?: string;
  taskId?: string;
  tool: string;
  input: any;
  ts: number;
}

export interface AgentToolResultEvent {
  agentId: string;
  sessionId?: string;
  taskId?: string;
  tool: string;
  ok: boolean;
  output: any;
  durationMs: number;
  ts: number;
}

export interface AgentTokenEvent {
  agentId: string;
  model: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  ts: number;
}

export interface AgentErrorEvent {
  agentId: string;
  taskId?: string;
  error: string;
  stack?: string;
  ts: number;
}

export type DelegationStatus = 'delegated' | 'completed' | 'error' | 'partial';

export interface DelegationHop {
  hopIndex: number;
  from: string;
  to: string;
  original: string;
  reconstructed: string;
  context?: string;
  ts: number;
}

export interface DelegationEvent {
  id: string;
  taskId: string;
  from: string;
  to: string;
  original: string;
  reconstructed: string;
  context?: string;
  hopIndex: number;
  ts: number;
}

export interface DelegationUpdateEvent {
  id: string;
  taskId: string;
  status: DelegationStatus;
  result?: string;
  error?: string;
  ts: number;
}

export interface TaskEvent {
  taskId: string;
  agentId: string;
  status: TaskStatus;
  ts: number;
}

export interface MailEvent {
  id: string;
  from: string;
  to: string;
  subject?: string;
  body: string;
  queued: boolean;
  ts: number;
}

export interface PluginEvent {
  name: string;
  version?: string;
  status: 'loaded' | 'started' | 'stopped' | 'error' | 'removed';
  error?: string;
  ts: number;
}

export interface SkillEvent {
  name: string;
  enabled: boolean;
  ts: number;
}

export interface ProviderEvent {
  provider: string;
  status: 'ok' | 'error' | 'api-limit' | 'disabled';
  remaining?: number;
  resetAt?: number;
  breaker: 'closed' | 'open' | 'half-open';
  error?: string;
  ts: number;
}

export interface SessionEvent {
  agentId: string;
  sessionId: string;
  ts: number;
}

export interface AuditContextEvent {
  agentId: string;
  taskId?: string;
  kind: string;
  content: string;
  ts: number;
}

export interface SystemLogEvent {
  level: 'info' | 'warn' | 'error' | 'debug';
  module: string;
  message: string;
  ts: number;
}

/** Platform-wide typed event map. Every plugin & the dashboard consume these. */
export interface PlatformEvents {
  'agent/status'(data: AgentStatusEvent): void;
  'agent/message'(data: AgentMessageEvent): void;
  'agent/tool-call'(data: AgentToolEvent): void;
  'agent/tool-result'(data: AgentToolResultEvent): void;
  'agent/token-usage'(data: AgentTokenEvent): void;
  'agent/error'(data: AgentErrorEvent): void;
  'agent/session'(data: SessionEvent): void;
  'agent/registered'(data: { agentId: string; ts: number }): void;
  'agent/removed'(data: { agentId: string; ts: number }): void;
  'delegation/new'(data: DelegationEvent): void;
  'delegation/update'(data: DelegationUpdateEvent): void;
  'task/update'(data: TaskEvent): void;
  'mail/sent'(data: MailEvent): void;
  'plugin/status'(data: PluginEvent): void;
  'skill/status'(data: SkillEvent): void;
  'provider/status'(data: ProviderEvent): void;
  'audit/context'(data: AuditContextEvent): void;
  'system/log'(data: SystemLogEvent): void;
}

declare module 'cordis' {
  interface Events<C extends Context = Context> extends PlatformEvents {}
  // platform services provided at runtime by plugins (DI via ctx.provide)
  interface Context {
    platform: any;
    modelRouter: any;
    mailBridge: any;
    teamHub: any;
    injector: any;
    skillManager: any;
    auditLog: any;
    agents: any;
    telegramBot: any;
    dashboardServer: any;
  }
}

// ---------------------------------------------------------------------------
// Project configuration
// ---------------------------------------------------------------------------

export interface ProviderConfig {
  id: string;
  name: string;
  type: 'openai-compatible' | 'anthropic' | 'mock';
  baseUrl: string;
  apiKey?: string;
  tier: 'cheap' | 'medium' | 'premium';
  enabled: boolean;
  note?: string;
}

export interface AgentConfig {
  id: string;
  name: string;
  role: string;
  captain?: string;
  provider?: string;
  model?: string;
  skills: string[];
  preset: string;
  description?: string;
  enabled?: boolean;
}

export interface PluginConfigEntry {
  name: string;
  source: string;
  enabled?: boolean;
}

export interface ProjectConfig {
  projectName: string;
  version: string;
  providers: Record<string, ProviderConfig>;
  agents: AgentConfig[];
  plugins: PluginConfigEntry[];
  skills?: any[];
  server: {
    port: number;
    host: string;
    authToken?: string;
    dashboardDir?: string;
  };
  telegram?: {
    enabled: boolean;
    token?: string;
    chatIds?: number[];
  };
  circuitBreaker?: {
    threshold: number;   // open at used-quota >= threshold (default 0.8)
    cooldownMs: number;  // default 120_000
  };
}

// ---------------------------------------------------------------------------
// .env parser (zero dependency)
// ---------------------------------------------------------------------------

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    let key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key.startsWith('export ')) key = key.slice(7).trim();
    out[key] = value;
  }
  return out;
}

export function loadEnvFile(dir: string): Record<string, string> {
  const file = path.join(dir, '.env');
  if (!fs.existsSync(file)) return {};
  try {
    return parseEnv(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// PlatformApp — root Context facade
// ---------------------------------------------------------------------------

export interface PlatformAppOptions {
  /** Project directory (defaults to cwd when it contains config.json, else ./projects/<name>) */
  projectDir?: string;
  /** Extra environment (takes precedence over .env file) */
  env?: Record<string, string>;
}

export class PlatformApp {
  readonly ctx: Context;
  readonly projectDir: string;
  config: ProjectConfig = defaultConfig();
  env: Record<string, string> = {};
  readonly startedAt: number = Date.now();

  /**
   * Plain service registry. Every plugin registers its service here (in
   * addition to ctx.provide). Consumers access services via
   * `ctx.platform.services.<name>` — a plain property lookup that avoids
   * Cordis's inject-readiness check (which runs at plugin mount time and
   * would skip plugins whose services are provided by later-mounted plugins).
   */
  readonly services: Record<string, any> = {};

  constructor(opts: PlatformAppOptions = {}) {
    this.projectDir = resolveProjectDir(opts.projectDir);
    this.ctx = new Context();
    this.ctx.baseDir = this.projectDir;
    // expose the app on the context so any plugin can reach it
    this.ctx.provide('platform', this);
    this.services['platform'] = this;
  }

  /** Register a service both on the registry and on the Cordis context. */
  provideService(name: string, value: any): any {
    this.services[name] = value;
    try {
      this.ctx.provide(name, value);
    } catch { /* already registered */ }
    return value;
  }

  /** Load .env + config.json from the project dir. */
  load(): this {
    const envFile = loadEnvFile(this.projectDir);
    const cfgFile = path.join(this.projectDir, 'config.json');
    if (!fs.existsSync(cfgFile)) {
      throw new Error(
        `config.json not found in project "${this.projectDir}". ` +
        `Run: agent-platform-bootstrap <path> --project-name "My Agent Team"`,
      );
    }
    this.config = {
      ...defaultConfig(),
      ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')),
    };
    this.env = { ...envFile };
    // provider apiKeys may come from .env (OPENAI_API_KEY etc.)
    this.applyEnvKeys();
    return this;
  }

  private applyEnvKeys(): void {
    const map: Record<string, string> = {
      openai: 'OPENAI_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY',
      qwen: 'QWEN_API_KEY',
      gemini: 'GOOGLE_API_KEY',
      grok: 'GROK_API_KEY',
      exa: 'EXA_API_KEY',
      bing: 'BING_API_KEY',
    };
    for (const [provider, envKey] of Object.entries(map)) {
      const value = this.env[envKey];
      if (!value) continue;
      const cfg = this.config.providers[provider];
      if (cfg) cfg.apiKey = value;
    }
    if (!this.config.telegram?.token) {
      const t = this.env['TELEGRAM_BOT_TOKEN'];
      if (t) {
        this.config.telegram = this.config.telegram || { enabled: true };
        this.config.telegram.token = t;
      }
    }
  }

  plugin(plugin: any, ...args: any[]): any {
    return this.ctx.plugin(plugin, ...args);
  }

  /** Start the platform: boot all plugins, emit 'ready'. */
  async start(): Promise<void> {
    await this.ctx.start();
  }

  /** Stop the platform. Every plugin's effects are reversed. */
  async stop(): Promise<void> {
    await this.ctx.stop();
  }

  /** Convenience typed emitter */
  emit<K extends keyof PlatformEvents>(name: K, data: Parameters<PlatformEvents[K]>[0]): void {
    this.ctx.emit(name as any, data);
  }

  /** Access a registered service (lazy, no inject-readiness involved). */
  svc<T = any>(name: string): T {
    return this.services[name] as T;
  }

  /** Convenience typed listener */
  on<K extends keyof PlatformEvents>(name: K, listener: PlatformEvents[K]): () => boolean {
    return this.ctx.on(name as any, listener as any);
  }
}

export function defaultConfig(): ProjectConfig {
  return {
    projectName: 'Untitled Agent Team',
    version: '0.1.0',
    providers: {},
    agents: [],
    plugins: [],
    skills: [],
    server: { port: 3001, host: '0.0.0.0' },
    telegram: { enabled: false },
    circuitBreaker: { threshold: 0.8, cooldownMs: 120_000 },
  };
}

export function resolveProjectDir(explicit?: string): string {
  if (explicit) return path.resolve(explicit);
  // cwd contains config.json → use it
  if (fs.existsSync(path.join(process.cwd(), 'config.json'))) return process.cwd();
  // repo-root projects/<basename-of-cwd> ?
  const guess = path.join(process.cwd(), 'projects', path.basename(process.cwd()));
  if (fs.existsSync(guess)) return guess;
  // last resort: ./projects/demo
  const demo = path.join(process.cwd(), 'projects', 'demo');
  if (fs.existsSync(demo)) return demo;
  return process.cwd();
}

export function dataDir(projectDir: string): string {
  const dir = path.join(projectDir, 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function pluginsDir(projectDir: string): string {
  const dir = path.join(projectDir, 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export { Context };
export default PlatformApp;
