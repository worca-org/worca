import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach } from 'node:test';
import { useTempHome } from './temp-home.mjs';
import { mcpDir } from '../../src/core/mcp/store.mjs';
import { fakeVault } from './vault-on.mjs';

let fake = null;
export function freshHomes(after) {
  const root = useTempHome(after);
  fake = fakeVault(root);
  beforeEach(() => { process.env.WORCA_HOME = mkdtempSync(join(root, 'h-')); });
}

export const vaultOn = (fn) => fake.vaultOn(fn);
export const vaultOf = () => fake.vaultOf();
export const plain = (v) => JSON.parse(JSON.stringify(v));
export const file = (n) => join(mcpDir(), `${n}.json`);
export const put = (n, obj) => { mkdirSync(mcpDir(), { recursive: true }); writeFileSync(file(n), JSON.stringify({ schema: 1, ...obj })); };
export const disk = (n) => JSON.parse(readFileSync(file(n), 'utf8'));
