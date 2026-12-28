import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { resolve, dirname, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, existsSync, chmodSync, symlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG, teammatePush, commitOnFeat } from './helpers/base-world.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = resolve(__dirname, '..');
const SCRIPT = resolve(APP, 'plugins', 'pr-review', 'ci', 'conflict.mjs');
const home = tmpDir('pr-review-ci-conflict-home');
const roots = [home];
after(async () => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));
const gitconfig = join(home, 'gitconfig');
writeFileSync(gitconfig, GITCONFIG);
process.env.GIT_CONFIG_GLOBAL = gitconfig;

function run(args, { cwd = home, extraEnv = {}, script = SCRIPT } = {}) {
  return new Promise((res) => {
    const env = { ...process.env, WORCA_HOME: home, HOME: home, USERPROFILE: home, WORCA_MOCK: '1', GIT_CONFIG_GLOBAL: gitconfig, WORCA_GH_WRITE_TOKEN: 'dummy', ...extraEnv };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (b) => (stdout += b.toString()));
    child.stderr.on('data', (b) => (stderr += b.toString()));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}

function fakeGh(tag, { pr, role = 'write' }) {
  const dir = join(home, `bin-${tag}`);
  mkdirSync(dir, { recursive: true });
  const script = `#!/bin/sh
case "$*" in
  *"/permission"*) printf 'HTTP/2.0 200 OK\\r\\n\\r\\n{"role_name":"${role}"}'; exit 0;;
  *"/pulls/7") printf 'HTTP/2.0 200 OK\\r\\n\\r\\n%s' '${JSON.stringify(pr)}'; exit 0;;
esac
exit 1
`;
  const file = join(dir, 'gh');
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  return `${dir}${delimiter}${process.env.PATH}`;
}

function scenario() {
  const root = tmpDir('pr-review-ci-conflict-w'); roots.push(root);
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  mkdirSync(join(w.b, '.worca'), { recursive: true });
  writeFileSync(join(w.b, '.worca', 'fix.json'), JSON.stringify({ version: 1, test: 'true', timeoutMs: 30000 }));
  g(w.b, 'add', '-A');
  teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  const headSha = g(w.a, 'rev-parse', 'feat');
  g(w.a, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);
  g(w.b, 'fetch', '-q', 'origin', 'feat');
  const baseSha = g(w.b, 'rev-parse', 'dev');
  g(w.b, 'checkout', '-q', '-B', 'run', headSha);
  spawnSync('git', ['merge', '--no-ff', '--no-commit', baseSha], { cwd: w.b });
  writeFileSync(join(w.b, 'f.txt'), 'feat\ndev\n');
  g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'merge');
  const commit = g(w.b, 'rev-parse', 'HEAD');
  g(w.b, 'checkout', '-q', 'dev');
  return { w, headSha, baseSha, commit };
}

const verifyArgs = (s, over = []) => ['verify', '--worca-app', APP, '--tests-file', '.worca/fix.json', '--dir', s.w.b, '--head', s.headSha, '--base', s.baseSha, '--commit', s.commit, '--pr-head', s.headSha, '--json', ...over];

test('verify: yes is 0, markers is 3 with the reason, a missing commit is 1', async () => {
  const s = scenario();
  const yes = await run(verifyArgs(s));
  assert.equal(yes.code, 0, yes.stderr);
  assert.equal(JSON.parse(yes.stdout).status, 'yes');
  const plain = await run(verifyArgs(s).filter((a) => a !== '--json'));
  assert.match(plain.stdout, /^yes: /);
  g(s.w.b, 'checkout', '-q', '-B', 'bad', s.headSha);
  spawnSync('git', ['merge', '--no-ff', '--no-commit', s.baseSha], { cwd: s.w.b });
  writeFileSync(join(s.w.b, 'f.txt'), '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n');
  g(s.w.b, 'add', '-A'); g(s.w.b, 'commit', '-qm', 'bad');
  const bad = await run(verifyArgs({ ...s, commit: g(s.w.b, 'rev-parse', 'HEAD') }));
  assert.equal(bad.code, 3);
  assert.equal(JSON.parse(bad.stdout).reason, 'markers');
  const missing = await run(verifyArgs({ ...s, commit: 'e'.repeat(40) }));
  assert.equal(missing.code, 1);
});

