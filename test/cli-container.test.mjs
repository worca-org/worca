import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { useTempHome } from './helpers/temp-home.mjs';
import { cmdContainer } from '../src/cli/container.mjs';
import { planProjectMasks, boxName, MOUNT_FILE, EMPTY_FILE } from '../src/cli/container-mounts.mjs';
import { secretPathsFor } from '../src/core/secret-paths.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const scratchHome = tmpDir('worca-container-home-');
process.env.HOME = scratchHome;
process.env.USERPROFILE = scratchHome;
after(() => {
  for (const [k, v] of Object.entries(savedHome)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(scratchHome, { recursive: true, force: true });
});

function fakeExec(available = ['docker']) {
  const calls = [];
  const exec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, cwd: opts.cwd, env: opts.env });
    if (args[0] === 'compose' && args[1] === 'version') return { status: available.includes(cmd) ? 0 : 127, stdout: '', stderr: '' };
    if (cmd === 'git') return { status: 0, stdout: args[2] === 'user.name' ? 'Test User\n' : 'test@example.com\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { exec, calls };
}
const io = () => {
  const lines = [];
  const fails = [];
  return { out: (s) => lines.push(s), c: (_n, s) => s, fail: (m) => fails.push(m), lines, fails, aliasesOf: () => [] };
};
const tmp = () => tmpDir('worca-container-');

const POSIX_ONLY = process.platform === 'win32' && 'POSIX paths and symlinks';

