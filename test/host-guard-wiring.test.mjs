import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, readFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { runClaude } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script' : false };

const dirs = [];
const tmp = async () => { const d = tmpDir('worca-cc-hostguard-'); dirs.push(d); return d; };
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

async function fakeBin(dir, argvFile, envFile) {
  const bin = join(dir, 'fake-claude.sh');
  await writeFile(
    bin,
    '#!/bin/sh\n' +
    `for a in "$@"; do printf '%s\\0' "$a" >> ${JSON.stringify(argvFile)}; done\n` +
    `printf '%s' "\${WORCA_HOST_PID-unset}" > ${JSON.stringify(envFile)}\n` +
    'exit 0\n',
    'utf8',
  );
  await chmod(bin, 0o755);
  return bin;
}

test('runClaude spawns with the guard settings, the preamble, and WORCA_HOST_PID', POSIX_SHIM, async () => {
  const dir = await tmp();
  const argvFile = join(dir, 'argv.txt');
  const envFile = join(dir, 'env.txt');
  const bin = await fakeBin(dir, argvFile, envFile);
  await runClaude({ cwd: dir, prompt: 'hi', systemPrompt: 'ROLE PROMPT', bin });
  const argv = (await readFile(argvFile, 'utf8')).split('\0');
  const settings = argv[argv.indexOf('--settings') + 1];
  assert.match(settings, /host-guard\.mjs/, 'guard hook in --settings');
  const sys = argv[argv.indexOf('--append-system-prompt') + 1];
  assert.match(sys, new RegExp(String(process.pid)), 'preamble names the host PID');
  assert.ok(sys.endsWith('ROLE PROMPT'), 'role prompt survives after the preamble');
  assert.equal(await readFile(envFile, 'utf8'), String(process.pid), 'child sees WORCA_HOST_PID');
});

