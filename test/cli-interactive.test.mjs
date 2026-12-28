import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, chmodSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');

const home = useTempHome(after, 'worca-cc-cliix-home-');

const scratch = [];
after(() => Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true }))));

function freshRepo() {
  const dir = templateRepo('cliix-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, prefix: 'worca-cc-cliix-repo-' });
  scratch.push(dir);
  return dir;
}

// Why: Only a hang detector: on a loaded Windows machine one good run takes far longer than 30 s.
const DRIVE_TIMEOUT_MS = process.platform === 'win32' ? 120000 : 30000;
function driveCli(args, env) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, WORCA_HOME: home, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: DRIVE_TIMEOUT_MS, killSignal: 'SIGKILL' });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    child.on('exit', (code) => res({ code, out }));
  });
}

const statuses = () => getDb().prepare('SELECT status FROM pipelines').all().map((r) => r.status);

const POSIX_STUB = { skip: process.platform === 'win32' ? 'the failing-claude stub is a POSIX shell script (no .exe stand-in on Windows)' : false };

function failingClaudeBin() {
  const dir = tmpDir('worca-cc-cliix-bin-');
  scratch.push(dir);
  const bin = join(dir, 'claude');
  writeFileSync(bin, '#!/bin/sh\necho "API Error: 401 Invalid authentication credentials" >&2\nexit 1\n');
  chmodSync(bin, 0o755);
  return bin;
}

test('a --yes run that pauses itself exits 3, so a wrapper never reads success', POSIX_STUB, async () => {
  const bin = failingClaudeBin();
  const r = await driveCli(['--project', freshRepo(), '--prompt', 'auto pause exit e2e', '--yes'],
    { WORCA_MOCK: undefined, WORCA_CLAUDE_BIN: bin, WORCA_RECOVERY_BACKOFF_MS: '0', PATH: `${dirname(bin)}:${process.env.PATH}` });
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(statuses(), ['paused']);
});
