/**
 * SkillManager — dsh-forge component (reimplemented).
 *
 * Unified skill management:
 *   - CRUD skills (persisted in data/skills.json)
 *   - enable / disable per skill
 *   - content preview (markdown source rendered in the dashboard)
 *   - runtime skills — executable code evaluated at runtime
 *   - skills bundle tool sets; agents enable skills to gain capabilities
 */

import type { Context } from '@plugent/kernel';
import { JsonStore, uid, now } from './util';
import * as vm from 'vm';

export interface Skill {
  id: string;
  name: string;
  description: string;
  version: string;
  tools: string[];          // tool ids bundled by this skill
  runtime?: string;         // executable JS (runtime skills)
  content: string;          // markdown preview content
  enabled: boolean;
  author?: string;
  ts: number;
}

interface SkillState {
  skills: Record<string, Skill>;
}

export function SkillManager(ctx: Context, _config: any = {}) {
  const store = new JsonStore<SkillState>(ctx.platform.projectDir + '/data/skills.json');
  const state = store.load({ skills: {} } as SkillState);

  function persist() {
    store.save(state);
  }

  const service = {
    list(): Skill[] {
      return Object.values(state.skills).sort((a, b) => a.name.localeCompare(b.name));
    },

    get(id: string): Skill | undefined {
      return state.skills[id];
    },

    getByName(name: string): Skill | undefined {
      return service.list().find((s) => s.name === name);
    },

    create(skill: Partial<Skill> & { name: string; description?: string }): Skill {
      const record: Skill = {
        id: skill.id || uid('skill_'),
        name: skill.name,
        description: skill.description || '',
        version: skill.version || '0.1.0',
        tools: skill.tools || [],
        runtime: skill.runtime,
        content: skill.content || `# ${skill.name}\n\n${skill.description || ''}`,
        enabled: skill.enabled ?? true,
        author: skill.author || 'dashboard',
        ts: now(),
      };
      state.skills[record.id] = record;
      persist();
      return record;
    },

    update(id: string, patch: Partial<Skill>): Skill | undefined {
      const skill = state.skills[id];
      if (!skill) return undefined;
      Object.assign(skill, patch, { ts: now() });
      persist();
      return skill;
    },

    remove(id: string): boolean {
      const ok = delete state.skills[id];
      persist();
      return ok;
    },

    setEnabled(id: string, enabled: boolean): Skill | undefined {
      const skill = service.update(id, { enabled });
      if (skill) ctx.emit('skill/status', { name: skill.name, enabled, ts: now() });
      return skill;
    },

    /** Content preview (markdown). */
    preview(id: string): { name: string; content: string } | undefined {
      const skill = state.skills[id];
      if (!skill) return undefined;
      return { name: skill.name, content: skill.content };
    },

    /** Execute a runtime skill in a constrained VM. */
    async runRuntimeSkill(id: string, input: any, runtimeCtx: any = {}): Promise<any> {
      const skill = state.skills[id];
      if (!skill) throw new Error(`skill "${id}" not found`);
      if (!skill.enabled) throw new Error(`skill "${skill.name}" is disabled`);
      if (!skill.runtime) throw new Error(`skill "${skill.name}" is not a runtime skill`);
      const sandbox = {
        module: { exports: {} },
        exports: {},
        require: (name: string) => {
          const allowed = ['fs', 'path', 'crypto', 'os', 'util'];
          if (!allowed.includes(name)) throw new Error(`module "${name}" not allowed in runtime skills`);
          return require(name);
        },
        console,
        ctx: runtimeCtx,
        input,
        setTimeout,
        clearTimeout,
      };
      vm.createContext(sandbox);
      const script = new vm.Script(`(async () => { ${skill.runtime} \n return module.exports; })()`, { filename: `skill:${skill.name}` });
      const fn = await script.runInContext(sandbox);
      const executor = sandbox.module.exports || fn;
      if (typeof executor !== 'function') throw new Error(`runtime skill must export a function`);
      return executor(runtimeCtx, input);
    },

    /** Seed skills from config / templates. */
    seed(skills: Skill[]): void {
      for (const s of skills) {
        if (!state.skills[s.id]) {
          state.skills[s.id] = { ...s, ts: now() };
        }
      }
      persist();
    },
  };

  ctx.platform.provideService('skillManager', service);
  return service;
}

SkillManager.inject = ['platform'];
