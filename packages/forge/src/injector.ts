/**
 * Injector — dsh-forge component (reimplemented).
 *
 * Runtime plugin injection:
 *   - install from: local directory (symlinked into the project's plugins dir),
 *     git URL / GitHub shorthand (cloned), or an npm package name
 *   - dsh.bundle.patch manifest support (plugin declares its patch entry)
 *   - loader.create — dynamic require of the plugin entry, mounted via ctx.plugin()
 *   - persistent registry (data/plugins.json) + auto-restore after restart
 *   - lifecycle: start / stop / delete from the dashboard or API
 */

import type { Context } from '@plugent/kernel';
import { pluginsDir } from '@plugent/kernel';
import { JsonStore, uid, now } from './util';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';

export interface InjectedPlugin {
  name: string;
  source: string;          // original source (dir | git url | npm pkg)
  dir: string;             // plugin directory name inside the project plugins dir
  entry: string;           // resolved entry file relative to plugin dir
  version?: string;
  enabled: boolean;
  installedAt: number;
}

export interface PluginRuntimeStatus {
  name: string;
  status: 'loaded' | 'started' | 'stopped' | 'error' | 'removed';
  error?: string;
}

interface InjectorState {
  registry: InjectedPlugin[];
}

export function Injector(ctx: Context, _config: any = {}) {
  const store = new JsonStore<InjectorState>(ctx.platform.projectDir + '/data/plugins.json');
  const state = store.load({ registry: [] } as InjectorState);

  const scopes = new Map<string, any>();          // plugin name → ForkScope
  const pluginFns = new Map<string, any>();       // plugin name → plugin function
  const statuses = new Map<string, PluginRuntimeStatus>();

  function setStatus(name: string, status: PluginRuntimeStatus['status'], error?: string) {
    statuses.set(name, { name, status, error });
    ctx.emit('plugin/status', { name, status, error, ts: now() });
  }

  function resolveEntry(pluginDir: string): { entry: string; version?: string; name: string } {
    const pkgFile = path.join(pluginDir, 'package.json');
    let name = path.basename(pluginDir);
    let version: string | undefined;
    let entry = 'index.js';
    if (fs.existsSync(pkgFile)) {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
      name = pkg.name || name;
      version = pkg.version;
      // dsh.bundle.patch manifest (per spec 7.2)
      if (pkg.dsh?.bundle?.patch) entry = pkg.dsh.bundle.patch;
      else if (pkg.main) entry = pkg.main;
      else if (pkg.exports) {
        const exp = pkg.exports;
        if (typeof exp === 'string') entry = exp;
        else if (exp['.'] && typeof exp['.'] === 'string') entry = exp['.'];
        else if (exp['.']?.require) entry = exp['.'].require;
        else if (exp['.']?.default) entry = exp['.'].default;
      }
    } else {
      // plain .js entry
      for (const cand of ['index.js', 'index.mjs', 'index.cjs', 'main.js', 'patch.js']) {
        if (fs.existsSync(path.join(pluginDir, cand))) {
          entry = cand;
          break;
        }
      }
    }
    return { entry, version, name };
  }

  function loadPluginFn(pluginDir: string, entry: string): any {
    const entryPath = path.resolve(pluginDir, entry);
    if (!fs.existsSync(entryPath)) {
      throw new Error(`plugin entry not found: ${entryPath}`);
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require(entryPath);
    const fn = mod.default || mod.plugin || mod;
    if (typeof fn !== 'function' && typeof fn !== 'object') {
      throw new Error(`plugin entry must export a Cordis plugin (function or { apply }), got ${typeof fn}`);
    }
    return fn;
  }

  function cloneSource(source: string): string {
    const plugins = pluginsDir(ctx.platform.projectDir);
    let target: string;
    let gitUrl: string | undefined;
    if (source.startsWith('http://') || source.startsWith('https://') || source.startsWith('git@')) {
      gitUrl = source;
    } else if (/^[\w.-]+\/[\w.-]+$/.test(source) && !source.includes('@')) {
      gitUrl = `https://github.com/${source}.git`;
    }
    if (gitUrl) {
      const name = path.basename(gitUrl.replace(/\.git$/, ''));
      target = path.join(plugins, name);
      if (!fs.existsSync(target)) {
        ctx.emit('system/log', { level: 'info', module: 'injector', message: `cloning ${gitUrl}`, ts: now() });
        execSync(`git clone --depth 1 ${gitUrl} ${JSON.stringify(target)}`, { stdio: 'pipe' });
      }
      return target;
    }
    // local directory
    const abs = path.resolve(source);
    if (!fs.existsSync(abs)) throw new Error(`source not found: ${abs}`);
    const name = path.basename(abs);
    target = path.join(plugins, name);
    if (path.resolve(target) !== abs) {
      try {
        fs.symlinkSync(abs, target, 'dir');
      } catch (err: any) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
    return target;
  }

  const service = {
    list(): (InjectedPlugin & PluginRuntimeStatus)[] {
      return state.registry.map((p) => ({
        ...p,
        ...(statuses.get(p.name) || { name: p.name, status: 'stopped' }),
      }));
    },

    get(name: string) {
      return state.registry.find((p) => p.name === name);
    },

    /** Install a plugin at runtime (dir | git url | owner/repo). */
    install(source: string): InjectedPlugin {
      const pluginDir = cloneSource(source);
      const { entry, version, name } = resolveEntry(pluginDir);
      const existing = state.registry.find((p) => p.name === name);
      const record: InjectedPlugin = {
        name,
        source,
        dir: path.basename(pluginDir),
        entry,
        version,
        enabled: true,
        installedAt: existing?.installedAt || now(),
      };
      if (existing) {
        Object.assign(existing, record);
      } else {
        state.registry.push(record);
      }
      store.save(state);
      // load & start
      try {
        const fn = loadPluginFn(pluginDir, entry);
        pluginFns.set(name, fn);
        service.start(name);
        setStatus(name, 'started');
      } catch (err: any) {
        setStatus(name, 'error', err.message);
        throw err;
      }
      return record;
    },

    /** Start a previously installed (or registry-restored) plugin. */
    start(name: string): boolean {
      const record = state.registry.find((p) => p.name === name);
      if (!record) return false;
      if (scopes.has(name)) return true;
      let fn = pluginFns.get(name);
      if (!fn) {
        const pluginDir = path.join(pluginsDir(ctx.platform.projectDir), record.dir || name);
        if (!fs.existsSync(pluginDir)) {
          setStatus(name, 'error', `plugin dir missing: ${pluginDir}`);
          return false;
        }
        fn = loadPluginFn(pluginDir, record.entry);
        pluginFns.set(name, fn);
      }
      try {
        const scope = ctx.plugin(fn, { source: record.source });
        scopes.set(name, scope);
        setStatus(name, 'started');
        return true;
      } catch (err: any) {
        setStatus(name, 'error', err.message);
        return false;
      }
    },

    /** Stop a plugin (reversible — all its effects are disposed). */
    stop(name: string): boolean {
      const scope = scopes.get(name);
      if (!scope) return false;
      scope.dispose();
      scopes.delete(name);
      setStatus(name, 'stopped');
      return true;
    },

    /** Stop + remove from registry (+ unlink symlink when applicable). */
    remove(name: string): boolean {
      service.stop(name);
      const record = state.registry.find((p) => p.name === name);
      if (!record) return false;
      state.registry = state.registry.filter((p) => p.name !== name);
      store.save(state);
      pluginFns.delete(name);
      setStatus(name, 'removed');
      const link = path.join(pluginsDir(ctx.platform.projectDir), record.dir || name);
      if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) {
        try {
          fs.unlinkSync(link);
        } catch { /* ignore */ }
      }
      return true;
    },

    /** Restore all enabled plugins from the registry (auto-restore after restart). */
    restoreAll(): void {
      for (const record of state.registry) {
        if (!record.enabled) continue;
        try {
          const ok = service.start(record.name);
          ctx.emit('system/log', {
            level: ok ? 'info' : 'error',
            module: 'injector',
            message: ok ? `auto-restored plugin ${record.name}` : `failed to restore plugin ${record.name}`,
            ts: now(),
          });
        } catch (err: any) {
          setStatus(record.name, 'error', err.message);
        }
      }
    },

    /** Install a plugin from a GitHub dsh-plugin topic search result. */
    async installFromGithub(repo: string): Promise<InjectedPlugin> {
      return service.install(repo);
    },
  };

  ctx.platform.provideService('injector', service);

  // auto-restore after restart (fires once all plugins are loaded)
  ctx.on('ready', () => {
    service.restoreAll();
  });

  return service;
}

Injector.inject = ['platform'];
