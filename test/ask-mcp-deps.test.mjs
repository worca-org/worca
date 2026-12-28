import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after, 'worca-ask-mcp-deps-');
const { listMcpServers, applyMcpChange, validateMcpChange } = await import('../src/core/ask/mcp-deps.mjs');
const { addManualServer, removeServerEverywhere, mcpDir } = await import('../src/core/mcp/store.mjs');

const disk = (n) => JSON.parse(readFileSync(join(mcpDir(), `${n}.json`), 'utf8'));

test('a chat that edits a server keeps the stored secret it only saw masked', async () => {
  const V = 'Kq7Zr2Lm9Xw4Tb8Nc3Vd=Hs6Jp1Gf5Ry0Ue2Wa7Mo';
  await addManualServer('hid', { type: 'stdio', command: 'srv', args: ['--seed', V], env: { CFG: V, MODE: 'a' }, fields: [], description: '' });
  const listed = (await listMcpServers()).servers.find((s) => s.id === 'manual:hid');
  assert.equal(listed.args[0], '--seed');
  assert.match(listed.args[1], /^••••#[0-9a-f]{8}$/, 'hidden whole, with the tag that finds it again');
  const r = await validateMcpChange({ kind: 'edit', name: 'hid', type: listed.type, command: listed.command, args: listed.args, env: { ...listed.env, MODE: 'b' } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.stringify(r.card).includes(V), false);
  await applyMcpChange(r.card, { retest: () => {} });
  assert.deepEqual(disk('servers').manual.hid.args, ['--seed', V]);
  assert.deepEqual(disk('servers').manual.hid.env, { CFG: V, MODE: 'b' });
  await removeServerEverywhere('manual:hid');
});
