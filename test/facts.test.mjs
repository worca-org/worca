import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { collectFacts, quickFingerprint } from '../src/core/repo-readiness/facts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

function gitDir() {
  const dir = tmpDir('readiness-');
  execSync('git init', { cwd: dir, stdio: 'ignore' });
  execSync('git config user.email "test@test"', { cwd: dir, stdio: 'ignore' });
  execSync('git config user.name "Test"', { cwd: dir, stdio: 'ignore' });
  execSync('git config commit.gpgsign false', { cwd: dir, stdio: 'ignore' });
  execSync('git commit --allow-empty -m "init"', { cwd: dir, stdio: 'ignore' });
  return dir;
}

function rmRf(dir) {
  rmSync(dir, { recursive: true, force: true });
}

const POSIX = { skip: process.platform === 'win32' ? 'the planted command is a POSIX shell script' : false };

test('collectFacts and quickFingerprint run no planted core.fsmonitor', POSIX, async () => {
    const dir = gitDir();
    const mark = join(dir, '..', `${dir.split('/').pop()}.fsmonitor-ran`);
    const script = join(dir, '..', `${dir.split('/').pop()}.fsmonitor.sh`);
    try {
      writeFileSync(script, `#!/bin/sh\necho ran >> '${mark}'\nexit 0\n`);
      chmodSync(script, 0o755);
      writeFileSync(join(dir, 'AGENTS.md'), '# a');
      execSync('git add AGENTS.md && git commit -q -m a', { cwd: dir, stdio: 'ignore' });
      execSync(`git config core.fsmonitor '${script}'`, { cwd: dir, stdio: 'ignore' });
      writeFileSync(join(dir, 'AGENTS.md'), '# changed');
      const f = await collectFacts(dir);
      assert.equal(f.isRepo, true);
      assert.equal(f.instructionStatus['AGENTS.md'], ' M', 'status still read');
      await quickFingerprint(dir);
      assert.equal(existsSync(mark), false, 'core.fsmonitor ran');
    } finally { rmRf(dir); rmSync(script, { force: true }); rmSync(mark, { force: true }); }
  });
