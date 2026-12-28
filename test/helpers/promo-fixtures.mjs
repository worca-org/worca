import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const KEY = 'sk_test_0123456789abcdef0123456789abcdef01234567';

export function allFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...allFiles(p)); else out.push(p);
  }
  return out;
}

export function assertNoKey(dir, ...texts) {
  for (const f of allFiles(dir)) assert.ok(!readFileSync(f, 'latin1').includes(KEY), `the key leaked into ${f}`);
  for (const t of texts) assert.ok(!String(t).includes(KEY), `the key leaked into ${String(t).slice(0, 120)}`);
}

export function writeSetup(pipelineDir, values) {
  const p = join(pipelineDir, 'promo-setup.json');
  writeFileSync(p, JSON.stringify({ form: 'promo-setup', version: 1, values }, null, 2));
  return p;
}
