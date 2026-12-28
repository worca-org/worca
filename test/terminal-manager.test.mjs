import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { TerminalManager } from '../src/core/terminal/manager.mjs';
import { listAudit, getBlock, getSession } from '../src/core/terminal/store.mjs';
import { pidAlive } from '../src/core/terminal/pty.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const work = tmpDir('term-mgr-');
after(() => rmSync(work, { recursive: true, force: true }));
const BASH = (() => { const r = spawnSync('/bin/sh', ['-c', 'command -v bash'], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; })();
const psRuns = process.platform !== 'win32' && spawnSync('ps', ['-A', '-o', 'pid=,ppid=']).status === 0;
const pidFile = join(work, 'live.json');
const mgr = new TerminalManager({ pidFile, ptyInfo: () => ({ pty: null, reason: 'test' }), shell: () => ({ file: BASH, kind: 'bash', platform: process.platform }) });
after(() => mgr.closeAll());
const baseEnv = { PATH: process.env.PATH, HOME: work };

function waitFor(pred, ms = 60_000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => { const v = await pred(); if (v) return resolve(v); if (Date.now() - t0 > ms) return reject(new Error('timed out')); setTimeout(tick, 25); };
    tick();
  });
}
const blocks = [];
mgr.on('block', (b) => blocks.push(b));

test('a command becomes a block attributed to whoever pressed Enter', { skip: !BASH }, async () => {
  const s = await mgr.open({ cwd: work, scope: 'run', label: 'r1 · app', runId: 'r1', member: 'app', projectKey: 'app', by: 'ada', baseEnv });
  assert.equal(s.mode, 'pipes');
  mgr.write(s.id, 'echo hi\n', 'bob');
  const done = await waitFor(() => blocks.find((b) => b.sessionId === s.id && b.status === 'done'));
  assert.equal(done.command, 'echo hi');
  assert.equal(done.exitCode, 0);
  assert.equal(done.runBy, 'bob');
  assert.match(getBlock(s.id, done.seq).output, /hi/);
  assert.equal(mgr.get(s.id).integration, true);
  assert.equal(mgr.get(s.id).commands, 1, 'the pane asks before closing a terminal that ran a command');
  assert.deepEqual(listAudit({ sessionId: s.id }).map((a) => [a.action, a.actor]), [['open', 'ada'], ['command', 'bob']]);
  assert.match(mgr.replay(s.id).data, /hi/);
  const live = JSON.parse(readFileSync(pidFile, 'utf8'));
  assert.deepEqual(live.map((r) => [r.sessionId, r.instanceId]), [[s.id, `term:r1:${s.id}`]]);
});

test('close ends the shell and a backgrounded job too; the pid file empties', { skip: !BASH || process.platform === 'win32' }, async (t) => {
  const s = mgr.list().find((x) => x.status === 'running');
  mgr.write(s.id, 'sleep 300 & echo bg=$!\n', 'ada');
  const bg = await waitFor(() => { const m = /bg=(\d+)/.exec(mgr.replay(s.id).data); return m && Number(m[1]); });
  await mgr.close(s.id, 'ada');
  assert.equal(mgr.get(s.id).status, 'closed');
  assert.equal(getSession(s.id).closedBy, 'ada');
  if (psRuns) await waitFor(() => !pidAlive(bg));
  else { t.diagnostic('ps cannot run here: the job was not checked'); try { process.kill(bg, 'SIGKILL'); } catch {} }
  assert.deepEqual(JSON.parse(readFileSync(pidFile, 'utf8')), []);
});

// Why: Without this, Node 22 ends the file while a wait is pending: the manager's timers are unref'd.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
