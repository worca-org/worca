// Puts each saved bug back into two temporary copies and sees which suite goes red.
// Never touches your checkout, your settings, a branch or GitHub. The copies are removed at the end.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const windows = process.platform === 'win32';

function must(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', shell: windows && command === 'npm', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}\n${(r.stderr || r.stdout || String(r.error)).slice(-800)}`);
  return r.stdout.trim();
}

function copy(repo, sha, dir) {
  must('git', ['clone', '-q', '--shared', '--no-checkout', repo, dir]);
  must('git', ['remote', 'remove', 'origin'], dir);
  must('git', ['checkout', '-q', '--detach', sha], dir);
  must('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], dir);
}

// The names of the tests that went red. No files means the whole suite.
function red(dir, home, files) {
  mkdirSync(home, { recursive: true });
  const r = spawnSync(process.execPath, ['tools/test.mjs', ...files], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home } });
  const out = `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
  const names = [...new Set([...out.matchAll(/✖ (.*)/g)].map((m) => m[1].replace(/\s*\([\d.]+ms\).*/, '').trim()).filter((n) => n && n !== 'failing tests:'))];
  if (!/ℹ tests [1-9]/.test(out) || (r.status !== 0 && !names.length)) throw new Error(`the tests did not run:\n${out.slice(-600)}`);
  return names;
}

export function replayAll({ replay, repo, oldSha, smallSha, patches }) {
  const patchOf = (b) => join(patches, `${b.issue ?? b.pr}.patch`);
  const todo = replay.filter((b) => existsSync(patchOf(b)));
  if (!todo.length) return;
  const root = mkdtempSync(join(tmpdir(), 'worca-measure-'));
  try {
    const [old, small, home] = ['old', 'small', 'home'].map((n) => join(root, n));
    console.log('Making two temporary copies…');
    copy(repo, oldSha, old); copy(repo, smallSha, small);
    let wholeSuite = null;
    for (const b of todo) {
      const id = `#${b.issue ?? b.pr}`; const patch = patchOf(b);
      try {
        if (red(old, home, b.proofTests).length || red(small, home, b.smallTests).length) throw new Error('red before the bug is put back');
        for (const dir of [old, small]) must('git', ['apply', patch], dir);
        const proof = red(old, home, b.proofTests);
        if (!proof.length) throw new Error('the old test stays green, so the bug is not really back');
        let caught = red(small, home, b.smallTests);
        if (!caught.length) {
          // A miss counts only against the whole small suite, without the tests that are red anyway.
          caught = red(small, home, []);
          if (caught.length && !wholeSuite) { must('git', ['checkout', '-q', '.'], small); wholeSuite = red(small, home, []); }
          caught = caught.filter((n) => !wholeSuite.includes(n));
        }
        const state = caught.length ? 'caught' : 'missed';
        b.first ??= state;
        if (!(state === 'missed' && b.now === 'accepted')) b.now = state;
        b.proof = `Old suite, red with the bug: ${proof[0]}`;
        b.caughtBy = caught[0] ?? '';
        console.log(`${id}: ${state}`);
      } catch (e) { console.log(`${id}: no result, ${e.message}`); }
      for (const dir of [old, small]) must('git', ['checkout', '-q', '.'], dir);
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
}
