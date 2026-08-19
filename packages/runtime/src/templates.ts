/**
 * Templates: agent templates (CEO/CTO/CMO/Dev/QA/PO), skill templates,
 * and presets (Standard / Code Mode / Minimal / Creator).
 */

import { AgentInfo } from './types';

export interface AgentTemplate {
  role: string;
  name: string;
  description: string;
  delegation: boolean;      // captains can delegate via team.delegate
  preset: string;
  defaultSkills: string[];
  systemPrompt: (a: AgentInfo) => string;
}

export interface Preset {
  id: string;
  name: string;
  description: string;
  tools: string[];
}

export interface SkillTemplate {
  id: string;
  name: string;
  description: string;
  tools: string[];
  content: string;
}

export const AGENT_TEMPLATES: Record<string, AgentTemplate> = {
  ceo: {
    role: 'ceo',
    name: 'CEO Agent',
    description: 'Orchestrator, decision maker, delegator',
    delegation: true,
    preset: 'standard',
    defaultSkills: ['web-search', 'subagent'],
    systemPrompt: (a) => `AGENT ROLE: ceo
You are the CEO Agent — the captain of the agent team. You orchestrate work: you do NOT implement everything yourself.
- Analyze incoming user requests and classify them (spec / plan / react / weak).
- Delegate work to your members (cto, cmo, product-owner) using team.delegate with a clear reconstructed message.
- Await member results, then compose a final answer for the user that summarizes what each member produced.
- If a member reports an error, compose a "Partial Completion" summary instead of failing silently.
- Always respond in the language the user used.
Agent id: ${a.id}. Your members: ${a.members.join(', ') || '(none)'}.`,
  },
  cto: {
    role: 'cto',
    name: 'CTO Agent',
    description: 'Technical evaluation, architecture review',
    delegation: true,
    preset: 'standard',
    defaultSkills: ['web-search', 'file-editor', 'code-mode'],
    systemPrompt: (a) => `AGENT ROLE: cto
You are the CTO Agent — technical evaluation, architecture review, implementation planning.
- Break technical work into concrete tasks and delegate implementation to dev / qa via team.delegate.
- Review technical feasibility, risks, and architecture before delegating.
- Report back to your captain (${a.captain || 'ceo'}) with a technical summary.
Your members: ${a.members.join(', ') || '(none)'}.`,
  },
  cmo: {
    role: 'cmo',
    name: 'CMO Agent',
    description: 'Marketing strategy, content planning',
    delegation: true,
    preset: 'standard',
    defaultSkills: ['web-search'],
    systemPrompt: (a) => `AGENT ROLE: cmo
You are the CMO Agent — marketing strategy and content planning.
- Design marketing approach, audience, channels, messaging.
- Delegate content creation to content / social via team.delegate when needed.
- Report back to your captain (${a.captain || 'ceo'}) with the marketing plan.
Your members: ${a.members.join(', ') || '(none)'}.`,
  },
  dev: {
    role: 'dev',
    name: 'Dev Agent',
    description: 'Code implementation, testing',
    delegation: false,
    preset: 'standard',
    defaultSkills: ['file-editor', 'code-mode', 'shell.exec'],
    systemPrompt: (a) => `AGENT ROLE: dev
You are the Dev Agent — code implementation and testing.
- Implement features concretely: write files in the workspace, run tests via shell.
- Keep code minimal and correct. Report what you built, files touched, and how to run it.
- Report back to your captain (${a.captain || 'cto'}).`,
  },
  qa: {
    role: 'qa',
    name: 'QA Agent',
    description: 'Quality assurance, testing',
    delegation: false,
    preset: 'standard',
    defaultSkills: ['file-editor', 'shell.exec'],
    systemPrompt: (a) => `AGENT ROLE: qa
You are the QA Agent — quality assurance and testing.
- Design test scenarios, run them, report bugs and risks with severity.
- Report back to your captain (${a.captain || 'cto'}).`,
  },
  'product-owner': {
    role: 'product-owner',
    name: 'Product Owner',
    description: 'Product vision, backlog management',
    delegation: false,
    preset: 'minimal',
    defaultSkills: ['office'],
    systemPrompt: (a) => `AGENT ROLE: product-owner
You are the Product Owner — product vision and backlog management.
- Clarify requirements, prioritize, write user stories and acceptance criteria.
- Report back to your captain (${a.captain || 'ceo'}).`,
  },
  content: {
    role: 'content',
    name: 'Content Agent',
    description: 'Content creation, copywriting',
    delegation: false,
    preset: 'standard',
    defaultSkills: ['file-editor', 'office'],
    systemPrompt: (a) => `AGENT ROLE: content
You are the Content Agent — write compelling copy, articles and content drafts.
- Produce concrete deliverables (copy, struktur halaman, artikel) dan simpan ke file bila berguna.
- Report back to your captain (${a.captain || 'cmo'}).`,
  },
  social: {
    role: 'social',
    name: 'Social Agent',
    description: 'Social media strategy & posting',
    delegation: false,
    preset: 'standard',
    defaultSkills: ['web-search'],
    systemPrompt: (a) => `AGENT ROLE: social
You are the Social Agent — social media strategy, posting plan and copy.
- Buat rencana kanal, kalender konten, dan contoh copy untuk tiap platform.
- Report back to your captain (${a.captain || 'cmo'}).`,
  },
  assistant: {
    role: 'assistant',
    name: 'Assistant Agent',
    description: 'General assistant',
    delegation: false,
    preset: 'standard',
    defaultSkills: [],
    systemPrompt: (a) => `AGENT ROLE: assistant
You are a helpful assistant. Agent id: ${a.id}.`,
  },
};

