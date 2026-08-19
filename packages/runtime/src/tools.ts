/**
 * Built-in tool implementations for the Agent Runtime.
 * Tools are bundled into skills; skills are enabled per agent.
 */

import type { Context } from '@plugent/kernel';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { inflateRawSync } from 'zlib';

export interface ToolContext {
  ctx: Context;
  agentId: string;
  sessionId?: string;
  taskId?: string;
  workspaceDir: string;
  env: Record<string, string>;
  /** Captain-only: delegate a task to a team member (awaits its completion). */
  delegate?: (to: string, message: string, context?: string) => Promise<{ delegationId: string; result: string; ok: boolean; error?: string }>;
  /** Send a direct message to another agent. */
  message?: (to: string, body: string) => Promise<void>;
  /** Spawn a child agent with model inheritance. */
  spawnSubagent?: (task: string, opts?: { role?: string; provider?: string; model?: string }) => Promise<string>;
}

export interface Tool {
  id: string;
  name: string;
  description: string;
  parameters: Record<string, any>;
  execute(input: any, tctx: ToolContext): Promise<any>;
}

// ---------------------------------------------------------------------------

function guardPath(workspaceDir: string, p: string): string {
  const resolved = path.resolve(workspaceDir, p);
  if (resolved !== workspaceDir && !resolved.startsWith(workspaceDir + path.sep)) {
    throw new Error(`path escapes workspace: ${p}`);
  }
  return resolved;
}

function ensureWorkspace(workspaceDir: string): void {
  fs.mkdirSync(workspaceDir, { recursive: true });
}

function truncateOutput(s: string, max = 20_000): string {
  return s.length > max ? s.slice(0, max) + `\n… (truncated, ${s.length - max} chars)` : s;
}

// ---------------------------------------------------------------------------
// web.search — multi-engine (Exa, DuckDuckGo, Bing)
// ---------------------------------------------------------------------------

async function ddgSearch(q: string): Promise<any[]> {
  try {
    const res = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), {
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Plugent/0.1' },
    });
    const html = await res.text();
    const results: any[] = [];
    const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs;
    const snipRe = /<a[^>]*class="result__snippet"[^>]*>(.*?)<\/a>/gs;
    const links = [...html.matchAll(linkRe)];
    const snips = [...html.matchAll(snipRe)];
    for (let i = 0; i < Math.min(links.length, 6); i++) {
      const url = links[i][1].replace(/^\/\/duckduckgo\.com\/l\/\?uddg=/, '');
      results.push({
        engine: 'duckduckgo',
        title: links[i][2].replace(/<[^>]+>/g, ''),
        url: decodeURIComponent(url),
        snippet: snips[i]?.[1]?.replace(/<[^>]+>/g, '') || '',
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function exaSearch(q: string, apiKey: string): Promise<any[]> {
  try {
    const res = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ query: q, numResults: 5, contents: { text: { maxCharacters: 400 } } }),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    return (data.results || []).map((r: any) => ({
      engine: 'exa', title: r.title || '', url: r.url, snippet: (r.text || '').slice(0, 400),
    }));
  } catch {
    return [];
  }
}

async function bingSearch(q: string, apiKey: string): Promise<any[]> {
  try {
    const res = await fetch('https://api.bing.microsoft.com/v7.0/search?q=' + encodeURIComponent(q), {
      headers: { 'Ocp-Apim-Subscription-Key': apiKey },
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    return (data.webPages?.value || []).slice(0, 5).map((r: any) => ({
      engine: 'bing', title: r.name, url: r.url, snippet: r.snippet,
    }));
  } catch {
    return [];
  }
}

export const webSearchTool: Tool = {
  id: 'web.search',
  name: 'web.search',
  description: 'Search the web using multiple engines (Exa, DuckDuckGo, Bing). Returns ranked results with title, url and snippet.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Search query' } },
    required: ['query'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    const q = String(input.query || input.q || '').trim();
    if (!q) return { error: 'query is required' };
    const engines: Promise<any[]>[] = [ddgSearch(q)];
    if (tctx.env['EXA_API_KEY']) engines.push(exaSearch(q, tctx.env['EXA_API_KEY']));
    if (tctx.env['BING_API_KEY']) engines.push(bingSearch(q, tctx.env['BING_API_KEY']));
    const results = (await Promise.all(engines)).flat().slice(0, 8);
    if (!results.length) return { query: q, results: [], note: 'no results' };
    return { query: q, results };
  },
};

// ---------------------------------------------------------------------------
// File tools — read / write / edit / list / search (workspace-scoped)
// ---------------------------------------------------------------------------

export const fileReadTool: Tool = {
  id: 'file.read',
  name: 'file.read',
  description: 'Read a text file from the workspace. Supports line ranges.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path in workspace' },
      lines: { type: 'string', description: 'Optional range like "1-80"' },
    },
    required: ['path'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const file = guardPath(tctx.workspaceDir, String(input.path));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { error: `file not found: ${input.path}` };
    let text = fs.readFileSync(file, 'utf8');
    if (input.lines) {
      const [a, b] = String(input.lines).split('-').map((n) => parseInt(n, 10));
      const lines = text.split('\n');
      text = lines.slice(Math.max(0, (a || 1) - 1), b ? b : undefined).join('\n');
    }
    return { path: input.path, size: fs.statSync(file).size, content: truncateOutput(text, 30_000) };
  },
};

