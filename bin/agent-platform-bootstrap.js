#!/usr/bin/env node
/**
 * agent-platform-bootstrap <path> --project-name "My Agent Team"
 *
 * Scaffolds a new Plugent project: config.json, .env, data/plugins/workspace dirs,
 * a ready-made agent team (CEO/CTO/CMO/Dev/QA/Content/Social/PO), providers and skills.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const target = args.find((a) => !a.startsWith('-')) || '.';
const projectName = flag('--project-name') || 'My Agent Team';

function buildConfig(projectName) {
  return {
    projectName,
    version: '0.1.0',
    providers: {
      openai: { id: 'openai', name: 'OpenAI', type: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', tier: 'premium', enabled: false },
      anthropic: { id: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com', tier: 'premium', enabled: false },
      qwen: { id: 'qwen', name: 'Qwen (DashScope)', type: 'openai-compatible', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', tier: 'medium', enabled: false },
      gemini: { id: 'gemini', name: 'Google Gemini', type: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', tier: 'medium', enabled: false },
      grok: { id: 'grok', name: 'Grok (xAI)', type: 'openai-compatible', baseUrl: 'https://api.x.ai/v1', tier: 'premium', enabled: false },
      mock: { id: 'mock', name: 'Mock (keyless demo)', type: 'mock', baseUrl: 'mock://local', tier: 'cheap', enabled: true },
    },
    agents: [
      { id: 'ceo', name: 'CEO Agent', role: 'ceo', skills: ['web-search', 'subagent'], preset: 'standard', provider: 'mock', model: 'mock-1' },
      { id: 'cto', name: 'CTO Agent', role: 'cto', captain: 'ceo', skills: ['web-search', 'file-editor', 'code-mode'], preset: 'standard' },
      { id: 'cmo', name: 'CMO Agent', role: 'cmo', captain: 'ceo', skills: ['web-search'], preset: 'standard' },
      { id: 'product-owner', name: 'Product Owner', role: 'product-owner', captain: 'ceo', skills: ['office'], preset: 'minimal' },
      { id: 'dev', name: 'Dev Agent', role: 'dev', captain: 'cto', skills: ['file-editor', 'code-mode'], preset: 'standard' },
      { id: 'qa', name: 'QA Agent', role: 'qa', captain: 'cto', skills: ['file-editor', 'shell.exec'], preset: 'standard' },
      { id: 'content', name: 'Content Agent', role: 'content', captain: 'cmo', skills: ['file-editor', 'office'], preset: 'standard' },
      { id: 'social', name: 'Social Agent', role: 'social', captain: 'cmo', skills: ['web-search'], preset: 'standard' },
    ],
    skills: [],
    plugins: [],
    server: { port: 3001, host: '0.0.0.0' },
    telegram: { enabled: false },
    circuitBreaker: { threshold: 0.8, cooldownMs: 120000 },
  };
}

const ENV_TEMPLATE = `# ===== Plugent environment =====
# Harness
DSH_HOME=~/.dsh
DSH_PROFILE=web

# Provider keys (akan otomatis dipetakan ke config.json)
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
QWEN_API_KEY=
GOOGLE_API_KEY=
GROK_API_KEY=
EXA_API_KEY=
BING_API_KEY=

# Telegram bot (opsional — antarmuka utama)
TELEGRAM_BOT_TOKEN=

# Dashboard
DASHBOARD_PORT=3001
WEBSOCKET_PORT=3002
`;

function main() {
  const dir = path.resolve(target);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });

  const cfgFile = path.join(dir, 'config.json');
  if (fs.existsSync(cfgFile)) {
    console.log(`⚠️  ${cfgFile} sudah ada — dilewati.`);
  } else {
    fs.writeFileSync(cfgFile, JSON.stringify(buildConfig(projectName), null, 2));
    console.log(`✓ config.json (${projectName})`);
  }
  const envFile = path.join(dir, '.env');
  if (!fs.existsSync(envFile)) {
    fs.writeFileSync(envFile, ENV_TEMPLATE);
    console.log('✓ .env (template)');
  }
  console.log(`\n✅ Project "${projectName}" siap di ${dir}`);
  console.log('\nLangkah berikutnya:');
  console.log('  1. Isi API key di .env (atau biarkan mock provider untuk demo)');
  console.log('  2. Jalankan:  agent-platform-start --project ' + dir);
  console.log('  3. Buka dashboard: http://localhost:3001');
  console.log('  4. (Opsional) Atur TELEGRAM_BOT_TOKEN untuk antarmuka Telegram');
}

main();
