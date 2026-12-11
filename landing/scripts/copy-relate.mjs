// Copies the Relate WASM runtime into public/relate so it is served as static files.
// Vite must not bundle it: relate.js resolves relate_bg.wasm and snippets/ relative to itself.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', '@relate', 'relate-wasm');
const dest = join(root, 'public', 'relate');

if (!existsSync(join(src, 'relate_bg.wasm'))) {
  console.error('copy-relate: @relate/relate-wasm is not installed. Run npm install first.');
  process.exit(1);
}

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const f of ['relate.js', 'relate_bg.wasm', 'trap.js', 'envelope.js', 'opfs.js', 'snippets', 'package.json']) {
  cpSync(join(src, f), join(dest, f), { recursive: true });
}
console.log(`copy-relate: ${src} -> ${dest}`);