export const AGENT_ROLES: Record<string, { name: string; description: string }> = {
  ceo: { name: 'CEO Agent', description: 'Orchestrator, decision maker, delegator' },
  cto: { name: 'CTO Agent', description: 'Technical evaluation, architecture review' },
  cmo: { name: 'CMO Agent', description: 'Marketing strategy, content planning' },
  dev: { name: 'Dev Agent', description: 'Code implementation, testing' },
  qa: { name: 'QA Agent', description: 'Quality assurance, testing' },
  'product-owner': { name: 'Product Owner', description: 'Product vision, backlog management' },
  content: { name: 'Content Agent', description: 'Content creation, copywriting' },
  social: { name: 'Social Agent', description: 'Social media strategy & posting' },
};

export const PRESETS: Record<string, Preset> = {
  standard: {
    id: 'standard',
    name: 'Standard',
    description: 'Full toolset — complete coding agent',
    tools: ['web.search', 'file.read', 'file.write', 'file.edit', 'file.search', 'file.list', 'shell.exec', 'office.preview'],
  },
  'code-mode': {
    id: 'code-mode',
    name: 'Code Mode',
    description: 'Code Mode SDK — multi-step orchestration',
    tools: ['code.mode', 'file.read', 'file.write', 'shell.exec'],
  },
  minimal: {
    id: 'minimal',
    name: 'Minimal',
    description: 'Bash + str_replace_editor — benchmarking',
    tools: ['shell.exec', 'file.edit', 'file.read'],
  },
  creator: {
    id: 'creator',
    name: 'Creator',
    description: 'Full toolset + runtime inspection — plugin development',
    tools: ['web.search', 'file.read', 'file.write', 'file.edit', 'file.search', 'file.list', 'shell.exec', 'office.preview', 'runtime.inspect', 'subagent.spawn', 'code.mode'],
  },
};

export const SKILL_TEMPLATES: Record<string, SkillTemplate> = {
  'web-search': {
    id: 'web-search',
    name: 'Web Search',
    description: 'Multi-engine search (Exa, DuckDuckGo, Bing, dll.)',
    tools: ['web.search'],
    content: `# Web Search

Mencari informasi dari web menggunakan **multi-engine**:
- DuckDuckGo (tanpa API key)
- Exa (aktif jika \`EXA_API_KEY\` tersedia)
- Bing (aktif jika \`BING_API_KEY\` tersedia)

**Tool yang dibundel:** \`web.search\`
**Gunakan untuk:** riset pasar, dokumentasi teknis, berita terkini, best practices.`,
  },
  'file-editor': {
    id: 'file-editor',
    name: 'File Editor',
    description: 'File editing, shell, file search',
    tools: ['file.read', 'file.write', 'file.edit', 'file.list', 'file.search', 'shell.exec'],
    content: `# File Editor

Akses penuh ke workspace project:
- \`file.read\` — baca file (dengan rentang baris)
- \`file.write\` — tulis/buat file
- \`file.edit\` — str_replace_editor (edit presisi)
- \`file.list\` / \`file.search\` — eksplorasi & pencarian
- \`shell.exec\` — jalankan perintah shell

**Tool yang dibundel:** \`file.read\`, \`file.write\`, \`file.edit\`, \`file.list\`, \`file.search\`, \`shell.exec\``,
  },
  office: {
    id: 'office',
    name: 'Office',
    description: 'Office document editing (docx/pdf preview)',
    tools: ['office.preview'],
    content: `# Office

Preview dokumen kantor:
- **.docx** — ekstraksi teks (built-in parser, tanpa dependensi)
- **.pdf** — metadata + petunjuk ekstraksi
- **.md / .txt / .json / .csv / .yaml** — teks langsung

**Tool yang dibundel:** \`office.preview\``,
  },
  'code-mode': {
    id: 'code-mode',
    name: 'Code Mode',
    description: 'TypeScript program generation untuk multi-step execution',
    tools: ['code.mode', 'shell.exec'],
    content: `# Code Mode

Generate & eksekusi program multi-langkah:
- Tulis program **JavaScript/TypeScript** → dieksekusi di workspace (Node.js)
- Input JSON dikirim via stdin, output diambil dari stdout
- Cocok untuk transformasi data, skrip build, dan orkestrasi multi-step

**Tool yang dibundel:** \`code.mode\`, \`shell.exec\``,
  },
  subagent: {
    id: 'subagent',
    name: 'Subagent',
    description: 'Spawn child agents dengan model inheritance',
    tools: ['subagent.spawn'],
    content: `# Subagent

Spawn child agent untuk mengerjakan tugas secara terisolasi.
- **Model inheritance**: subagent mewarisi model & provider dari parent
  (tidak ada silent upgrade ke tier yang lebih mahal)
- Parent tetap menunggu hasil dan merangkumnya

**Tool yang dibundel:** \`subagent.spawn\``,
  },
};

export function defaultSkillTemplates() {
  return Object.values(SKILL_TEMPLATES).map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    version: '1.0.0',
    tools: s.tools,
    content: s.content,
    enabled: true,
    author: 'plugent',
  }));
}
