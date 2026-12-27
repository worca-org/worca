import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { warnCliProblems, attachAndDrive } from '../src/cli/shared.mjs';

const missing = [{ engine: 'claude', finding: { engine: 'claude', state: 'missing', reason: 'not-found' } }];

test('warnCliProblems writes worca: warning: lines, mock or apply false write nothing, and one set per process', async () => {
  const lines = [];
  const opts = { write: (s) => lines.push(s), apply: () => true, check: async () => missing };
  await warnCliProblems({ ...opts, mock: true });
  await warnCliProblems({ ...opts, apply: () => false });
  assert.deepEqual(lines, []);
  await warnCliProblems(opts);
  await warnCliProblems(opts);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^worca: warning: Claude Code wasn't found: /);
  assert.ok(lines[0].endsWith('\n'));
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
