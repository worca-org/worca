import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitDir } from './helpers/git-dir.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);
const CLI = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));

test('worca readiness: 0 for ready or only warnings, 2 for not ready, 1 for a wrong call; --json keeps the same code', () => {
  const repo = (files) => {
    const dir = gitDir('readiness-codes');
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    execFileSync('git', ['add', '-A'], { cwd: dir });
    return dir;
  };
  const ready = repo({ 'CLAUDE.md': '# Project\n' });
  const warnings = repo({ 'CLAUDE.md': '# Project\n', 'package.json': '{"scripts":{"test":"jest"}}' });
  const notReady = repo({});
  const start = (dir, ...args) => {
    const r = spawnSync(process.execPath, [CLI, 'readiness', '--project', dir, ...args], { env: { ...process.env, WORCA_READINESS: '1' }, encoding: 'utf8' });
    return args.includes('--json') ? [r.status, JSON.parse(r.stdout).level] : r.status;
  };
  assert.deepEqual({ ready: start(ready, '--json'), warnings: start(warnings, '--json'), notReady: start(notReady, '--json'), notReadyText: start(notReady), unknownEngine: start(ready, '--engine', 'nope') },
    { ready: [0, 'ready'], warnings: [0, 'partial'], notReady: [2, 'not-ready'], notReadyText: 2, unknownEngine: 1 });
});
