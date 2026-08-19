#!/usr/bin/env node
/**
 * agent-platform-start [--project <dir>]
 *
 * Boots the Plugent platform (Cordis kernel + forge + runtime + telegram + dashboard)
 * for the given project directory (default: ./ or projects/demo).
 */
'use strict';

const path = require('path');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const projectDir = flag('--project');

// resolve platform root (works from repo root or from a linked install)
let kernel;
try {
  kernel = require('@plugent/kernel');
} catch {
  const root = path.resolve(__dirname, '..');
  kernel = require(path.join(root, 'packages/kernel/dist/index.js'));
  module.paths.push(path.join(root, 'node_modules'));
  require('@plugent/forge');
}

const { PlatformApp } = kernel;

async function main() {
  const app = new PlatformApp({ projectDir });
  app.load();

  const forge = require('@plugent/forge');
  const runtime = require('@plugent/runtime');
  const telegram = require('@plugent/telegram');
  const server = require('@plugent/server');

  // mount platform plugins (all reversible on stop)
  app.plugin(forge.Forge, {});
  app.plugin(runtime.AgentRuntime, {});
  app.plugin(telegram.TelegramBot, app.config.telegram || {});
  app.plugin(server.DashboardServer, {
    port: Number(process.env.DASHBOARD_PORT) || app.config.server.port || 3001,
    host: app.config.server.host || '0.0.0.0',
  });

  // graceful shutdown
  const shutdown = async (signal) => {
    console.log(`\n[plugent] ${signal} — menghentikan platform (semua efek plugin di-reverse)…`);
    try {
      await app.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await app.start();
  const cfg = app.config;
  console.log('');
  console.log('┌──────────────────────────────────────────────┐');
  console.log('│  🧠 Plugent — Agent Orchestration Platform   │');
  console.log('└──────────────────────────────────────────────┘');
  console.log(`  project : ${cfg.projectName} (${app.projectDir})`);
  console.log(`  agents  : ${cfg.agents.length} agent terdaftar`);
  console.log(`  dashboard: http://localhost:${cfg.server.port || 3001}`);
  console.log(`  websocket: ws://localhost:${cfg.server.port || 3001}/ws`);
  console.log(`  telegram: ${cfg.telegram?.enabled && cfg.telegram?.token ? 'aktif' : 'nonaktif (set TELEGRAM_BOT_TOKEN)'}`);
  console.log('');
}

main().catch((err) => {
  console.error('[plugent] gagal start:', err);
  process.exit(1);
});
