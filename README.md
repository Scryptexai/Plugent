# 🧠 Plugent — Agent Orchestration Platform

**Plugent** adalah platform orkestrasi agent yang *fully functional, plug-and-play*, dibangun di atas arsitektur **Cordis** (kernel plugin system yang sama dengan DeepSeek Harness) dan terhubung dengan **Hermes Agent** / framework sejenis.

> **Filosofi dasar:** *Everything is a plugin* — semua kemampuan adalah plugin yang dapat dipasang, dicopot, dan dikonfigurasi ulang. Tidak ada satu agent yang terikat pada satu skill — semua agent dapat memiliki multiple skills yang dikelola melalui dashboard.

---

## ✨ Fitur Utama

| Area | Kemampuan |
|---|---|
| 🤖 **Telegram Bot** | Antarmuka utama: kirim pesan → CEO delegasikan ke tim; `/status`, `/team`, `/delegate`, `/thread`, `/model`, `/retry`, `/pause`, `/resume`, `/skills` |
| 🛰️ **Dashboard real-time** | Status agent (Running / Idle / Error / API Limit / Awaiting Approval), queue depth, model/provider, current task — via **WebSocket** |
| 🔀 **Delegasi hierarkis** | CEO (Captain) → CTO/CMO → Dev/Content, multi-level, audit per hop |
| 📜 **Audit trail** | Append-only session log: system prompts, reasoning, tool calls & results, subagent scheduling, context injections, delegasi |
| 🔁 **Error capture & retry** | Error per agent + stack trace, retry **tanpa restart chain**, status *Partial Completion* |
| 🧩 **Plugin lifecycle** | Install/uninstall/start/stop via dashboard, plugin market (GitHub `topic:dsh-plugin`), auto-restore setelah restart |
| ⚡ **Skill Manager** | CRUD skill, enable/disable, content preview, runtime skills (sandbox VM) |
| 🧠 **Model & Provider** | OpenAI, Anthropic, Qwen, Gemini, Grok, Custom — tanpa lock; tiap agent bisa pakai provider/model berbeda; model list dari `/v1/models`; circuit breaker + quota monitoring |
| 🚀 **Plug-and-play** | `./install.sh` → `agent-platform-bootstrap` → `agent-platform-start`; template agent (CEO/CTO/CMO/Dev/QA/PO), template skill, preset (Standard/Code Mode/Minimal/Creator) |

---

## 🏗️ Arsitektur

```
┌────────────────────────────────────────────────────────────┐
│                     PLUGENT (monorepo)                      │
│                                                            │
│  packages/kernel    Cordis kernel facade                    │
│                     · plugin loader/unloader (reversible)   │
│                     · service container (DI)                │
│                     · typed event bus                       │
│                     · reversible effects                    │
│                                                            │
│  packages/forge     dsh-forge suite (reimplemented)         │
│                     · TeamHub · MailBridge · ModelRouter    │
│                     · Injector · SkillManager · AuditLog    │
│                                                            │
│  packages/runtime   Agent Runtime                           │
│                     · agent loop, sessions, tool execution  │
│                     · templates + presets + delegation      │
│                                                            │
│  packages/telegram  Telegram bot (long polling)             │
│  packages/server    REST API + WebSocket + static dashboard │
│  apps/dashboard     React + Vite dashboard                  │
└────────────────────────────────────────────────────────────┘
```

### Data flow

```
User (Telegram / Dashboard)
    ↓
Telegram Bot Plugin (Cordis plugin)
    ↓
CEO Agent (Cordis plugin) — orchestrator, delegator
    ↓ (TeamHub: delegasi + audit per hop)
CTO / CMO Agent (Cordis plugin)
    ↓ (SkillManager: skill runtime)
Dev / Content Agent (Cordis plugin)
    ↓ (MailBridge: cross-session messaging, offline queue, restart auto-delivery)
Dashboard (React + WebSocket real-time)
```

---

## 🚀 Quick Start

