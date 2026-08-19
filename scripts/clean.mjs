import { execSync } from 'child_process';
import path from 'path';
import fs from 'fs';

const root = path.resolve(import.meta.dirname, '..');
for (const dir of ['packages/kernel', 'packages/forge', 'packages/runtime', 'packages/telegram', 'packages/server']) {
  fs.rmSync(path.join(root, dir, 'dist'), { recursive: true, force: true });
}
fs.rmSync(path.join(root, 'apps/dashboard/dist'), { recursive: true, force: true });
console.log('cleaned.');
