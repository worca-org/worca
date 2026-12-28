import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, chmodSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');
const home = useTempHome(after, 'worca-cc-clisig-home-');
const scratch = [];
after(() => Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))));

const POSIX = { skip: process.platform === 'win32' ? 'a POSIX stub and a deliverable SIGTERM' : false, timeout: 60000 };

function sleepyClaude() {
  const dir = tmpDir('worca-cc-clisig-bin-');
  scratch.push(dir);
  const started = join(dir, 'started');
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/bin/sh
p="$*"; { [ -p /dev/stdin ] || [ -S /dev/stdin ]; } && p="$p $(cat)"
case "$p" in
  *"# Task: Clarify"*) : > "${started}"; exec sleep 15 ;;
esac
exit 1
`);
  chmodSync(bin, 0o755);
  return { bin, started };
}

function driveSigtermTwice(args, stub) {
  return new Promise((res) => {
    const childEnv = { ...process.env, WORCA_HOME: home, WORCA_CLAUDE_BIN: stub.bin,
      PATH: `${dirname(stub.bin)}:${process.env.PATH}` };
    delete childEnv.WORCA_MOCK;
    const child = spawn(process.execPath, [CLI, ...args], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let sent = false;
    child.stdout.on('data', (b) => { stdout += b; });
    child.stderr.on('data', (b) => { stderr += b; });
    const poll = setInterval(() => {
      if (!existsSync(stub.started)) return;
      clearInterval(poll);
      sent = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGTERM'), 100);
    }, 50);
    const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
    child.on('exit', (code, signal) => {
      clearInterval(poll);
      clearTimeout(timer);
      res({ code, signal, stdout, stderr, sent });
    });
  });
}

function freshRepo() {
  const dir = templateRepo('clisig-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, prefix: 'worca-cc-clisig-repo-' });
  scratch.push(dir);
  return dir;
}

const row = (id) => getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id);

test('SIGTERM pauses a --yes run mid-step: exit 143, a v2 resume point, and `worca resume` finishes it', POSIX, async () => {
  const repo = freshRepo();
  const stub = sleepyClaude();
  const r = await driveSigtermTwice(['--project', repo, '--prompt', 'sigterm pause e2e', '--yes'], stub);
  assert.ok(r.sent, `the Clarify step never started:\n${r.stdout}\n${r.stderr}`);
  assert.equal(r.signal, null, 'the CLI handled SIGTERM instead of dying of it');
  assert.equal(r.code, 143, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const [{ id }] = getDb().prepare('SELECT id FROM pipelines').all();
  const saved = row(id);
  assert.equal(saved.status, 'paused', 'the second SIGTERM did not turn the pause into a stop');
  const rp = JSON.parse(saved.resume_point);
  assert.equal(rp.version, 2);
  assert.equal(rp.pauseReason, 'terminated');

  const resumed = await new Promise((res) => {
    const child = spawn(process.execPath, [CLI, 'resume', id, '--mock', '--yes'], {
      cwd: repo, env: { ...process.env, WORCA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    child.on('exit', (code) => res({ code, out }));
  });
  assert.equal(resumed.code, 0, resumed.out);
  assert.equal(row(id).status, 'done');
});