```bash
# 1. Install platform
git clone <platform-repo>
cd Plugent
./install.sh

# 2. Bootstrap project baru
agent-platform-bootstrap /path/to/project --project-name "My Agent Team"
# atau pakai project demo yang sudah ada:
#   node bin/agent-platform-bootstrap.js projects/demo --project-name "My Agent Team"

# 3. Start platform
agent-platform-start --project projects/demo
# atau: npm run demo
```

Buka **http://localhost:3001** → klik **"🚀 Jalankan Delegasi"** di tab Agent Status (demo memakai *mock provider*, tanpa API key).

### Menghubungkan provider sungguhan

Isi `.env` project:

```env
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=...
QWEN_API_KEY=...
GOOGLE_API_KEY=...
GROK_API_KEY=...
TELEGRAM_BOT_TOKEN=...
```

Lalu di dashboard (tab **Model & Provider**) aktifkan provider, klik **List /v1/models**, **Test koneksi**, dan ganti model/provider tiap agent dari kartu agent.

---

## 📁 Struktur Project (hasil bootstrap)

```
my-agent-team/
├── config.json      # agents, providers, plugins, server, telegram, circuitBreaker
├── .env             # API keys (OPENAI_API_KEY, TELEGRAM_BOT_TOKEN, …)
├── data/            # state: team-hub.json, model-router.json, mailboxes.json,
│                    #        plugins.json, skills.json, sessions.json,
│                    #        tokens.json, audit.jsonl (append-only)
├── plugins/         # plugin yang di-inject (symlink / clone)
└── workspace/       # working directory agent (file tools)
```

---

## 🧩 Plugin Development

Plugin Plugent adalah **Cordis plugin** biasa. Manifest mendukung `dsh.bundle.patch` (per spesifikasi DeepSeek Harness):

```json
// my-plugin/package.json
{
  "name": "@my-platform/agent-plugin",
  "main": "index.js",
  "dsh": { "bundle": { "patch": "dist/patch.js" } }
}
```

```js
// my-plugin/dist/patch.js
module.exports = function (ctx, config) {
  ctx.on('ready', () => {
    ctx.emit('system/log', { level: 'info', module: 'my-plugin', message: 'aktif!', ts: Date.now() });
  });
  ctx.platform.provideService('myService', { hello: () => 'hai' });
  ctx.effect(() => () => { /* cleanup saat plugin di-unload (reversible) */ });
};
```

Install dari dashboard: tab **Plugin** → masukkan path direktori / git URL / `owner/repo`, atau browse **Plugin Market** (GitHub `topic:dsh-plugin`) → **1-klik install**. Plugin tersimpan di registry persisten (`data/plugins.json`) dan **auto-restore setelah restart**.

### Skill runtime

Skill dapat berupa bundel tools **atau** kode yang dieksekusi di sandbox VM:

```js
module.exports = async (ctx, input) => {
  return `Halo ${input.name}!`;
};
```

---

## 📡 API (ringkasan)

| Endpoint | Fungsi |
|---|---|
| `GET /api/status` | Status platform |
| `GET/POST /api/agents` · `POST /api/agents/:id/model\|pause\|resume\|retry\|test\|run` | Manajemen agent |
| `GET/POST /api/providers` · `GET /api/providers/:id/models` · `POST /api/providers/:id/test\|reset` | Model & provider |
| `GET /api/plugins` · `POST /api/plugins/install` · `POST /api/plugins/:name/start\|stop\|delete` · `GET /api/plugins/market` | Plugin lifecycle + market |
| `GET/POST/PUT/DELETE /api/skills` · `POST /api/skills/:id/toggle\|preview\|run` | Skill Manager |
| `GET /api/team` · `GET /api/delegations` · `GET /api/delegations/thread/:taskId` · `POST /api/delegations/retry` | Delegasi & thread |
| `GET/POST /api/tasks` | Task board |
| `GET /api/audit` · `GET /api/sessions` · `GET /api/tokens` | Audit & monitoring |
| `GET /api/templates` | Template agent/skill/preset |
| `POST /api/demo/run` | Demo delegasi (mock provider) |
| `WS /ws` | Event real-time (snapshot + semua platform events) |

