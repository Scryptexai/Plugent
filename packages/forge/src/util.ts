import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

/** Atomic persistent JSON store. */
export class JsonStore<T = any> {
  constructor(private readonly file: string) {}

  load(defaults: T): T {
    try {
      if (fs.existsSync(this.file)) {
        return { ...defaults, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      }
    } catch (err) {
      console.warn(`[store] corrupt state file ${this.file}, using defaults:`, err);
    }
    return defaults;
  }

  save(data: T): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  update(mutator: (data: T) => void, defaults: T): T {
    const data = this.load(defaults);
    mutator(data);
    this.save(data);
    return data;
  }
}

/** Append-only JSONL store (audit log). */
export class JsonlStore {
  constructor(private readonly file: string) {}

  append(entry: any): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify(entry) + '\n', 'utf8');
  }

  readAll(): any[] {
    try {
      if (!fs.existsSync(this.file)) return [];
      return fs
        .readFileSync(this.file, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }
}

export function uid(prefix = ''): string {
  return prefix + randomUUID().slice(0, 8);
}

export function now(): number {
  return Date.now();
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function maskKey(key?: string): string {
  if (!key) return '(not set)';
  if (key.length <= 8) return '••••';
  return key.slice(0, 4) + '••••••••' + key.slice(-4);
}

export function safeJson(value: any): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
