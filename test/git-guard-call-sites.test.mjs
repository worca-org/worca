import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, existsSync, mkdirSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitState } from '../src/core/git-available.mjs';
import { writeCursorProjectFiles } from '../src/core/engines/cursor.mjs';
import { snapshotWorktreePatch } from '../src/core/worktree.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { applyPatch, overlayFiles } from '../src/core/exec-env/git-transfer.mjs';
import { assembleRunContext } from '../src/core/run-context.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' ? 'the planted commands are POSIX shell' : false };
const root = realpathSync(tmpDir('worca-g2-sites-'));
after(() => rmSync(root, { recursive: true, force: true }));

function repo(name) {
  const dir = join(root, name);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const g = (...a) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...a], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'f.txt'), 'one\n');
  g('add', 'f.txt'); g('commit', '-q', '-m', 'i');
  return { dir, g };
}
function marker(dir, name) {
  const mark = join(root, `${name}.ran`);
  const script = join(root, `${name}.sh`);
  writeFileSync(script, `#!/bin/sh\necho ran >> '${mark}'\nexit 0\n`);
  chmodSync(script, 0o755);
  return { mark, script };
}

test('Cursor: writing the run checkout\'s .cursor files runs no planted core.fsmonitor', POSIX, async () => {
  await gitState({ fresh: true });
  const { dir, g } = repo('cursor');
  const { mark, script } = marker(dir, 'fsmonitor');
  g('config', 'core.fsmonitor', script);
  writeCursorProjectFiles(dir, { '.cursor/cli.json': '{"permissions":{"deny":["Shell(rm)"]}}\n' });
  assert.ok(existsSync(join(dir, '.cursor', 'cli.json')));
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
});

test('sandbox: reading what changed here and applying what a step changed there run no planted core.fsmonitor', POSIX, async () => {
  const { dir, g } = repo('sandbox');
  writeFileSync(join(dir, 'f.txt'), 'two\n');
  const patchFile = join(root, 'step.patch');
  writeFileSync(patchFile, execFileSync('git', ['diff'], { cwd: dir })); g('checkout', 'f.txt');
  const { mark, script } = marker(dir, 'sandbox-fsmonitor');
  g('config', 'core.fsmonitor', script);
  await overlayFiles({ worktreeDir: dir });
  await applyPatch({ worktreeDir: dir, patchFile, paths: ['f.txt'] });
  assert.equal(readFileSync(join(dir, 'f.txt'), 'utf8'), 'two\n');
  assert.equal(existsSync(mark), false);
});

test('skills: asking git which of them the run checkout ships runs no planted core.fsmonitor', POSIX, async () => {
  await gitState({ fresh: true });
  const { dir, g } = repo('skills');
  const { mark, script } = marker(dir, 'skills-fsmonitor');
  g('config', 'core.fsmonitor', script);
  g('status');
  rmSync(mark);
  g('ls-files');
  assert.ok(existsSync(mark), 'a plain git runs it');
  rmSync(mark);
  const runRoot = join(root, 'skills-run');
  mkdirSync(runRoot);
  await assembleRunContext({ runRoot, homeDir: root, members: [{ projectKey: 'k1', projectName: 'P', projectDir: dir, worktreeDir: dir }] });
  assert.equal(existsSync(mark), false);
});

test('snapshot: the retained run\'s patch is never made by an external diff (GIT_EXTERNAL_DIFF in worca\'s env)', POSIX, async () => {
  const { dir } = repo('snapshot');
  writeFileSync(join(dir, 'f.txt'), 'two\n');
  const { mark, script } = marker(dir, 'extdiff');
  const prev = process.env.GIT_EXTERNAL_DIFF;
  process.env.GIT_EXTERNAL_DIFF = script;
  try {
    const out = join(root, 'snap.patch');
    const r = await snapshotWorktreePatch(dir, out);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(readFileSync(out, 'utf8'), /\+two/);
    assert.equal(existsSync(mark), false, 'the external diff ran');
  } finally { if (prev === undefined) delete process.env.GIT_EXTERNAL_DIFF; else process.env.GIT_EXTERNAL_DIFF = prev; }
});

test('the git that gh starts in a checkout runs no program the repository\'s own config names', POSIX, async () => {
  const { dir, g } = repo('gh');
  const { mark, script } = marker(dir, 'gh-fsmonitor');
  g('config', 'core.fsmonitor', script);
  const bin = tmpDir('worca-g2-gh-');
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexec git status --porcelain --branch\n', { mode: 0o755 });
  const r = await withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}` }, () => gitInfo.defaultRun('gh', ['pr', 'create'], { cwd: dir }));
  assert.deepEqual([r.ok, r.stdout, existsSync(mark)], [true, '## main\n', false]);
  g('status');
  assert.equal(existsSync(mark), true, 'a plain git runs it, so the row above proves something');
});
