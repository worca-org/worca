import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { ASK_PERMISSION_MODE } from '../src/core/ask/spawn.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');

useTempHome(after);

test('the real permission modes (incl. dontAsk, both flag spellings) still parse', async () => {
  await checkRows([
    { name: '--permission-mode dontAsk is accepted for a real run, in both flag spellings', run: async () => {
      for (const argv of [
        ['--permission-mode', ASK_PERMISSION_MODE],
        [`--permission-mode=${ASK_PERMISSION_MODE}`],
      ]) {
        const r = spawnSync(process.execPath, [CLI, ...argv, '--help'], { encoding: 'utf8' });
        assert.equal(r.status, 0, `${argv.join(' ')}: accepted (${r.stderr})`);
      }
    } },
    { name: 'the real permission modes still parse', run: async () => {
      for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk']) {
        const r = spawnSync(process.execPath, [CLI, '--permission-mode', mode, '--help'], { encoding: 'utf8' });
        assert.equal(r.status, 0, `${mode}: accepted (${r.stderr})`);
        assert.match(r.stdout, /--permission-mode/);
      }
    } },
  ]);
});

test('--permission-mode dontAsk with --mock is rejected (exit 2) before a run starts', async () => {
  const proj = tmpDir('worca-cc-cli-pm-');
  try {
    const r = spawnSync(process.execPath, [CLI, '--project', proj, '--prompt', 'x', '--mock', '--yes', '--permission-mode', ASK_PERMISSION_MODE],
      { encoding: 'utf8', env: { ...process.env } });
    assert.equal(r.status, 2, `exits with the usage code (${r.stderr})`);
    assert.match(r.stderr, /dontAsk cannot be combined with --mock/);
    assert.ok(!existsSync(join(proj, '.git')), 'no run was started (no repo/worktree bootstrapped)');
  } finally {
    await rm(proj, { recursive: true, force: true });
  }
});

test('dontAsk with mock mode from the env: on for any value but an off word', async () => {
  const proj = tmpDir('worca-cc-cli-pm-env-');
  const cli = (mock) => {
    const env = { ...process.env, WORCA_MOCK: mock };
    delete env.ORCH_MOCK;
    return spawnSync(process.execPath, [CLI, '--project', proj, '--permission-mode', ASK_PERMISSION_MODE],
      { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  };
  try {
    await checkRows([
      { name: 'WORCA_MOCK=2 counts as mock mode, so the pair is refused', run: async () => {
        const r = cli('2');
        assert.equal(r.status, 2, r.stderr);
        assert.match(r.stderr, /dontAsk cannot be combined with --mock/);
      } },
      ...['off', '0', 'no', 'FALSE'].map((v) => ({ name: `WORCA_MOCK=${v} is no mock mode, so dontAsk passes the check`, run: async () => {
        const r = cli(v);
        assert.equal(r.status, 2, r.stderr);
        assert.doesNotMatch(r.stderr, /dontAsk cannot be combined/);
        assert.match(r.stderr, /Provide a task/);
      } })),
    ]);
  } finally {
    await rm(proj, { recursive: true, force: true });
  }
});

test('createOrchestrator refuses mock + dontAsk at construction (the programmatic hazard)', async () => {
  const { createOrchestrator } = await import('../src/core/orchestrator.mjs');
  const proj = tmpDir('worca-cc-orch-pm-');
  try {
    assert.throws(() => createOrchestrator({ projectDir: proj, prompt: 'x', claude: { mock: true, permissionMode: ASK_PERMISSION_MODE } }), /dontAsk/);
    const prev = process.env.WORCA_MOCK; delete process.env.WORCA_MOCK;
    try { assert.ok(createOrchestrator({ projectDir: proj, prompt: 'x', claude: { mock: false, permissionMode: ASK_PERMISSION_MODE } })); }
    finally { if (prev !== undefined) process.env.WORCA_MOCK = prev; }
  } finally {
    await rm(proj, { recursive: true, force: true });
  }
});

test('an unknown --permission-mode value is rejected too', () => {
  const r = spawnSync(process.execPath, [CLI, '--permission-mode', 'acceptedits', '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /acceptedits/, 'the rejected value is echoed back');
});
