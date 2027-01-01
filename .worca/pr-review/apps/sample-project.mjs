import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const FILES = {
  'README.md': '# Sample shop\n\nA small shop to try things on.\n\n- `src/cart.mjs` adds up a cart.\n- `npm test` runs the tests.\n',
  'package.json': `${JSON.stringify({ name: 'sample-shop', version: '1.0.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'src/cart.mjs': 'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.count, 0);\n}\n',
  'src/prices.mjs': 'export const PRICES = { apple: 0.5, bread: 2.4, milk: 1.2 };\n',
  'test/cart.test.mjs': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { total } from '../src/cart.mjs';\n\ntest('adds up a cart', () => {\n  assert.equal(total([{ price: 2, count: 3 }]), 6);\n});\n",
};
const dir = join(homedir(), 'sample-shop');
const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Sample', '-c', 'user.email=sample@example.test', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });

for (const [path, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Sample');
git('config', 'user.email', 'sample@example.test');
git('add', '.');
git('commit', '-q', '-m', 'A small shop');
execFileSync(process.execPath, ['src/cli/worca-cc.mjs', 'add', '--path', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
