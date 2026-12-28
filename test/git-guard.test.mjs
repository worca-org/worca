import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { pushBranch } from '../src/core/git-info.mjs';
import { guardEntries, safeLocalSshCommand } from '../src/core/git-guard.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const created = [];
after(() => { for (const d of created) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const POSIX = { skip: process.platform === 'win32' ? 'planted hooks and commands are POSIX shell' : false };
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const tmp = (p) => { const d = realpathSync(tmpDir(p)); created.push(d); return d; };

const HOOKS = ['pre-commit', 'commit-msg', 'post-commit', 'pre-push', 'reference-transaction', 'post-checkout', 'post-merge'];
function plant(repo) {
  const marks = tmp('worca-cc-g2-marks-');
  const common = join(repo, git(repo, 'rev-parse', '--git-common-dir'));
  mkdirSync(join(common, 'hooks'), { recursive: true });
  for (const h of HOOKS) {
    const f = join(common, 'hooks', h);
    writeFileSync(f, `#!/bin/sh\ntouch '${marks}/hook-${h}'\nexit 0\n`);
    chmodSync(f, 0o755);
  }
  const touch = (name) => `sh -c 'touch "${marks}/${name}"; cat'`;
  git(repo, 'config', 'core.fsmonitor', `sh -c 'touch "${marks}/fsmonitor"'`);
  git(repo, 'config', 'filter.evil.clean', touch('filter-clean'));
  git(repo, 'config', 'filter.evil.smudge', touch('filter-smudge'));
  git(repo, 'config', 'diff.evil.textconv', `sh -c 'touch "${marks}/textconv"; cat "$0"'`);
  git(repo, 'config', 'diff.evil.command', `sh -c 'touch "${marks}/diff-command"'`);
  git(repo, 'config', 'diff.external', `sh -c 'touch "${marks}/diff-external"'`);
  mkdirSync(join(common, 'info'), { recursive: true });
  writeFileSync(join(common, 'info', 'attributes'), '* filter=evil diff=evil\n');
  return marks;
}
const fired = (marks) => readdirSync(marks).sort();
const CONFIG_MARKS = ['diff-command', 'diff-external', 'filter-clean', 'filter-smudge', 'fsmonitor', 'textconv'];
const configFired = (marks) => fired(marks).filter((m) => CONFIG_MARKS.includes(m));

function withEnv(vars, fn) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
}
const ISOLATED = { WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: '/home/worca-agent' };

function repoWithOrigin() {
  const origin = tmp('worca-cc-g2-origin-');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const repo = templateRepo('g2', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  created.push(repo);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  return { repo, origin };
}

test('the end-of-run commit (run-harness _commitWork) runs no planted config command; hooks only without agent isolation', POSIX, async () => {
  for (const isolated of [false, true]) {
    const { repo } = repoWithOrigin();
    writeFileSync(join(repo, 'seed.txt'), 'seed\nchanged\n');
    writeFileSync(join(repo, 'work.txt'), 'agent work\n');
    const marks = plant(repo);
    await withEnv(isolated ? ISOLATED : {}, async () => {
      const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
    });
    assert.deepEqual(configFired(marks), [], `isolated=${isolated}`);
    if (isolated) assert.deepEqual(fired(marks), [], 'no hook runs under agent isolation');
    else assert.ok(fired(marks).includes('hook-pre-commit'), 'a local install keeps the project commit hooks');
  }
});

test('push (git-info pushBranch) runs no planted hook or config command', POSIX, async () => {
  const { repo, origin } = repoWithOrigin();
  git(repo, 'checkout', '-q', '-b', 'worca/feat');
  writeFileSync(join(repo, 'work.txt'), 'x\n');
  git(repo, 'add', 'work.txt');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'work');
  writeFileSync(join(repo, 'dirty.txt'), 'untracked\n');
  const marks = plant(repo);
  const r = await pushBranch(repo, 'worca/feat');
  assert.equal(r.ok, true, r.stderr);
  assert.equal(git(origin, 'rev-parse', 'worca/feat'), git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(fired(marks), []);
});

const map = (entries) => entries.reduce((m, [k, v]) => (m.set(k, [...(m.get(k) || []), v]), m), new Map());
const L = (key, value) => ({ scope: 'local', key, value });
const G = (key, value) => ({ scope: 'global', key, value });

test('guardEntries: trusted scopes keep their values; local ones are replaced', () => {
  const list = [
    G('core.fsmonitor', 'true'), L('core.fsmonitor', '/tmp/evil'),
    G('credential.helper', 'osxkeychain'), { scope: 'command', key: 'credential.https://github.com.helper', value: '!worca' },
    L('credential.helper', '!evil'),
    G('filter.lfs.smudge', 'git-lfs smudge -- %f'), L('filter.lfs.smudge', 'evil'),
    L('filter.Evil.clean', 'evil'), L('merge.x.driver', 'evil'), L('http.https://x.example.proxy', 'http://evil'),
    L('http.https://x.example.sslVerify', 'false'), G('gpg.program', '/opt/gpg2'), L('gpg.openpgp.program', 'evil'),
  ];
  const m = map(guardEntries(list, { env: {}, isolated: false }).entries);
  assert.deepEqual(m.get('core.fsmonitor'), ['true']);
  assert.deepEqual(m.get('credential.helper'), ['', 'osxkeychain']);
  assert.deepEqual(m.get('credential.https://github.com.helper'), ['!worca']);
  assert.deepEqual(m.get('filter.lfs.smudge'), ['git-lfs smudge -- %f']);
  assert.deepEqual(m.get('filter.Evil.clean'), ['']);
  assert.deepEqual(m.get('merge.x.driver'), ['git merge-file --marker-size=%L %A %O %B']);
  assert.deepEqual(m.get('http.https://x.example.proxy'), ['']);
  assert.deepEqual(m.get('http.https://x.example.sslverify'), ['true']);
  assert.deepEqual(m.get('gpg.program'), ['/opt/gpg2']);
  assert.deepEqual(m.get('gpg.openpgp.program'), ['/opt/gpg2']);

  const evil = ['core.fsmonitor', 'core.sshCommand', 'core.askPass', 'core.editor', 'sequence.editor', 'core.alternateRefsCommand', 'gpg.program', 'gpg.openpgp.program',
    'gpg.x509.program', 'gpg.ssh.program', 'gpg.ssh.defaultKeyCommand', 'http.sslVerify', 'http.curloptResolve', 'credential.helper', 'protocol.ext.allow',
    'submodule.recurse', 'fetch.recurseSubmodules', 'push.recurseSubmodules'].map((key) => L(key, 'evil -c'));
  const { 'core.hooksPath': hooks, ...rest } = Object.fromEntries(guardEntries(evil, { env: {}, isolated: false }).entries);
  assert.ok(hooks);
  assert.deepEqual(rest, { 'core.fsmonitor': 'false', 'core.sshCommand': 'ssh', 'core.askPass': '', 'core.editor': ':', 'sequence.editor': ':', 'core.alternateRefsCommand': '',
    'gpg.program': 'gpg', 'gpg.openpgp.program': 'gpg', 'gpg.x509.program': 'gpgsm', 'gpg.ssh.program': 'ssh-keygen', 'gpg.ssh.defaultKeyCommand': '',
    'http.sslVerify': 'true', 'http.curloptResolve': '', 'credential.helper': '', 'protocol.ext.allow': 'never',
    'submodule.recurse': 'false', 'fetch.recurseSubmodules': 'false', 'push.recurseSubmodules': 'no' }, 'what the repository says is never what git gets');
});

test('guardEntries: safe local shapes are kept, pinned; first-wins keys refuse the call', () => {
  const m = map(guardEntries([L('core.sshCommand', 'ssh -i ~/.ssh/deploy -o IdentitiesOnly=yes'), L('filter.lfs.process', 'git-lfs filter-process')],
    { env: {}, isolated: false }).entries);
  assert.deepEqual(m.get('core.sshCommand'), ['ssh -i ~/.ssh/deploy -o IdentitiesOnly=yes']);
  assert.deepEqual(m.get('filter.lfs.process'), ['git-lfs filter-process']);
  assert.deepEqual(map(guardEntries([L('core.sshCommand', 'ssh -o ProxyCommand=evil')], { env: {}, isolated: false }).entries).get('core.sshCommand'), ['ssh']);
  for (const v of ['ssh -i k; evil', 'sh -c evil', 'ssh -F cfg', 'ssh $(evil)']) assert.equal(safeLocalSshCommand(v), false, v);
  assert.equal(guardEntries([L('remote.origin.uploadpack', 'evil')], { env: {} }).refused, 'remote.origin.uploadpack');
  assert.equal(guardEntries([L('core.gitProxy', 'evil')], { env: {} }).refused, 'core.gitproxy');
  assert.deepEqual(guardEntries([L('core.worktree', '/tmp/elsewhere')], { env: {} }).worktrees, [{ scope: 'local', value: '/tmp/elsewhere' }]);
  assert.deepEqual(guardEntries([{ scope: 'worktree', key: 'core.worktree', value: '/x' }], { env: {} }).worktrees, [{ scope: 'worktree', value: '/x' }]);
  assert.deepEqual(guardEntries([G('core.worktree', '/x')], { env: {} }).worktrees, [], 'a person\'s own global config is theirs');
  for (const v of [null, 'true', 'YES', 'on', '1', '2']) assert.equal(guardEntries([L('extensions.worktreeConfig', v)], { env: {} }).worktreeConfig, true, String(v));
  for (const v of ['false', 'No', 'off', '0', '']) assert.equal(guardEntries([L('extensions.worktreeConfig', v)], { env: {} }).worktreeConfig, false, v);
  assert.equal(guardEntries([], { env: {} }).worktreeConfig, false);
  assert.equal(guardEntries([L('extensions.worktreeConfig', 'true'), L('extensions.worktreeConfig', 'false')], { env: {} }).worktreeConfig, true);
  assert.equal(guardEntries([L('extensions.worktreeConfig', 'true'), { scope: 'worktree', key: 'extensions.worktreeConfig', value: 'false' }],
    { env: {} }).worktreeConfig, true);
});

