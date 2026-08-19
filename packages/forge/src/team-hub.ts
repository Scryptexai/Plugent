/**
 * TeamHub — dsh-forge component (reimplemented).
 *
 * Agent team management:
 *   - Captain + Members hierarchy (multi-level)
 *   - Task board (kanban) with dependency management
 *   - Delegation records with per-hop audit (original + reconstructed messages,
 *     timestamp per hop, context)
 *   - Direct messaging between members (via MailBridge)
 *   - Retry per agent without restarting the chain
 */

import type { Context, AgentStatusValue, AgentPhase, DelegationStatus, TaskStatus } from '@plugent/kernel';
import { JsonStore, uid, now } from './util';

export interface TeamNode {
  id: string;
  name: string;
  role: string;
  description?: string;
  captain?: string;         // parent agent id
  members: string[];        // child agent ids (derived)
  provider?: string;
  model?: string;
  skills: string[];
  preset: string;
  status: AgentStatusValue;
  phase: AgentPhase;
  queueDepth: number;
  currentTask?: string;
  lastActivity: number;
}

export interface DelegationHop {
  hopIndex: number;
  from: string;
  to: string;
  original: string;
  reconstructed: string;
  receivedReconstructed?: string;
  context?: string;
  ts: number;
  completedAt?: number;
  result?: string;
  error?: string;
  status: 'pending' | 'completed' | 'error';
}

export interface DelegationRecord {
  id: string;
  taskId: string;
  root: string;              // originating agent (e.g. ceo)
  status: DelegationStatus;
  hops: DelegationHop[];
  original: string;
  context?: string;
  result?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TaskItem {
  id: string;
  title: string;
  description: string;
  assignee: string;
  status: TaskStatus;
  deps: string[];
  tags: string[];
  delegationId?: string;
  createdAt: number;
  updatedAt: number;
}

interface TeamState {
  agents: Record<string, TeamNode>;
  delegations: Record<string, DelegationRecord>;
  tasks: Record<string, TaskItem>;
}

export function TeamHub(ctx: Context, _config: any = {}) {
  const store = new JsonStore<TeamState>(ctx.platform.projectDir + '/data/team-hub.json');
  const state = store.load({ agents: {}, delegations: {}, tasks: {} } as TeamState);

  // composite key (taskId:from:to) → delegation id, so repeated delegate calls
  // for the same edge reuse the record (important for retries)
  const byKey = new Map<string, string>();

  const waiters = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }[]>();

  function persist() {
    store.save(state);
  }

  function rebuildMembers() {
    const ids = new Set(Object.keys(state.agents));
    for (const a of Object.values(state.agents)) a.members = [];
    for (const a of Object.values(state.agents)) {
      if (a.captain && ids.has(a.captain) && a.id !== a.captain) {
        state.agents[a.captain].members.push(a.id);
      }
    }
  }

  function notifyDelegation(d: DelegationRecord, ev: 'delegation/new' | 'delegation/update') {
    if (ev === 'delegation/new') {
      const last = d.hops[d.hops.length - 1];
      ctx.emit('delegation/new', {
        id: d.id, taskId: d.taskId, from: last.from, to: last.to,
        original: last.original, reconstructed: last.reconstructed,
        context: last.context, hopIndex: last.hopIndex, ts: last.ts,
      });
    } else {
      ctx.emit('delegation/update', {
        id: d.id, taskId: d.taskId, status: d.status, result: d.result, error: d.error, ts: now(),
      });
    }
  }

  function resolveWaiters(delegationId: string, value: any, error?: any) {
    const list = waiters.get(delegationId);
    if (!list?.length) return;
    waiters.delete(delegationId);
    for (const w of list) {
      if (error) w.reject(error);
      else w.resolve(value);
    }
  }

  /** Recompute a task's status from all its delegation records. */
  function recomputeTask(taskId: string): void {
    const task = state.tasks[taskId];
    if (!task) return;
    const records = Object.values(state.delegations).filter((d) => d.taskId === taskId);
    if (!records.length) return;
    const anyError = records.some((r) => r.status === 'error');
    const anyPending = records.some((r) => r.status === 'delegated');
    const allDone = records.every((r) => r.status === 'completed');
    let next: TaskStatus = task.status;
    if (allDone) next = 'done';
    else if (anyError && !anyPending) next = 'partial';
    else if (anyPending) next = 'processing';
    if (next !== task.status) {
      task.status = next;
      task.updatedAt = now();
      persist();
      ctx.emit('task/update', { taskId, agentId: task.assignee, status: next, ts: now() });
    }
  }

