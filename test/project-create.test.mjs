import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { _testing as gitTesting } from '../src/core/git-available.mjs';
import { listProjects, addProject } from '../src/core/projects.mjs';
import { canonicalProjectRoot, _resetCanonicalRootCache } from '../src/core/store.mjs';
import { ProjectAddError, runGitInit, makeGitProject } from '../src/core/project-create.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-cc-pcreate-');
const made = [];
const keep = (d) => { made.push(d); return d; };
const tmp = (p) => keep(tmpDir(`worca-pcreate-${p}-`));
const outcome = async (p) => { try { await p; return 'ok'; } catch (e) { return e instanceof ProjectAddError ? e.code : `other: ${e.message}`; } };
before(() => { process.env.WORCA_GIT = '1'; gitTesting.reset(); });
after(() => { gitTesting.reset(); for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });

const samePathReal = (a, b) => realpathSync(a) === realpathSync(b);
const folderProject = async (tag) => {
  const dir = tmp(tag); writeFileSync(join(dir, 'a.txt'), 'x');
  await addProject({ name: tag, path: dir });
  const p = (await listProjects()).find((x) => existsSync(x.path) && samePathReal(x.path, dir));
  assert.equal(p.vcs, 'none');
  return p;
};
const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });

test('makeGitProject: Folder → Git in place, Link remote on a Git project, and every refusal leaves nothing', async () => {
  await checkRows([
    { name: 'two at once on one folder: one git init, the second refused, the .git stays', run: async () => {
      const p = await folderProject('mg-twice');
      let inits = 0;
      const gitInit = async (d) => { inits += 1; await new Promise((r) => setTimeout(r, 30)); return runGitInit(d); };
      const outs = await Promise.all([1, 2].map(() => outcome(makeGitProject({ key: p.key }, { gitInit }))));
      assert.equal(outs.filter((o) => o === 'ok').length, 1, outs.join(' / '));
      assert.equal(inits, 1, 'the second waits for the first and never runs git init');
      assert.equal(existsSync(join(p.path, '.git', 'HEAD')), true);
      assert.equal((await listProjects()).find((x) => x.key === p.key).vcs, 'git');
    } },
    { name: 'converts: .git with no commit, vcs git, same key, files untouched', run: async () => {
      const p = await folderProject('mg-ok');
      _resetCanonicalRootCache();
      const rootBefore = canonicalProjectRoot(p.path);
      assert.equal(rootBefore, realpathSync(p.path), 'a plain folder: the root is its realpath');
      const out = await makeGitProject({ key: p.key });
      assert.deepEqual(out, { project: { key: p.key, name: 'mg-ok', path: p.path, vcs: 'git' }, initialized: true, remote: null });
      assert.equal(existsSync(join(p.path, '.git', 'HEAD')), true);
      assert.notEqual(git(p.path, 'rev-parse', '--verify', '-q', 'HEAD').status, 0, 'no commit was made');
      assert.equal((await listProjects()).find((x) => x.key === p.key).vcs, 'git');
      _resetCanonicalRootCache();
      assert.equal(canonicalProjectRoot(p.path), rootBefore, 'the root (so slug-sha1[:8], the key) survives git init');
      assert.equal(readFileSync(join(p.path, 'a.txt'), 'utf8'), 'x');
    } },
    { name: 'with a remote: origin is exactly the URL', run: async () => {
      const p = await folderProject('mg-remote');
      const out = await makeGitProject({ key: p.key, remoteUrl: 'git@github.com:me/notes.git' });
      assert.equal(out.remote, 'git@github.com:me/notes.git');
      assert.equal(git(p.path, 'remote', 'get-url', 'origin').stdout.trim(), 'git@github.com:me/notes.git');
    } },
    { name: 'a failed remote add rolls back the .git and keeps vcs none', run: async () => {
      const p = await folderProject('mg-rfail');
      const gitRemote = async () => ({ ok: false, stdout: '', stderr: 'fatal: boom\n' });
      assert.equal(await outcome(makeGitProject({ key: p.key, remoteUrl: 'https://github.com/me/x' }, { gitRemote })), 'FAILED');
      assert.equal(existsSync(join(p.path, '.git')), false);
      assert.equal((await listProjects()).find((x) => x.key === p.key).vcs, 'none');
    } },
    { name: 'a failed git init removes the half-made .git', run: async () => {
      const p = await folderProject('mg-ifail');
      const gitInit = async (d) => { mkdirSync(join(d, '.git')); return { ok: false, stderr: 'fatal: nope\n' }; };
      assert.equal(await outcome(makeGitProject({ key: p.key }, { gitInit })), 'FAILED');
      assert.equal(existsSync(join(p.path, '.git')), false);
    } },
    { name: 'a failed vcs write rolls back too', run: async () => {
      const p = await folderProject('mg-wfail');
      assert.equal(await outcome(makeGitProject({ key: p.key }, { markProjectGit: () => false })), 'FAILED');
      assert.equal(existsSync(join(p.path, '.git')), false);
      const boom = () => { throw new Error('database is locked'); };
      assert.equal(await outcome(makeGitProject({ key: p.key }, { markProjectGit: boom })), 'FAILED');
      assert.equal(existsSync(join(p.path, '.git')), false, 'a throwing write rolls back the same way');
      assert.equal((await listProjects()).find((x) => x.key === p.key).vcs, 'none');
    } },
    { name: 'refusals: unknown key, bad URL, git missing, already a repo, nested, holds worca, folder gone; none touches the disk', run: async () => {
      assert.equal(await outcome(makeGitProject({ key: 'nope-00000000' })), 'NOT_FOUND');
      const a = await folderProject('mg-url');
      assert.equal(await outcome(makeGitProject({ key: a.key, remoteUrl: 'https://u:p@github.com/me/x' })), 'INVALID');
      assert.equal(existsSync(join(a.path, '.git')), false, 'the URL is checked before git init');
      assert.equal(await outcome(makeGitProject({ key: a.key }, { gitAvailable: () => false })), 'GIT_MISSING');
      assert.equal(existsSync(join(a.path, '.git')), false, 'git missing: nothing made');
      const b = await folderProject('mg-has');
      mkdirSync(join(b.path, '.git'));
      assert.equal(await outcome(makeGitProject({ key: b.key })), 'INVALID');
      assert.equal(existsSync(join(b.path, '.git')), true, 'a .git it did not make is never removed');
      const c = await folderProject('mg-nest');
      const enclosingRepo = async () => ({ repoRoot: '/r', partOf: 'r' });
      assert.equal(await outcome(makeGitProject({ key: c.key }, { enclosingRepo })), 'NESTED_IN_REPO');
      assert.equal(existsSync(join(c.path, '.git')), false, 'nested: nothing made');
      const h = await folderProject('mg-holds');
      mkdirSync(join(h.path, 'projects'));
      assert.equal(await outcome(makeGitProject({ key: h.key }, { projectsRoot: join(h.path, 'projects') })), 'INVALID');
      assert.equal(existsSync(join(h.path, '.git')), false, 'holds worca: nothing made');
      for (const x of [a, c, h]) assert.equal((await listProjects()).find((y) => y.key === x.key).vcs, 'none');
      const d = await folderProject('mg-gone');
      rmSync(d.path, { recursive: true, force: true });
      assert.equal(await outcome(makeGitProject({ key: d.key })), 'INVALID');
    } },
    { name: 'Link remote on a Git project: adds origin, refuses a second one and an empty URL', run: async () => {
      const p = await folderProject('mg-link');
      await makeGitProject({ key: p.key });
      assert.equal(await outcome(makeGitProject({ key: p.key })), 'INVALID');
      const out = await makeGitProject({ key: p.key, remoteUrl: 'https://github.com/me/link' });
      assert.deepEqual(out, { project: { key: p.key, name: 'mg-link', path: p.path, vcs: 'git' }, initialized: false, remote: 'https://github.com/me/link' });
      assert.equal(await outcome(makeGitProject({ key: p.key, remoteUrl: 'https://github.com/me/other' })), 'EXISTS');
    } },
  ]);
});
