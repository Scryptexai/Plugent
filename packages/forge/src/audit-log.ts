/**
 * AuditLog — append-only session log.
 *
 * Records every auditable event for the platform:
 *   - system prompts (audit/context with kind=system-prompt)
 *   - reasoning (agent/message role=reasoning)
 *   - tool calls and results (agent/tool-call, agent/tool-result)
 *   - subagent scheduling (delegation/new, delegation/update, task/update)
 *   - context injections (audit/context)
 *   - agent status changes, errors, token usage, mail, plugin & skill lifecycle
 *
 * Stored as append-only JSONL in data/audit.jsonl. Never mutated in place.
 */

import type { Context, PlatformEvents } from '@plugent/kernel';
import { JsonlStore, now } from './util';

export interface AuditEntry {
  ts: number;
  seq: number;
  type: string;
  agentId?: string;
  taskId?: string;
  sessionId?: string;
  [key: string]: any;
}

export function AuditLog(ctx: Context, _config: any = {}) {
  const store = new JsonlStore(ctx.platform.projectDir + '/data/audit.jsonl');
  let seq = 0;

  function append(entry: Omit<AuditEntry, 'ts' | 'seq'>) {
    store.append({ ts: now(), seq: seq++, ...entry });
  }

  // ------------------------------------------------------------- subscribers

  const EVENT_TYPES: (keyof PlatformEvents)[] = [
    'agent/status',
    'agent/message',
    'agent/tool-call',
    'agent/tool-result',
    'agent/token-usage',
    'agent/error',
    'agent/session',
    'agent/registered',
    'agent/removed',
    'delegation/new',
    'delegation/update',
    'task/update',
    'mail/sent',
    'plugin/status',
    'skill/status',
    'provider/status',
    'audit/context',
    'system/log',
  ];

  // ctx.on returns a disposer function — the reversible-effect way to unsubscribe
  const disposers: (() => void)[] = EVENT_TYPES.map((type) => {
    const handler = (data: any) => append({ type, ...data });
    return ctx.on(type as any, handler as any);
  });

  ctx.effect(() => () => disposers.forEach((d) => d && d()));

  const service = {
    append,

    query(opts: { types?: string[]; agentId?: string; taskId?: string; sessionId?: string; from?: number; to?: number; limit?: number } = {}): AuditEntry[] {
      let list = store.readAll().reverse();
      if (opts.types?.length) list = list.filter((e) => opts.types!.includes(e.type));
      if (opts.agentId) list = list.filter((e) => e.agentId === opts.agentId || e.from === opts.agentId || e.to === opts.agentId);
      if (opts.taskId) list = list.filter((e) => e.taskId === opts.taskId);
      if (opts.sessionId) list = list.filter((e) => e.sessionId === opts.sessionId);
      if (opts.from) list = list.filter((e) => e.ts >= opts.from!);
      if (opts.to) list = list.filter((e) => e.ts <= opts.to!);
      return list.slice(0, opts.limit ?? 200);
    },

    getStats(): { byType: Record<string, number>; total: number } {
      const byType: Record<string, number> = {};
      let total = 0;
      for (const e of store.readAll()) {
        byType[e.type] = (byType[e.type] || 0) + 1;
        total++;
      }
      return { byType, total };
    },
  };

  ctx.platform.provideService('auditLog', service);
  return service;
}

AuditLog.inject = ['platform'];