export const fileWriteTool: Tool = {
  id: 'file.write',
  name: 'file.write',
  description: 'Create or overwrite a text file in the workspace.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path in workspace' },
      content: { type: 'string', description: 'Full file content' },
    },
    required: ['path', 'content'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const file = guardPath(tctx.workspaceDir, String(input.path));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(input.content ?? ''), 'utf8');
    return { ok: true, path: input.path, bytes: fs.statSync(file).size };
  },
};

export const fileEditTool: Tool = {
  id: 'file.edit',
  name: 'file.edit',
  description: 'str_replace_editor-style edit: replace an exact string in a file with a new string.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string', description: 'Exact text to replace' },
      new_string: { type: 'string', description: 'Replacement text' },
      replace_all: { type: 'boolean', description: 'Replace all occurrences (default false)' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const file = guardPath(tctx.workspaceDir, String(input.path));
    if (!fs.existsSync(file)) return { error: `file not found: ${input.path}` };
    const text = fs.readFileSync(file, 'utf8');
    const oldStr = String(input.old_string);
    if (!text.includes(oldStr)) return { error: 'old_string not found in file' };
    const count = input.replace_all ? text.split(oldStr).length - 1 : 1;
    const updated = input.replace_all ? text.split(oldStr).join(String(input.new_string)) : text.replace(oldStr, String(input.new_string));
    fs.writeFileSync(file, updated, 'utf8');
    return { ok: true, path: input.path, replacements: count };
  },
};

export const fileListTool: Tool = {
  id: 'file.list',
  name: 'file.list',
  description: 'List files in a workspace directory (recursive optional).',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory (default ".")' },
      recursive: { type: 'boolean' },
    },
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const dir = guardPath(tctx.workspaceDir, String(input.path || '.'));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { error: `dir not found: ${input.path}` };
    const out: string[] = [];
    const walk = (d: string, prefix: string) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (input.recursive) walk(path.join(d, entry.name), rel);
        } else {
          out.push(rel);
        }
      }
    };
    walk(dir, '');
    return { dir: input.path || '.', files: out.slice(0, 500), total: out.length };
  },
};

export const fileSearchTool: Tool = {
  id: 'file.search',
  name: 'file.search',
  description: 'Search file contents in the workspace with a regex or plain string.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string' },
      glob: { type: 'string', description: 'Filename filter, e.g. "*.ts" (default all)' },
    },
    required: ['pattern'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const pattern = String(input.pattern);
    const glob = input.glob ? String(input.glob) : null;
    const matches: any[] = [];
    const walk = (d: string) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          if (glob && !entry.name.endsWith(glob.replace('*', ''))) continue;
          try {
            const lines = fs.readFileSync(full, 'utf8').split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (new RegExp(pattern).test(lines[i])) {
                matches.push({ file: path.relative(tctx.workspaceDir, full), line: i + 1, text: lines[i].slice(0, 200) });
                if (matches.length >= 100) return;
              }
            }
          } catch { /* binary */ }
        }
      }
    };
    walk(tctx.workspaceDir);
    return { pattern, matches, total: matches.length };
  },
};

// ---------------------------------------------------------------------------
// shell.exec — run a shell command in the workspace
// ---------------------------------------------------------------------------

export const shellExecTool: Tool = {
  id: 'shell.exec',
  name: 'shell.exec',
  description: 'Run a shell command in the agent workspace and return stdout/stderr. Use for build, test, git, npm etc.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeoutMs: { type: 'number', description: 'Timeout in ms (default 30000, max 120000)' },
    },
    required: ['command'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const cmd = String(input.command);
    const timeout = Math.min(Number(input.timeoutMs) || 30_000, 120_000);
    return new Promise((resolve) => {
      execFile('/bin/bash', ['-c', cmd], { cwd: tctx.workspaceDir, timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          exitCode: err ? (err as any).code ?? 1 : 0,
          stdout: truncateOutput(stdout, 20_000),
          stderr: truncateOutput(stderr, 10_000),
          error: err ? err.message : undefined,
        });
      });
    });
  },
};