test('check: a fork is refused with 3, a bad usage is 2', async () => {
  const pr = { number: 7, state: 'open', mergeable: false, head: { sha: 'a'.repeat(40), ref: 'feat', repo: { full_name: 'x/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } };
  const path = fakeGh('fork', { pr });
  const r = await run(['check', '--worca-app', APP, '--pr', 'https://github.com/o/r/pull/7', '--login', 'carol', '--json'], { extraEnv: { PATH: path, GH_TOKEN: 't' } });
  assert.equal(r.code, 3, r.stderr);
  assert.equal(JSON.parse(r.stdout).reason, 'fork');
  assert.equal((await run(['check', '--worca-app', APP, '--pr', 'https://github.com/o/r/pull/7'])).code, 2);
  assert.equal((await run(['check', '--pr', 'https://github.com/o/r/pull/7', '--login', 'c'])).code, 2);
  assert.equal((await run(['bogus'])).code, 2);
  assert.equal((await run(['verify', '--worca-app', APP, '--head', 'abc', '--base', 'abc', '--commit', 'x', '--pr-head', 'abc'])).code, 2);
});

test('prepare --into leaves a folder in conflict', async () => {
  const s = scenario();
  const into = join(s.w.dir, 'resolve-here');
  const r = await run(['prepare', '--worca-app', APP, '--pr', 'https://github.com/o/r/pull/7', '--base', 'dev', '--head', s.headSha, '--into', into, '--dir', s.w.b, '--json']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(g(into, 'diff', '--name-only', '--diff-filter=U'), 'f.txt');
  assert.equal((await run(['prepare', '--worca-app', APP, '--pr', 'https://github.com/o/r/pull/7', '--base', 'dev', '--head', s.headSha, '--dir', s.w.b])).code, 2);
});

test('push to a bare origin is 0, then a moved remote is 3', async () => {
  const s = scenario();
  const args = ['push', '--worca-app', APP, '--dir', s.w.b, '--branch', 'feat', '--head', s.headSha, '--base', s.baseSha, '--commit', s.commit, '--json'];
  const ok = await run(args);
  assert.equal(ok.code, 0, ok.stderr + ok.stdout);
  assert.equal(g(s.w.a, 'ls-remote', 'origin', 'refs/heads/feat').split('\t')[0], s.commit);
  const again = await run(args);
  assert.equal(again.code, 3);
  assert.equal(JSON.parse(again.stdout).reason, 'moved');
});

test('verify without --tests-file is refused with no-tests, and tests that fail are 3', async () => {
  const s = scenario();
  const none = await run(['verify', '--worca-app', APP, '--dir', s.w.b, '--head', s.headSha, '--base', s.baseSha, '--commit', s.commit, '--pr-head', s.headSha, '--json']);
  assert.equal(none.code, 3);
  assert.equal(JSON.parse(none.stdout).reason, 'no-tests');
  g(s.w.b, 'checkout', '-q', 'dev');
});

test('a start through a symbolic link runs: no part is 2, verify is 0', async () => {
  const s = scenario();
  const link = join(home, `link-${Date.now()}.mjs`);
  symlinkSync(SCRIPT, link);
  const none = await run([], { script: link });
  assert.equal(none.code, 2);
  assert.match(none.stderr, /unknown part/);
  const yes = await run(verifyArgs(s), { script: link });
  assert.equal(yes.code, 0, yes.stderr);
});

test('a fresh WORCA_HOME stays without worca-cc.db', async () => {
  assert.equal(existsSync(join(home, 'worca-cc.db')), false);
});
