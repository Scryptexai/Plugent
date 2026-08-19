/**
 * Telegram Bot — the primary user interface for the platform.
 *
 * Long-polling bot (no webhook / public URL required):
 *   - plain text messages go to the CEO agent (or the configured entry agent)
 *   - commands: /start /status /team /delegate /thread /model /retry /skills /pause /resume
 *   - every interaction is audited
 */

import type { Context } from '@plugent/kernel';
import { now } from '@plugent/forge';

export interface TelegramConfig {
  token: string;
  entryAgent?: string;   // agent that receives plain messages (default: first captain)
  chatIds?: number[];    // allowlist of chat ids (empty = allow all)
  pollIntervalMs?: number;
}

interface Update {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type: string }; from?: { id: number; username?: string; first_name?: string }; text?: string };
}

export function TelegramBot(ctx: Context, config: TelegramConfig = {} as TelegramConfig) {
  const token = config.token || ctx.platform.config.telegram?.token;
  if (!token) {
    ctx.emit('system/log', { level: 'warn', module: 'telegram', message: 'TELEGRAM_BOT_TOKEN not set — telegram bot disabled', ts: now() });
    return;
  }
  const entryAgent = config.entryAgent || ctx.platform.config.telegram?.entryAgent;
  const chatIds = config.chatIds || ctx.platform.config.telegram?.chatIds || [];
  const pollIntervalMs = config.pollIntervalMs || 1000;
  const api = `https://api.telegram.org/bot${token}`;
  let offset = 0;
  let running = true;
  const pendingReplies = new Map<number, Promise<string>>(); // chatId -> in-flight
  const chatSessions = new Map<number, string>(); // chatId -> sessionId (conversation continuity)

  async function callApi(method: string, body: any): Promise<any> {
    const res = await fetch(`${api}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: any = await res.json();
    if (!data.ok) throw new Error(`telegram ${method}: ${data.description || res.status}`);
    return data.result;
  }

  async function sendMessage(chatId: number, text: string): Promise<void> {
    // telegram message limit is 4096 chars — split
    for (let i = 0; i < text.length; i += 3800) {
      await callApi('sendMessage', {
        chat_id: chatId,
        text: text.slice(i, i + 3800),
        parse_mode: 'Markdown',
        disable_web_page_preview: true,
      });
    }
  }

  function allowed(chatId: number): boolean {
    return chatIds.length === 0 || chatIds.includes(chatId);
  }

  async function handleText(chatId: number, text: string): Promise<string> {
    const root = ctx.platform; // PlatformApp
    const agents = root.agents;
    const target = entryAgent || agents.list().find((a: any) => a.isCaptain)?.id || 'ceo';
    const existing = pendingReplies.get(chatId);
    if (existing) return '⏳ Tugas sebelumnya masih diproses. Tunggu sebentar ya.';
    const taskId = `tg_${Date.now().toString(36)}`;
    const p = (async () => {
      try {
        root.emit('system/log', { level: 'info', module: 'telegram', message: `[chat ${chatId}] → ${target}: ${text.slice(0, 80)}`, ts: now() });
        const res = await agents.runTask(target, text, { taskId, source: 'telegram', sessionId: chatSessions.get(chatId) });
        if (res.sessionId) chatSessions.set(chatId, res.sessionId);
        if (res.ok) return res.text;
        return `⚠️ *Error pada ${target}*\n\`\`\`\n${(res.error || '').slice(0, 1500)}\n\`\`\`\nGunakan /retry ${target} ${taskId} untuk mencoba ulang.`;
      } catch (err: any) {
        return `⚠️ Error: ${err.message}`;
      }
    })();
    pendingReplies.set(chatId, p);
    try {
      return await p;
    } finally {
      pendingReplies.delete(chatId);
    }
  }

  async function handleCommand(chatId: number, text: string): Promise<string> {
    const root = ctx.platform; // PlatformApp
    const [cmd, ...args] = text.slice(1).split(/\s+/);
    const rest = args.join(' ').trim();
    const agents = root.agents;

    switch (cmd) {
      case 'start': {
        const ceo = agents.list().find((a: any) => a.isCaptain);
        return [
          '*Plugent — Agent Orchestration Platform* 🧠',
          '',
          `Halo! Kirim pesan apa saja, dan tim agent akan bekerja:` ,
          ...agents.list().map((a: any) => `• ${a.role} (\`${a.id}\`) — ${a.name}`),
          '',
          '*Perintah:*',
          '`/status` — status semua agent',
          '`/team` — struktur tim',
          '`/delegate <agent> <tugas>` — delegasi langsung',
          '`/thread <taskId>` — lihat thread delegasi',
          '`/model <agent> <provider> <model>` — ganti model',
          '`/retry <agent> <taskId>` — retry agent',
          '`/pause <agent>` / `/resume <agent>`',
          '`/skills` — daftar skill',
        ].join('\n');
      }
      case 'status': {
        const lines = ['*Status Agent:*', ''];
        for (const a of agents.list()) {
          const icon = a.status === 'running' ? '🟢' : a.status === 'error' ? '🔴' : a.status === 'api-limit' ? '🟠' : a.status === 'awaiting-approval' ? '🟡' : '⚪';
          lines.push(`${icon} \`${a.id}\` — ${a.status} (${a.phase}) | ${a.model} @ ${a.provider} | queue: ${a.queueDepth}`);
        }
        return lines.join('\n');
      }
      case 'team': {
        const lines = ['*Struktur Tim:*', ''];
        const tree = root.services.teamHub.getTree();
        const render = (id: string, depth: number) => {
          const node = root.services.teamHub.getAgent(id);
          if (!node) return;
          lines.push(`${'  '.repeat(depth)}• \`${node.id}\` (${node.role}) — ${node.status}`);
          for (const m of root.services.teamHub.childrenOf(id)) render(m.id, depth + 1);
        };
        for (const t of tree) render(t.id, 0);
        return lines.join('\n');
      }
      case 'delegate': {
        const m = rest.match(/^(\S+)\s+([\s\S]+)$/);
        if (!m) return 'Format: `/delegate <agent> <tugas>`';
        const [, to, task] = m;
        const target = agents.get(to.toLowerCase());
        if (!target) return `Agent \`${to}\` tidak ditemukan.`;
        const res = await agents.runTask(to.toLowerCase(), task, { source: 'telegram' });
        return res.ok ? res.text : `⚠️ Error: ${res.error}`;
      }
      case 'thread': {
        const taskId = rest || args[0];
        const thread = root.services.teamHub.getThread(taskId);
        if (!thread.task && !thread.delegations.length) return `Thread \`${taskId}\` tidak ditemukan.`;
        const lines = [`*Thread ${taskId}*`, ''];
        for (const d of thread.delegations) {
          lines.push(`*Delegasi ${d.id}* (${d.status})`);
          for (const hop of d.hops) {
            const st = hop.status === 'completed' ? '✅' : hop.status === 'error' ? '❌' : '⏳';
            lines.push(`${st} \`${hop.from}\` → \`${hop.to}\` @ ${new Date(hop.ts).toISOString()}`);
            lines.push(`  asli: ${hop.original.slice(0, 120)}`);
            lines.push(`  rekonstruksi: ${hop.reconstructed.slice(0, 120)}`);
          }
          lines.push('');
        }
        return lines.join('\n');
      }
      case 'model': {
        const m = rest.match(/^(\S+)\s+(\S+)\s+(\S+)$/);
        if (!m) return 'Format: `/model <agent> <provider> <model>`';
        const [, id, provider, model] = m;
        const agent = agents.get(id);
        if (!agent) return `Agent \`${id}\` tidak ditemukan.`;
        if (!root.services.modelRouter.getProvider(provider)) return `Provider \`${provider}\` tidak ditemukan.`;
        agents.setModel(id, provider, model);
        return `✅ \`${id}\` sekarang memakai ${provider}/${model}`;
      }
      case 'retry': {
        const m = rest.match(/^(\S+)\s+(\S+)$/);
        if (!m) return 'Format: `/retry <agent> <taskId>`';
        const [, id, taskId] = m;
        const delegation = root.services.teamHub.getDelegations({ taskId }).find((d: any) => d.hops.some((h: any) => h.to === id && h.status === 'error'));
        if (!delegation) return `Tidak ada hop error untuk \`${id}\` pada \`${taskId}\`.`;
        root.services.agents.retry(id, delegation.id);
        return `🔄 Retry \`${id}\` pada delegasi ${delegation.id}...`;
      }
      case 'pause': {
        const id = rest || args[0];
        if (agents.setPaused(id, true)) return `⏸️ \`${id}\` di-pause (awaiting approval).`;
        return `Agent \`${id}\` tidak ditemukan.`;
      }
      case 'resume': {
        const id = rest || args[0];
        if (agents.setPaused(id, false)) return `▶️ \`${id}\` dilanjutkan.`;
        return `Agent \`${id}\` tidak ditemukan.`;
      }
      case 'skills': {
        const lines = ['*Skill yang tersedia:*', ''];
        for (const s of root.services.skillManager.list()) {
          lines.push(`${s.enabled ? '✅' : '⛔'} \`${s.name}\` — ${s.description} (tools: ${s.tools.join(', ')})`);
        }
        return lines.join('\n');
      }
      default:
        return `Perintah tidak dikenal: /${cmd}. Ketik /start untuk bantuan.`;
    }
  }

  async function poll(): Promise<void> {
    if (!running) return;
    try {
      const updates: Update[] = await callApi('getUpdates', { offset, timeout: 25 });
      for (const u of updates) {
        offset = Math.max(offset, u.update_id + 1);
        const msg = u.message;
        if (!msg?.text) continue;
        if (!allowed(msg.chat.id)) continue;
        const reply = msg.text.startsWith('/')
          ? await handleCommand(msg.chat.id, msg.text)
          : await handleText(msg.chat.id, msg.text);
        sendMessage(msg.chat.id, reply).catch((err) => {
          ctx.emit('system/log', { level: 'error', module: 'telegram', message: `send failed: ${err.message}`, ts: now() });
        });
      }
    } catch (err: any) {
      ctx.emit('system/log', { level: 'warn', module: 'telegram', message: `poll error: ${err.message}`, ts: now() });
      // telegram returns 409 when the token is used from two places; respect cooldown
      await new Promise((r) => setTimeout(r, 3000));
    } finally {
      if (running) setTimeout(poll, pollIntervalMs);
    }
  }

  ctx.on('ready', () => {
    ctx.emit('system/log', { level: 'info', module: 'telegram', message: 'Telegram bot started (long polling)', ts: now() });
    setTimeout(poll, 500);
  });

  ctx.effect(() => () => {
    running = false;
  });

  ctx.provide('telegramBot', { sendMessage, api });
}

TelegramBot.inject = ['platform'];