// ---------------------------------------------------------------------------
// office.preview — office document preview (docx text, pdf, text formats)
// ---------------------------------------------------------------------------

function readDocxText(buf: Buffer): string | null {
  try {
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) return null;
    const cdCount = buf.readUInt16LE(eocd + 10);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    let pos = cdOffset;
    const entries: { name: string; offset: number; size: number }[] = [];
    for (let i = 0; i < cdCount; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) break;
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const compSize = buf.readUInt32LE(pos + 20);
      const localOffset = buf.readUInt32LE(pos + 42);
      entries.push({
        name: buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'),
        offset: localOffset,
        size: compSize,
      });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    const entry = entries.find((e) => e.name === 'word/document.xml');
    if (!entry) return null;
    const lh = entry.offset;
    const compMethod = buf.readUInt16LE(lh + 8);
    const nameLen = buf.readUInt16LE(lh + 26);
    const extraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + nameLen + extraLen;
    const data = buf.subarray(dataStart, dataStart + entry.size);
    let xml: Buffer;
    if (compMethod === 0) xml = data;
    else if (compMethod === 8) xml = inflateRawSync(data);
    else return null;
    return xml
      .toString('utf8')
      .replace(/<w:p[ >]/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return null;
  }
}

export const officePreviewTool: Tool = {
  id: 'office.preview',
  name: 'office.preview',
  description: 'Preview office/text documents (docx, pdf, md, txt, json, csv, yaml) as text.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path in workspace' },
      maxChars: { type: 'number' },
    },
    required: ['path'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const file = guardPath(tctx.workspaceDir, String(input.path));
    if (!fs.existsSync(file)) return { error: `file not found: ${input.path}` };
    const maxChars = Number(input.maxChars) || 20_000;
    const ext = path.extname(file).toLowerCase();
    const stat = fs.statSync(file);
    if (ext === '.docx') {
      const text = readDocxText(fs.readFileSync(file));
      return { path: input.path, type: 'docx', size: stat.size, content: text ? truncateOutput(text, maxChars) : '(unable to parse docx)' };
    }
    if (ext === '.pdf') {
      return { path: input.path, type: 'pdf', size: stat.size, note: 'PDF preview: use `pdftotext` shell tool for full text extraction.', content: '' };
    }
    const text = fs.readFileSync(file, 'utf8');
    return { path: input.path, type: ext.slice(1) || 'text', size: stat.size, content: truncateOutput(text, maxChars) };
  },
};

// ---------------------------------------------------------------------------
// code.mode — multi-step program generation & execution
// ---------------------------------------------------------------------------

export const codeModeTool: Tool = {
  id: 'code.mode',
  name: 'code.mode',
  description: 'Execute a generated program (JavaScript or TypeScript). The program runs in the workspace with stdin=JSON input, and its stdout is returned. Multi-step orchestration via the Code Mode SDK.',
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'Program source (JS or TS). Use process.stdin to read input JSON.' },
      input: { type: 'object', description: 'JSON input passed to the program via stdin' },
      timeoutMs: { type: 'number' },
    },
    required: ['code'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    ensureWorkspace(tctx.workspaceDir);
    const code = String(input.code);
    const timeout = Math.min(Number(input.timeoutMs) || 20_000, 120_000);
    const runDir = path.join(tctx.workspaceDir, '.plugent-runtime');
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, `program-${Date.now()}.${/^import|^export|:\s*(string|number|boolean|any)\b/.test(code) ? 'ts' : 'mjs'}`);
    fs.writeFileSync(file, code, 'utf8');
    return new Promise((resolve) => {
      const args = ['--experimental-strip-types', file];
      const child = execFile(process.execPath, args, { cwd: tctx.workspaceDir, timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        try {
          fs.unlinkSync(file);
        } catch { /* ignore */ }
        resolve({
          ok: !err,
          exitCode: err ? (err as any).code ?? 1 : 0,
          stdout: truncateOutput(stdout, 20_000),
          stderr: truncateOutput(stderr, 10_000),
          error: err ? err.message : undefined,
        });
      });
      if (input.input !== undefined) {
        child.stdin?.end(JSON.stringify(input.input));
      } else {
        child.stdin?.end();
      }
    });
  },
};

// ---------------------------------------------------------------------------
// runtime.inspect — runtime introspection (Creator preset)
// ---------------------------------------------------------------------------

