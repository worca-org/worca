import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { warnCliProblems, attachAndDrive, awaitBackgroundChecks, signalExitCode } from '../src/cli/shared.mjs';

const missing = [{ engine: 'claude', finding: { engine: 'claude', state: 'missing', reason: 'not-found' } }];

test('an outside WORCA_ALLOWED_HOSTS prints no terminal warning, with the default apply', async () => {
  const saved = process.env.WORCA_ALLOWED_HOSTS;
  process.env.WORCA_ALLOWED_HOSTS = 'worca.example.com';
  const lines = [];
  let checked = 0;
  try { await warnCliProblems({ write: (s) => lines.push(s), check: async () => { checked++; return missing; } }); } finally {
    if (saved === undefined) delete process.env.WORCA_ALLOWED_HOSTS; else process.env.WORCA_ALLOWED_HOSTS = saved;
  }
  assert.equal(checked, 0);
  assert.deepEqual(lines, []);
});

test('warnCliProblems writes worca: warning: lines, mock or apply false write nothing, and one set per process', async () => {
  const lines = [];
  const opts = { write: (s) => lines.push(s), apply: () => true, check: async () => missing, side: async () => ({ worcaIn: 'wsl', projects: ['shop-api'] }) };
  await warnCliProblems({ ...opts, mock: true });
  await warnCliProblems({ ...opts, apply: () => false });
  assert.deepEqual(lines, []);
  await warnCliProblems(opts);
  await warnCliProblems(opts);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^worca: warning: Claude Code wasn't found: /);
  assert.ok(lines[0].endsWith('\n'));
  assert.match(lines[1], /^worca: warning: Projects are on the Windows drive: Worca runs in WSL, where shop-api opens slower\. /);
});

test('worca list prints no warning', () => {
  const home = mkdtempSync(join(tmpdir(), 'wcw-'));
  const r = spawnSync(process.execPath, ['src/cli/worca-cc.mjs', 'list'], { env: { ...process.env, HOME: home, WORCA_HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 30000 });
  assert.ok(!/worca: warning/.test(r.stderr));
});

test('attachAndDrive starts the CLI warning once without waiting for it', async () => {
  let calls = 0;
  const orch = Object.assign(new EventEmitter(), { claude: { mock: false }, state: { status: 'running' }, pause: () => true, pauseForSignal: () => true, stop() {}, answer() {} });
  const warnCli = (o) => { calls++; assert.equal(o.mock, false); return new Promise(() => {}); };
  const code = attachAndDrive(orch, { auto: true }, async () => ({ status: 'done' }), { out() {}, c: (_k, s) => s, fail: (m) => { throw new Error(m); }, warnCli });
  assert.equal(calls, 1);
  await code;
});

const fakeChecks = () => {
  let release;
  const orch = { stopped: 0, stopBackgroundChecks() { this.stopped += 1; release(); }, backgroundChecks: () => new Promise((res) => { release = res; }) };
  return orch;
};

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`awaitBackgroundChecks: ${signal} during the checks stops them, removes its listeners and returns ${signal}`, async () => {
    const proc = new EventEmitter();
    const orch = fakeChecks();
    const pending = awaitBackgroundChecks(orch, { proc });
    assert.equal(proc.listenerCount('SIGINT') + proc.listenerCount('SIGTERM'), 2);
    proc.emit(signal);
    assert.equal(await pending, signal);
    assert.equal(orch.stopped, 1);
    assert.equal(proc.listenerCount('SIGINT') + proc.listenerCount('SIGTERM'), 0);
    assert.equal(signalExitCode(signal, 0), signal === 'SIGINT' ? 130 : 143);
  });
}

test('awaitBackgroundChecks: no signal returns null and keeps the exit code', async () => {
  const proc = new EventEmitter();
  assert.equal(await awaitBackgroundChecks({ backgroundChecks: async () => [] }, { proc }), null);
  assert.equal(await awaitBackgroundChecks({}, { proc }), null);
  assert.equal(signalExitCode(null, 3), 3);
});
