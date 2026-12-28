import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { CLAUDE_AUTH_ENV_KEYS, CLAUDE_AUTH_ENV_FLAGS, clearClaudeAuthCache } from '../src/core/preflight.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'the fake claude is a shell script' : false;

useTempHome(after);

const saved = {};
const ENV_KEYS = ['WORCA_MOCK', 'ORCH_MOCK', 'WORCA_CLAUDE_BIN', 'ORCH_CLAUDE_BIN', 'WORCA_CODEX_BIN', ...CLAUDE_AUTH_ENV_KEYS, ...CLAUDE_AUTH_ENV_FLAGS];
let srv, base, runs, scratch, seedPipeline;
const JSONH = { 'Content-Type': 'application/json' };
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });

async function repo(name) {
  const dir = join(scratch, name);
  const g = (a) => spawnSync('git', a, { cwd: dir });
  spawnSync('mkdir', ['-p', dir]);
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  await writeFile(join(dir, 'README.md'), '# hi\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
  return dir;
}

before(async () => {
  if (skip) return;
  scratch = tmpDir('worca-cc-scanauth-');
  const bin = join(scratch, 'claude');
  await writeFile(bin, [
    '#!/bin/sh',
    'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo \'{"loggedIn": false}\'; exit 1; fi',
    'echo \'[claude-code:unrecognized_model] {"model":"claude-opus-5-5","query_source":"sdk"}\' >&2',
    'exit 1',
  ].join('\n') + '\n');
  await chmod(bin, 0o755);
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.WORCA_CLAUDE_BIN = bin;
  process.env.WORCA_CODEX_BIN = fakeCodex(scratch, null, { fail: '401 Unauthorized' }).bin;
  clearClaudeAuthCache();
  const { DEFAULT_BIN } = await import('../src/core/engines/claude.mjs');
  assert.equal(DEFAULT_BIN, bin, 'the claude engine was imported before the fake one was named, and would start the real claude');
  ({ seedPipeline } = await import('./helpers/db-seed.mjs'));
  const mod = await import('../ui/server.mjs');
  runs = mod._testing.ctx.runs;
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (skip) return;
  if (srv) await new Promise((r) => srv.close(r));
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  clearClaudeAuthCache();
  await rm(scratch, { recursive: true, force: true });
});

const entries = () => runs.size;

test('POST /api/run: signed out with no routed model → 409 claude-signed-out, nothing starts; a mock run still starts', { skip }, async () => {
  const dir = await repo('run-gate');
  const before = entries();
  const r = await post('/api/run', { projectDir: dir, prompt: 'do a thing', workflowId: 'wf_auto' });
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.equal(body.code, 'claude-signed-out');
  assert.equal(body.runId, undefined);
  assert.equal(entries(), before, 'no run registered');
  const mock = await post('/api/run', { projectDir: dir, prompt: 'do a thing', workflowId: 'wf_auto', mock: true });
  assert.notEqual((await mock.json()).code, 'claude-signed-out');
});