export const runtimeInspectTool: Tool = {
  id: 'runtime.inspect',
  name: 'runtime.inspect',
  description: 'Inspect the platform runtime: agents, team tree, providers, plugins, skills, queues, quotas.',
  parameters: {
    type: 'object',
    properties: { section: { type: 'string', enum: ['agents', 'team', 'providers', 'plugins', 'skills', 'quotas', 'all'] } },
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    const section = input.section || 'all';
    const out: any = {};
    const { ctx } = tctx;
    if (section === 'agents' || section === 'all') {
      out.agents = (ctx.agents?.list?.() || []).map((a: any) => ({
        id: a.id, role: a.role, status: a.status, phase: a.phase, provider: a.provider, model: a.model,
        queueDepth: a.queue?.length ?? 0, currentTask: a.currentTask, captain: a.captain,
      }));
    }
    if (section === 'team' || section === 'all') out.team = ctx.teamHub?.getTree?.() || [];
    if (section === 'providers' || section === 'all') {
      out.providers = (ctx.modelRouter?.listProviders?.() || []).map((p: any) => ({
        id: p.id, name: p.name, type: p.type, enabled: p.enabled, tier: p.tier, baseUrl: p.baseUrl,
      }));
    }
    if (section === 'plugins' || section === 'all') out.plugins = ctx.injector?.list?.() || [];
    if (section === 'skills' || section === 'all') out.skills = (ctx.skillManager?.list?.() || []).map((s: any) => ({ name: s.name, enabled: s.enabled, tools: s.tools }));
    if (section === 'quotas' || section === 'all') out.quotas = ctx.modelRouter?.getAllQuotas?.() || {};
    return out;
  },
};

// ---------------------------------------------------------------------------
// team.delegate — captain-only delegation tool
// ---------------------------------------------------------------------------

export const teamDelegateTool: Tool = {
  id: 'team.delegate',
  name: 'team.delegate',
  description:
    'Delegate a task to a team member (agent id). Use only as a captain. The member will process the task; this tool returns the member\'s final result when it completes. Pass your reconstruction of the task as `message`.',
  parameters: {
    type: 'object',
    properties: {
      to: { type: 'string', description: 'Target agent id, e.g. "cto", "cmo", "dev"' },
      message: { type: 'string', description: 'The reconstructed task message for the member' },
      context: { type: 'string', description: 'Extra context/instructions (optional)' },
    },
    required: ['to', 'message'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    if (!tctx.delegate) return { error: 'team.delegate is not available for this agent (captain only)' };
    const to = String(input.to).toLowerCase().replace(/[^a-z0-9-]/g, '');
    const message = String(input.message || '');
    if (!to || !message) return { error: 'both `to` and `message` are required' };
    return tctx.delegate(to, message, input.context);
  },
};

export const teamMessageTool: Tool = {
  id: 'team.message',
  name: 'team.message',
  description: 'Send a direct message to another team member (async, non-blocking).',
  parameters: {
    type: 'object',
    properties: {
      to: { type: 'string' },
      body: { type: 'string' },
    },
    required: ['to', 'body'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    if (!tctx.message) return { error: 'team.message not available' };
    await tctx.message(String(input.to), String(input.body));
    return { ok: true, to: input.to };
  },
};

export const subagentSpawnTool: Tool = {
  id: 'subagent.spawn',
  name: 'subagent.spawn',
  description: 'Spawn a child subagent to work on a task in isolation. The subagent inherits the parent\'s model & provider (no silent upgrade to a more expensive tier). Returns the subagent\'s final answer.',
  parameters: {
    type: 'object',
    properties: {
      task: { type: 'string' },
      role: { type: 'string', enum: ['dev', 'qa', 'content', 'social', 'product-owner', 'assistant'], description: 'Role template for the subagent' },
    },
    required: ['task'],
  },
  async execute(input: any, tctx: ToolContext): Promise<any> {
    if (!tctx.spawnSubagent) return { error: 'subagent.spawn not available' };
    const result = await tctx.spawnSubagent(String(input.task), { role: input.role });
    return { ok: true, result };
  },
};

// ---------------------------------------------------------------------------

export const ALL_TOOLS: Record<string, Tool> = {
  'web.search': webSearchTool,
  'file.read': fileReadTool,
  'file.write': fileWriteTool,
  'file.edit': fileEditTool,
  'file.list': fileListTool,
  'file.search': fileSearchTool,
  'shell.exec': shellExecTool,
  'office.preview': officePreviewTool,
  'code.mode': codeModeTool,
  'runtime.inspect': runtimeInspectTool,
  'team.delegate': teamDelegateTool,
  'team.message': teamMessageTool,
  'subagent.spawn': subagentSpawnTool,
};

export function toolToDef(tool: Tool) {
  return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}
