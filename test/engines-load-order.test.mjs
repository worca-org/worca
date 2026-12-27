import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');

const modules = () => [
  ...readdirSync(join(root, 'src/core/engines')).filter((f) => f.endsWith('.mjs')).map((f) => `src/core/engines/${f}`),
  'src/core/cli-check.mjs',
  'src/core/cli-spawn-finding.mjs',
  'src/core/shell-file-check.mjs',
  'src/core/upstream-probe.mjs',
  'src/core/run-harness.mjs',
  'src/core/ask/reply-failure.mjs',
  'src/core/run-cli-findings.mjs',
  'src/core/run-step-failure.mjs',
];

const loadFirst = (file, home) => new Promise((done) => {
  if (!existsSync(join(root, file))) { done(`${file}: missing`); return; }
  const env = { ...process.env, HOME: home, WORCA_HOME: home };
  delete env.FORCE_COLOR;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(join(root, file)).href)})`], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  child.on('close', (code) => {
    clearTimeout(timer);
    if (code === 0) { done(null); return; }
    const line = err.split('\n').find((l) => /Error/.test(l)) || `exit ${code}`;
    done(`${file}: ${line.trim()}`);
  });
});

test('every engine module, the CLI check, the shell file check, the upstream probe and the run harness load when imported first, each in its own process', async () => {
  const home = mkdtempSync(join(tmpdir(), 'load-order-'));
  try {
    const queue = modules();
    const failures = [];
    const worker = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        const failure = await loadFirst(file, home);
        if (failure) failures.push(failure);
      }
    };
    await Promise.all(Array.from({ length: availableParallelism() }, worker));
    assert.deepEqual(failures.sort(), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