---

## 🐳 Deployment Notes

- **Persistence**: file-based JSON/JSONL di `data/` (tanpa database eksternal). Untuk skala besar, ganti `JsonStore` dengan Postgres (`DATABASE_URL` di `.env.example`).
- **Telegram**: long polling — tidak perlu webhook/public URL.
- **Keamanan**: dashboard dapat dilindungi dengan `server.authToken` di `config.json` (klien mengirim `Authorization: Bearer <token>`, WS memakai `?token=`).
- **Integrasi Hermes/DSH**: runtime bawaan Plugent kompatibel OpenAI; adapter untuk `hermes` CLI dan `npx @deepseek-ai/dsh web` dapat ditambahkan sebagai plugin (lihat `packages/forge/src/injector.ts` — plugin apa pun yang berekspor Cordis plugin bisa di-inject runtime).

---

## ✅ Peta Pemenuhan Spesifikasi

**P0 (wajib)**
1. ✅ Telegram bot sebagai antarmuka utama (`packages/telegram`)
2. ✅ Dashboard status agent real-time via WebSocket (`packages/server` + `apps/dashboard`)
3. ✅ Delegasi hierarkis CEO → CTO/CMO → sub-agent (`TeamHub` + `AgentRuntime`)
4. ✅ Thread view per agent — audit per hop (`GET /api/delegations/thread/:taskId`)
5. ✅ Error capture & retry per agent tanpa restart sistem (`retryHop`, *Partial Completion*)
6. ✅ Plugin/Skill management via dashboard (`Injector`, `SkillManager`)
7. ✅ Model/Provider switching via dashboard (`ModelRouter`, per-agent `setModel`)
8. ✅ Connection test per agent (`POST /api/agents/:id/test`)

**P1 (pendukung)**
1. ✅ Plugin Market (browse & install dari GitHub `topic:dsh-plugin`)
2. ✅ API limit monitoring (rate-limit header → quota, circuit breaker 80% / cooldown 120s)
3. ✅ Queue management (per-agent queue depth, pause/resume)
4. ✅ Session timeline & tool usage breakdown (AuditLog + token usage)

**P2 (plug-and-play)**
1. ✅ One-click installer (`install.sh`)
2. ✅ Template agent: CEO, CTO, CMO, Dev, QA, Product Owner (+ Content, Social, Assistant)
3. ✅ Template skill: Web Search, File Editor, Office, Code Mode, Subagent
4. ✅ Template preset: Standard, Code Mode, Minimal, Creator

---

## 🛠️ Development

```bash
npm run build        # build packages + dashboard
npm run demo         # start platform dengan project demo
npm run bootstrap    # agent-platform-bootstrap
```

```
packages/kernel   — Cordis facade (PlatformApp, typed events, config loader)
packages/forge    — dsh-forge suite: model-router, team-hub, mail-bridge,
                    injector, skill-manager, audit-log
packages/runtime  — agent loop, tools, templates, presets, delegation
packages/telegram — bot Telegram (long polling)
packages/server   — REST API + WebSocket + static hosting
apps/dashboard    — React dashboard
templates/        — referensi template agent/skill/preset (JSON)
```

---

## 📚 Referensi

1. DeepSeek Harness: https://www.deepseek.com/harness/
2. dsh-forge: https://github.com/alex04130/dsh-forge
3. Agent Team Orchestrator: https://github.com/DeclanJeon/agent-team-orchestrator
4. Hermes Dashboard: https://github.com/Kori-x/hermes-dashboard
5. dsh-plugin topic: https://github.com/topics/dsh-plugin
6. Cordis: https://cordis.js.org

---

*Plugent — everything is a plugin.* 🧩