  const service = {
    // ------------------------------------------------------------- team tree

    listAgents(): TeamNode[] {
      return Object.values(state.agents).sort((a, b) => (a.captain || '').localeCompare(b.captain || '') || a.id.localeCompare(b.id));
    },

    getAgent(id: string): TeamNode | undefined {
      return state.agents[id];
    },

    upsertAgent(node: Partial<TeamNode> & { id: string }): TeamNode {
      const prev = state.agents[node.id] || {
        id: node.id, name: node.id, role: 'assistant', skills: [], preset: 'standard',
        status: 'idle', phase: 'idle', queueDepth: 0, lastActivity: now(), members: [],
      };
      state.agents[node.id] = { ...prev, ...node, members: prev.members };
      rebuildMembers();
      persist();
      return state.agents[node.id];
    },

    removeAgent(id: string): boolean {
      const ok = delete state.agents[id];
      rebuildMembers();
      persist();
      return ok;
    },

    /** Team tree rooted at captains. */
    getTree(): TeamNode[] {
      const all = service.listAgents();
      return all.filter((a) => !a.captain || !state.agents[a.captain]);
    },

    childrenOf(id: string): TeamNode[] {
      return service.listAgents().filter((a) => a.captain === id);
    },

    // ------------------------------------------------------------ task board

    listTasks(): TaskItem[] {
      return Object.values(state.tasks).sort((a, b) => b.createdAt - a.createdAt);
    },

    getTask(id: string): TaskItem | undefined {
      return state.tasks[id];
    },

    createTask(t: Partial<TaskItem> & { title: string; assignee: string }): TaskItem {
      const task: TaskItem = {
        id: t.id || uid('task_'),
        title: t.title,
        description: t.description || '',
        assignee: t.assignee,
        status: t.status || 'queued',
        deps: t.deps || [],
        tags: t.tags || [],
        delegationId: t.delegationId,
        createdAt: now(),
        updatedAt: now(),
      };
      state.tasks[task.id] = task;
      persist();
      ctx.emit('task/update', { taskId: task.id, agentId: task.assignee, status: task.status, ts: now() });
      return task;
    },

    updateTask(id: string, patch: Partial<TaskItem>): TaskItem | undefined {
      const task = state.tasks[id];
      if (!task) return undefined;
      Object.assign(task, patch, { updatedAt: now() });
      persist();
      ctx.emit('task/update', { taskId: id, agentId: task.assignee, status: task.status, ts: now() });
      return task;
    },

    /** Check dependency graph for cycles / readiness. */
    taskReady(id: string): { ready: boolean; blockedBy: string[] } {
      const task = state.tasks[id];
      if (!task) return { ready: true, blockedBy: [] };
      const blockedBy = task.deps.filter((d) => {
        const dep = state.tasks[d];
        return !dep || dep.status !== 'done';
      });
      return { ready: blockedBy.length === 0, blockedBy };
    },

    // ------------------------------------------------------------ delegation

    getDelegations(filter?: { taskId?: string; agentId?: string }): DelegationRecord[] {
      let list = Object.values(state.delegations);
      if (filter?.taskId) list = list.filter((d) => d.taskId === filter.taskId);
      if (filter?.agentId) list = list.filter((d) => d.hops.some((h) => h.from === filter.agentId || h.to === filter.agentId));
      return list.sort((a, b) => a.createdAt - b.createdAt);
    },

    getDelegation(id: string): DelegationRecord | undefined {
      return state.delegations[id];
    },

    /** Full thread view for a task: all delegation chains + hops. */
    getThread(taskId: string): { task?: TaskItem; delegations: DelegationRecord[] } {
      return {
        task: state.tasks[taskId],
        delegations: service.getDelegations({ taskId }),
      };
    },

    /**
     * Delegate a task from `from` to `to`.
     * - creates/updates the task board item
     * - records a hop (original + reconstructed message, context, timestamps)
     * - sends a mail to the recipient via MailBridge
     * - returns { record, promise } — promise resolves with the member's final
     *   result (or rejects with the error), enabling synchronous composition.
     */
    delegate(
      from: string,
      to: string,
      original: string,
      reconstructed: string,
      opts: { taskId?: string; context?: string; hopIndex?: number } = {},
    ): { record: DelegationRecord; promise: Promise<string> } {
      const taskId = opts.taskId || uid('task_');
      // guard against runaway delegation chains
      const chainDepth = service.getDelegations({ taskId }).reduce((max, r) => Math.max(max, r.hops.length), 0);
      if (chainDepth >= 8) {
        throw new Error(`delegation chain too deep (${chainDepth} hops) for task ${taskId} — possible cycle; rejected`);
      }
      const key = `${taskId}:${from}:${to}`;
      let record = byKey.has(key) ? state.delegations[byKey.get(key)!] : undefined;
      if (!record) {
        record = {
          id: uid('del_'),
          taskId,
          root: from,
          status: 'delegated',
          hops: [],
          original,
          context: opts.context,
          createdAt: now(),
          updatedAt: now(),
        };
        state.delegations[record.id] = record;
        byKey.set(key, record.id);
      }
      const hopIndex = opts.hopIndex ?? record.hops.length;
      record.hops.push({
        hopIndex,
        from,
        to,
        original,
        reconstructed,
        context: opts.context,
        ts: now(),
        status: 'pending',
      });
      record.updatedAt = now();
      persist();

      // task board
      let task = state.tasks[taskId];
      if (!task) {
        task = service.createTask({
          id: taskId,
          title: original.slice(0, 80),
          description: original,
          assignee: from,
          delegationId: record.id,
          status: 'processing',
        });
      } else if (task.assignee === from) {
        service.updateTask(taskId, { status: 'processing' });
      }

      notifyDelegation(record, 'delegation/new');

      // send mail to recipient
      ctx.platform.services.mailBridge.send(from, to, reconstructed, {
        subject: `delegation:${record.id}`,
        meta: { delegationId: record.id, taskId, hopIndex, context: opts.context },
      }).catch((err) => {
        ctx.emit('system/log', { level: 'error', module: 'team-hub', message: `delegation mail failed: ${err.message}`, ts: now() });
      });

      const promise = new Promise<string>((resolve, reject) => {
        const list = waiters.get(record.id) || [];
        list.push({ resolve, reject });
        waiters.set(record.id, list);
      });
      return { record, promise };
    },

    /** Called by the runtime when a hop's processing finishes. */
    completeHop(delegationId: string, from: string, to: string, result: string): void {
      const record = state.delegations[delegationId];
      if (!record) return;
      const hop = record.hops.find((h) => h.to === to && h.status === 'pending') || record.hops[record.hops.length - 1];
      if (hop) {
        hop.status = 'completed';
        hop.completedAt = now();
        hop.result = result;
      }
      const allDone = record.hops.every((h) => h.status === 'completed');
      record.result = result;
      record.updatedAt = now();
      if (allDone) record.status = 'completed';
      else if (record.status === 'delegated') record.status = 'partial';
      persist();
      notifyDelegation(record, 'delegation/update');
      resolveWaiters(delegationId, result);
      recomputeTask(record.taskId);
    },

    /** Called by the runtime when a hop fails. */
    failHop(delegationId: string, to: string, error: string): void {
      const record = state.delegations[delegationId];
      if (!record) return;
      const hop = record.hops.find((h) => h.to === to && h.status === 'pending') || record.hops[record.hops.length - 1];
      if (hop) {
        hop.status = 'error';
        hop.error = error;
      }
      record.error = error;
      record.status = 'error';
      record.updatedAt = now();
      persist();
      notifyDelegation(record, 'delegation/update');
      resolveWaiters(delegationId, undefined, new Error(error));
      recomputeTask(record.taskId);
    },

    /** Partial completion: some hops failed but the chain produced a result. */
    partialHop(delegationId: string, result: string, error?: string): void {
      const record = state.delegations[delegationId];
      if (!record) return;
      record.status = 'partial';
      record.result = result;
      if (error) record.error = error;
      record.updatedAt = now();
      persist();
      notifyDelegation(record, 'delegation/update');
      resolveWaiters(delegationId, result);
    },

    /** Retry a failed hop: re-send the message to that agent only. */
    retryHop(delegationId: string, agentId: string): boolean {
      const record = state.delegations[delegationId];
      if (!record) return false;
      const hop = record.hops.find((h) => h.to === agentId);
      if (!hop) return false;
      hop.status = 'pending';
      hop.error = undefined;
      record.status = 'delegated';
      record.updatedAt = now();
      persist();
      ctx.platform.services.mailBridge.send(hop.from, agentId, hop.reconstructed, {
        subject: `retry:${record.id}`,
        meta: { delegationId: record.id, taskId: record.taskId, hopIndex: hop.hopIndex, context: hop.context, retry: true },
      }).catch(() => {});
      recomputeTask(record.taskId);
      return true;
    },

    /** Record the receiver's own reconstruction of the delegated message. */
    recordHopReconstruction(delegationId: string, agentId: string, text: string): void {
      const record = state.delegations[delegationId];
      if (!record) return;
      const hop = record.hops.find((h) => h.to === agentId);
      if (hop) {
        hop.receivedReconstructed = text;
        record.updatedAt = now();
        persist();
      }
    },

    /**
     * Called by the runtime when the root agent finishes its run.
     * If any delegation in the task errored but the root still produced a
     * result, the chain is marked "partial" (Partial Completion).
     */
    markRootCompleted(taskId: string, result: string): void {
      const records = service.getDelegations({ taskId });
      const task = state.tasks[taskId];
      let anyError = false;
      for (const r of records) {
        if (r.status === 'error') {
          anyError = true;
          if (result) {
            r.status = 'partial';
            r.result = result;
            r.updatedAt = now();
          }
        }
      }
      if (anyError && task && task.status !== 'done') {
        service.updateTask(taskId, { status: 'partial' });
      } else if (task && task.status === 'processing') {
        service.updateTask(taskId, { status: 'done' });
      }
      persist();
    },

    /** Direct messaging between members. */
    async message(from: string, to: string, body: string, subject?: string) {
      return ctx.platform.services.mailBridge.send(from, to, body, { subject, awaitAck: false });
    },
  };

  ctx.platform.provideService('teamHub', service);
  return service;
}

TeamHub.inject = ['platform'];
