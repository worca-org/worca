// test/requirements-covered-repos.test.mjs
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { coveredRepos, isCovered, onlyKey, notCoveredError, _resetCoveredRepos } from '../src/core/requirements/covered-repos.mjs';
import { RequirementsError } from '../src/core/requirements/spec.mjs';
import { listRemotes } from '../src/core/git-info.mjs';
import { git, useGitSandbox } from './helpers/metrics-git.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const gh = (slug, name = 'origin') => ({ name, forge: 'github', host: 'github.com', slug });
const ok = (...remotes) => ({ ok: true, remotes });
const proj = { key: 'p1', path: '/p1' };

function seams(byDir) {
  return {
    listProjects: async () => [proj, { key: 'p2', path: '/p2' }],
    workspaceTarget: async (id) => (id === 'ws' ? { id, members: Object.keys(byDir).map((projectDir) => ({ projectDir })) } : null),
    listRemotes: async (dir) => { const v = byDir[dir]; if (v instanceof Error) throw v; return v || { ok: false, remotes: [] }; },
  };
}

describe('coveredRepos', () => {
  beforeEach(() => _resetCoveredRepos());

  it('T2.2 ignores a non-GitHub remote', async () => {
    const d = seams({ '/p1': ok(gh('a/b'), { name: 'g', forge: 'gitlab', host: 'gitlab.com', slug: 'x/y' }, { name: 'z', forge: null, host: null, slug: null }) });
    assert.deepEqual(await coveredRepos({ type: 'project', key: 'p1' }, d), { repos: ['a/b'], checkouts: 1 });
  });

  it('T2.3 covers a fork and its upstream', async () => {
    const d = seams({ '/p1': ok(gh('me/app'), gh('them/app', 'upstream')) });
    assert.deepEqual((await coveredRepos({ type: 'project', key: 'p1' }, d)).repos, ['me/app', 'them/app']);
  });

  it('T2.4 dedupes case-insensitively and keeps the first spelling', async () => {
    const d = seams({ '/p1': ok(gh('Octo/Shop'), gh('octo/shop', 'b')) });
    assert.deepEqual((await coveredRepos({ type: 'project', key: 'p1' }, d)).repos, ['Octo/Shop']);
  });

  it('caps the list at 100', async () => {
    const many = Array.from({ length: 150 }, (_, i) => gh(`o/r${i}`, `n${i}`));
    const d = seams({ '/p1': ok(...many) });
    assert.equal((await coveredRepos({ type: 'project', key: 'p1' }, d)).repos.length, 100);
  });

  it('T2.5 a workspace is the union of its members, at most 50 members', async () => {
    const byDir = {};
    for (let i = 0; i < 60; i++) byDir[`/m${i}`] = ok(gh(`o/r${i}`));
    const r = await coveredRepos({ type: 'workspace', key: 'ws' }, seams(byDir));
    assert.equal(r.checkouts, 50);
    assert.equal(r.repos.length, 50);
    assert.ok(!r.repos.includes('o/r50'));
    _resetCoveredRepos();
    const two = await coveredRepos({ type: 'workspace', key: 'ws' }, seams({ '/a': ok(gh('o/a')), '/b': ok(gh('o/b'), gh('O/A', 'x')) }));
    assert.deepEqual([...two.repos].sort(), ['o/a', 'o/b']);
  });

  it('T2.6 a failing remote read gives [] and does not throw', async () => {
    for (const v of [{ ok: false, remotes: [] }, new Error('boom')]) {
      _resetCoveredRepos();
      assert.deepEqual(await coveredRepos({ type: 'project', key: 'p1' }, seams({ '/p1': v })), { repos: [], checkouts: 1 });
    }
    assert.deepEqual(await coveredRepos({ type: 'project', key: 'nope' }, seams({})), { repos: [], checkouts: 0 });
    assert.deepEqual(await coveredRepos({ type: 'workspace', key: 'gone' }, seams({})), { repos: [], checkouts: 0 });
  });

  it('T2.7 caches per scope and _resetCoveredRepos clears it', async () => {
    let calls = 0;
    const d = { ...seams({}), listRemotes: async () => { calls++; return ok(gh('a/b')); } };
    await coveredRepos({ type: 'project', key: 'p1' }, d);
    await coveredRepos({ type: 'project', key: 'p1' }, d);
    assert.equal(calls, 1);
    await coveredRepos({ type: 'project', key: 'p2' }, d);
    assert.equal(calls, 2);
    _resetCoveredRepos();
    await coveredRepos({ type: 'project', key: 'p1' }, d);
    assert.equal(calls, 3);
  });
});

describe('coveredRepos over a real repository', () => {
  useGitSandbox(before, after);
  it('T2.1 reads every github.com remote and ignores others', async () => {
    _resetCoveredRepos();
    const dir = join(tmpDir('covered-repos-'), 'repo');
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'remote', 'add', 'origin', 'https://github.com/Octo/Shop.git');
    git(dir, 'remote', 'add', 'lib', 'git@github.com:octo/lib.git');
    git(dir, 'remote', 'add', 'tool', 'ssh://git@github.com/octo/tool.git');
    git(dir, 'remote', 'add', 'gl', 'https://gitlab.com/x/y.git');
    const r = await coveredRepos({ type: 'project', key: 'p1' }, { listProjects: async () => [{ key: 'p1', path: dir }], listRemotes });
    assert.deepEqual([...r.repos].sort(), ['Octo/Shop', 'octo/lib', 'octo/tool']);
    assert.equal(r.checkouts, 1);
  });
});

describe('isCovered / onlyKey / notCoveredError', () => {
  it('isCovered ignores case', () => {
    assert.equal(isCovered(['Octo/Shop'], 'octo/shop'), true);
    assert.equal(isCovered(['Octo/Shop'], 'octo/other'), false);
    assert.equal(isCovered([], ''), false);
  });
  it('onlyKey is the same for the same set in another order and case', () => {
    const k = onlyKey(['Octo/Shop', 'a/b']);
    assert.match(k, /^[0-9a-f]{16}$/);
    assert.equal(onlyKey(['A/B', 'octo/shop']), k);
    assert.notEqual(onlyKey(['a/b']), k);
  });
  it('notCoveredError names the scope', () => {
    const e = notCoveredError('x/y', { type: 'project', key: 'p' });
    assert.ok(e instanceof RequirementsError);
    assert.equal(e.code, 'BAD_REQUEST');
    assert.equal(e.message, "x/y is not a repository this project covers. Worca offers the repositories named in the project's git remotes.");
    assert.deepEqual(e.data, { notCovered: true, repo: 'x/y' });
    assert.equal(notCoveredError('x/y', { type: 'workspace' }).message,
      "x/y is not a repository this workspace covers. Worca offers the repositories named in the projects' git remotes.");
  });
});
