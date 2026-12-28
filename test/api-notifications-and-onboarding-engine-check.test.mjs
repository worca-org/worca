import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' || !existsSync('/bin/bash');
let home, srv, base, log;
const prev = {};
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK', 'ORCH_MOCK', 'SHELL', 'PATH', 'WORCA_CLAUDE_BIN', 'ORCH_CLAUDE_BIN', 'WORCA_IDENTITY_HEADER'];

before(async () => {
  if (skip) return;
  home = tmpDir('worca-cc-engcheck-');
  for (const k of KEYS) prev[k] = process.env[k];
  const bin = join(home, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'git'), '#!/bin/sh\nexit 0\n');
  await writeFile(join(bin, 'claude'), '#!/bin/sh\necho "Claude Code 9.9"\nexit 0\n');
  await chmod(join(bin, 'git'), 0o755);
  await chmod(join(bin, 'claude'), 0o755);
  log = join(home, 'loaded.log');
  await writeFile(join(home, '.bashrc'), `echo loaded >> "${log}"\ngit() { no_such_command_xyz "$@"; }\n`);
  Object.assign(process.env, { HOME: home, USERPROFILE: home, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', SHELL: '/bin/bash', PATH: `${bin}:${process.env.PATH}` });
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; delete process.env.WORCA_CLAUDE_BIN; delete process.env.ORCH_CLAUDE_BIN; delete process.env.WORCA_IDENTITY_HEADER;
  const mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await Promise.race([new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  if (home) await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('opening pages and the GET with recheck=1 never run the shell file; shell is named by file only', { skip }, async () => {
  for (const p of ['/api/engines', '/api/engines/claude/setup?recheck=1', '/api/setup/detect?recheck=1', '/api/onboarding?recheck=1']) await fetch(`${base}${p}`);
  const body = await (await fetch(`${base}/api/engines/claude/setup`)).json();
  assert.equal(existsSync(log), false);
  assert.deepEqual(body.shell, { file: '~/.bashrc', replaces: ['git'], tested: false, fails: [] });
  assert.equal(body.bin, 'claude');
  assert.ok(!JSON.stringify(body).includes(home));
});

test('POST Check again runs the test and names the file', { skip }, async () => {
  const r = await fetch(`${base}/api/engines/claude/setup`, { method: 'POST' });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.shell.fails, ['git']);
  assert.equal(body.shell.tested, true);
  assert.equal(body.finding.reason, 'shell-file');
  assert.equal(body.finding.file, '~/.bashrc');
  assert.ok(!JSON.stringify(body).includes(home));
  assert.equal((await fetch(`${base}/api/engines/nope/setup`, { method: 'POST' })).status, 404);
});

test('POST from another origin is refused; the shell file never ran', { skip }, async () => {
  await rm(log, { force: true });
  const r = await fetch(`${base}/api/engines/claude/setup`, { method: 'POST', headers: { Origin: 'http://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(existsSync(log), false);
});

test('POST from a possible agent under isolation is refused; the shell file never ran', { skip }, async () => {
  await rm(log, { force: true });
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(home, 'agent');
  try {
    const r = await fetch(`${base}/api/engines/claude/setup`, { method: 'POST' });
    assert.equal(r.status, 403);
    assert.ok(['AGENT_CALLER_BLOCKED', 'ENGINE_CHECK_AGENT_BLOCKED'].includes((await r.json()).code));
    assert.equal(existsSync(log), false);
  } finally { delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME; }
});

test('GET /api/engines names the run and chat engines', { skip }, async () => {
  const body = await (await fetch(`${base}/api/engines`)).json();
  assert.equal(body.runEngine, 'claude');
  assert.equal(body.chatEngine, 'claude');
});

test('a failing CLI at a configured path with a space is named by neither GET', { skip }, async () => {
  const folder = join(home, 'My Tools');
  await mkdir(folder);
  const bin = join(folder, 'claude-fails');
  await writeFile(bin, `#!/bin/sh\necho "failed at ${bin}" >&2\nexit 3\n`);
  await chmod(bin, 0o755);
  process.env.WORCA_CLAUDE_BIN = bin;
  try {
    for (const p of ['/api/engines?recheck=1', '/api/engines/claude/setup?recheck=1', '/api/setup/detect?recheck=1']) {
      const text = await (await fetch(`${base}${p}`)).text();
      assert.ok(!text.includes(home), p);
      assert.ok(!text.includes('My Tools'), p);
    }
  } finally { delete process.env.WORCA_CLAUDE_BIN; await fetch(`${base}/api/engines?recheck=1`); }
});