function secretProject() {
  const repo = realpathSync.native(tmp());
  const git = (...args) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mkdirSync(join(repo, 'config'));
  writeFileSync(join(repo, 'config', '.env'), 'COMMITTED=1\n');
  writeFileSync(join(repo, '.gitignore'), '.env.local\n.worca-cc/\n');
  writeFileSync(join(repo, 'README.md'), 'x\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  writeFileSync(join(repo, '.env'), 'TOKEN=host-only\n');
  writeFileSync(join(repo, '.env.local'), 'TOKEN=local\n');
  writeFileSync(join(repo, '.env.example'), 'TOKEN=\n');
  writeFileSync(join(repo, 'prod.tfvars'), 'k = "v"\n');
  writeFileSync(join(repo, 'notes.txt'), 'plain\n');
  symlinkSync('notes.txt', join(repo, '.env.linked'));
  symlinkSync('/etc/hosts', join(repo, '.env.outside'));
  mkdirSync(join(repo, '.worca-cc', 'worktrees', 'r1'), { recursive: true });
  writeFileSync(join(repo, '.worca-cc', 'worktrees', 'r1', '.env'), 'RUN=own\n');
  return repo;
}
const maskTargets = (yml) => yml.split('\n').filter((l) => l.startsWith('      - ')).map((l) => JSON.parse(l.slice(8).replaceAll('$$', '$')));

test('planProjectMasks: untracked and ignored secrets, project additions and in-project link targets; committed ones are only named', { skip: POSIX_ONLY }, async () => {
  const repo = secretProject();
  try {
    const plan = await planProjectMasks(repo, { patterns: secretPathsFor({ secretPaths: ['*.tfvars'] }), unmask: ['.env.example'] });
    assert.deepEqual(plan.masks, ['.env', '.env.local', 'notes.txt', 'prod.tfvars'],
      'never .env.example (unmasked), config/.env (committed), .env.outside (leads out) or .worca-cc/** (worca\'s checkouts)');
    assert.deepEqual(plan.committed, ['config/.env']);
    assert.deepEqual(plan.skippedLinks, ['.env.outside']);
    assert.equal(plan.trackedUnknown, null);
    const plain = await planProjectMasks(repo, { patterns: secretPathsFor({}) });
    assert.ok(plain.masks.includes('.env.example') && !plain.masks.includes('prod.tfvars'), 'the defaults alone');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('up --project: only that folder is bound, its untracked secrets are masked, and every later verb keeps it', { skip: POSIX_ONLY }, async () => {
  const dir = tmp();
  const repo = secretProject();
  try {
    writeProjectSettings({ projectDir: repo }, { secretPaths: ['*.tfvars'], secretPathsUnmask: ['.env.example'] });
    const { exec, calls } = fakeExec();
    const o = io();
    assert.equal(await cmdContainer(['up', '--project', repo, '--projects', '/Users/me/dev'], { ...o, exec, dir }), 0);
    const box = boxName(repo);
    const first = calls.filter((k) => k.cmd === 'docker' && k.args[0] === 'compose' && k.args[1] !== 'version');
    assert.deepEqual(first.map((k) => k.args), [['compose', '-f', 'compose.yml', 'down'], ['compose', '-p', box, '-f', 'compose.yml', '-f', MOUNT_FILE, 'up', '-d']],
      'the whole-folder box is stopped first, then the project starts in a box (and volumes) of its own');
    const up = first[1];
    assert.equal(up.env.WORCA_PROJECTS, repo, 'the bind is this project, not the tree in .env');
    assert.equal(up.env.WORCA_PROJECTS_MOUNT, repo, 'at the same path');
    const empty = join(dir, EMPTY_FILE);
    assert.equal(statSync(empty).size, 0);
    assert.equal(statSync(empty).mode & 0o777, 0o444);
    const vols = maskTargets(readFileSync(join(dir, MOUNT_FILE), 'utf8'));
    assert.deepEqual(vols.map((v) => v.target), ['.env', '.env.local', 'notes.txt', 'prod.tfvars'].map((r) => `${repo}/${r}`),
      'a masked .env reads empty; the project\'s own *.tfvars addition is masked; .env.example is left unmasked');
    assert.ok(vols.every((v) => v.source === empty && v.read_only === true));
    assert.equal(JSON.parse(readFileSync(join(dir, '.worca-container.json'), 'utf8')).project, repo);

    calls.length = 0;
    assert.equal(await cmdContainer(['up'], { ...o, exec, dir }), 0, 'up again, the project remembered');
    assert.ok(!calls.some((k) => k.args.includes('down')), 'the same box: nothing to stop');
    assert.deepEqual(calls.at(-1).args, ['compose', '-p', box, '-f', 'compose.yml', '-f', MOUNT_FILE, 'up', '-d']);

    for (const verb of [['status'], ['run', '--', 'list'], ['shell'], ['run', '--project', repo, 'list']]) {
      calls.length = 0;
      assert.equal(await cmdContainer(verb, { ...o, exec, dir }), 0, verb.join(' '));
      const call = calls.at(-1);
      assert.deepEqual(call.args.slice(0, 7), ['compose', '-p', box, '-f', 'compose.yml', '-f', MOUNT_FILE], `${verb[0]} keeps the box and its masks`);
      assert.equal(call.env.WORCA_PROJECTS, repo, `${verb[0]} keeps the narrow bind`);
    }
    assert.deepEqual(calls.at(-1).args.slice(-4), ['worca', '--project', repo, 'list'], 'run without `--` passes the worca CLI\'s own --project through');

    calls.length = 0;
    assert.equal(await cmdContainer(['up', '--no-project'], { ...o, exec, dir }), 0);
    assert.deepEqual(calls.find((k) => k.args.includes('down')).args, ['compose', '-p', box, '-f', 'compose.yml', 'down'], 'the project box is stopped first');
    const back = calls.find((k) => k.args.includes('up'));
    assert.deepEqual(back.args, ['compose', '-f', 'compose.yml', 'up', '-d']);
    assert.equal(back.env?.WORCA_PROJECTS, undefined, 'the .env tree again');
    assert.equal(back.env?.WORCA_PROJECTS_MOUNT, undefined);
    assert.ok(!existsSync(join(dir, MOUNT_FILE)) && !existsSync(empty));
    assert.equal(JSON.parse(readFileSync(join(dir, '.worca-container.json'), 'utf8')).project, null);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); }
});

