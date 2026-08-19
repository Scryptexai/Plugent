/**
 * Build all workspace packages in dependency order, then the dashboard.
 */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const root = path.resolve(import.meta.dirname, '..');
const tsc = path.join(root, 'node_modules/.bin/tsc');

const order = ['kernel', 'forge', 'runtime', 'telegram', 'server'];
for (const pkg of order) {
  const dir = path.join(root, 'packages', pkg);
  process.stdout.write(`▸ build packages/${pkg} … `);
  execSync(`"${tsc}" -p tsconfig.json`, { cwd: dir, stdio: 'inherit' });
  process.stdout.write('ok\n');
}

process.stdout.write('▸ build apps/dashboard (vite) …\n');
execSync('npx vite build', { cwd: path.join(root, 'apps/dashboard'), stdio: 'inherit' });
process.stdout.write('ok\n');

console.log('\n✅ Build selesai.');
