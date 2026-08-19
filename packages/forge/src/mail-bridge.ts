/**
 * MailBridge — dsh-forge component (reimplemented).
 *
 * Cross-session messaging between agents:
 *   - per-agent mailboxes with in-memory queues
 *   - offline message queuing (persisted to disk when the recipient is not online)
 *   - restart auto-delivery (queued messages flush when the agent registers again)
 *   - delivery notification so senders can await processing results
 */

import type { Context } from '@plugent/kernel';
import { JsonStore, uid, now } from './util';

export interface MailMessage {
  id: string;
  from: string;
  to: string;
  subject?: string;
  body: string;
  meta?: Record<string, any>;
  ts: number;
  delivered: boolean;
  deliveredAt?: number;
}

interface MailState {
  mail: MailMessage[];
}

export function MailBridge(ctx: Context, _config: any = {}) {
  const store = new JsonStore<MailState>(ctx.platform.projectDir + '/data/mailboxes.json');
  const state = store.load({ mail: [] } as MailState);
  const queues = new Map<string, MailMessage[]>();
  const online = new Set<string>();

  function enqueue(msg: MailMessage) {
    const q = queues.get(msg.to) || [];
    q.push(msg);
    queues.set(msg.to, q);
  }

  function persist() {
    store.save(state);
  }

  const service = {
    listMail(): MailMessage[] {
      return [...state.mail].sort((a, b) => a.ts - b.ts);
    },

    listMailbox(agentId: string): MailMessage[] {
      return state.mail.filter((m) => m.to === agentId).sort((a, b) => a.ts - b.ts);
    },

    getQueue(agentId: string): MailMessage[] {
      return [...(queues.get(agentId) || [])];
    },

    isOnline(agentId: string): boolean {
      return online.has(agentId);
    },

    /** Send a message. Returns a promise that resolves when the recipient's
     *  processing completes (delivery + ack), or immediately if the recipient
     *  is offline (message is queued for later auto-delivery). */
    async send(from: string, to: string, body: string, opts: { subject?: string; meta?: Record<string, any>; awaitAck?: boolean } = {}): Promise<MailMessage> {
      const msg: MailMessage = {
        id: uid('mail_'),
        from,
        to,
        subject: opts.subject,
        body,
        meta: opts.meta,
        ts: now(),
        delivered: online.has(to),
      };
      state.mail.push(msg);
      persist();
      if (msg.delivered) {
        enqueue(msg);
      }
      ctx.emit('mail/sent', {
        id: msg.id, from, to, subject: msg.subject, body, queued: !msg.delivered, ts: msg.ts,
      });
      if (opts.awaitAck && msg.delivered) {
        await waitForAck(msg.id, 5 * 60_000);
      }
      return msg;
    },

    /** Re-send a previously queued (undelivered) message to an online agent. */
    deliver(to: string): MailMessage[] {
      const pending = state.mail.filter((m) => m.to === to && !m.delivered);
      for (const m of pending) {
        m.delivered = true;
        m.deliveredAt = now();
        enqueue(m);
      }
      if (pending.length) persist();
      return pending;
    },

    /** Pop the next message for an agent (runtime processes its queue). */
    next(to: string): MailMessage | undefined {
      const q = queues.get(to) || [];
      const msg = q.shift();
      if (!q.length) queues.delete(to);
      return msg;
    },

    /** Acknowledge completion of a message's processing. */
    ack(id: string): void {
      const msg = state.mail.find((m) => m.id === id);
      if (msg) {
        msg.meta = { ...(msg.meta || {}), ackedAt: now() };
        persist();
      }
      const resolvers = ackWaiters.get(id);
      if (resolvers?.length) {
        ackWaiters.delete(id);
        for (const r of resolvers) r();
      }
    },

    /** Mark agent online/offline. */
    setOnline(agentId: string, isOnline: boolean): void {
      if (isOnline) {
        online.add(agentId);
        const redelivered = service.deliver(agentId);
        if (redelivered.length) {
          ctx.emit('system/log', {
            level: 'info', module: 'mail-bridge',
            message: `Auto-delivered ${redelivered.length} queued message(s) to ${agentId} after restart`,
            ts: now(),
          });
        }
      } else {
        online.delete(agentId);
      }
    },
  };

  const ackWaiters = new Map<string, (() => void)[]>();
  function waitForAck(id: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const list = ackWaiters.get(id) || [];
      list.push(resolve);
      ackWaiters.set(id, list);
      setTimeout(() => {
        const current = ackWaiters.get(id) || [];
        const idx = current.indexOf(resolve);
        if (idx >= 0) current.splice(idx, 1);
        if (!current.length) ackWaiters.delete(id);
        resolve(); // timeout → resolve silently (mail is still persisted)
      }, timeoutMs);
    });
  }

  ctx.platform.provideService('mailBridge', service);
  return service;
}

MailBridge.inject = ['platform'];
