import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG } from './helpers/base-world.mjs';
import { fetchRefs, remoteBranchSha, pushCommitTo } from '../src/core/git-sync.mjs';

useTempHome(after);
process.env.WORCA_GH_WRITE_TOKEN = 'dummy-write-token';
process.env.GIT_CONFIG_GLOBAL = join(await tmpDir('gitcfg'), 'cfg');
writeFileSync(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
const roots = [];
after(async () => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));
async function fresh() {
  const root = await tmpDir('resolve-refs'); roots.push(root);
  const w = world(root);
  g(w.a, 'remote', 'set-url', 'origin', join(w.dir, 'origin.git'));
  return w;
}

test('fetchRefs fetches into private refs and leaves the local branches alone', async () => {
  const w = await fresh();
  g(w.a, 'push', '-q', 'origin', 'feat');
  const sha = g(w.a, 'rev-parse', 'feat');
  const r = await fetchRefs(w.b, { remote: 'origin', refspecs: ['+refs/heads/feat:refs/worca-resolve/x/head', '+refs/heads/dev:refs/worca-resolve/x/base'] });
  assert.equal(r.ok, true);
  assert.equal(g(w.b, 'rev-parse', 'refs/worca-resolve/x/head'), sha);
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/feat'], { cwd: w.b }).status, 1);
});

test('fetchRefs reports a missing ref as a failure', async () => {
  const w = await fresh();
  const r = await fetchRefs(w.b, { remote: 'origin', refspecs: ['+refs/heads/nope:refs/worca-resolve/x/head'] });
  assert.equal(r.ok, false);
});

test('remoteBranchSha reads the remote head, or null for a missing branch', async () => {
  const w = await fresh();
  const r = await remoteBranchSha(w.b, { remote: 'origin', branch: 'dev' });
  assert.deepEqual(r, { ok: true, sha: g(w.a, 'rev-parse', 'dev') });
  assert.deepEqual(await remoteBranchSha(w.b, { remote: 'origin', branch: 'nope' }), { ok: true, sha: null });
});

test('pushCommitTo fast-forwards a branch and refuses a non-descendant', async () => {
  const w = await fresh();
  g(w.a, 'push', '-q', 'origin', 'feat');
  writeFileSync(join(w.a, 'n.txt'), 'n\n'); g(w.a, 'add', '-A'); g(w.a, 'commit', '-qm', 'next');
  const next = g(w.a, 'rev-parse', 'HEAD');
  const ok = await pushCommitTo(w.a, { remote: 'origin', sha: next, branch: 'feat' });
  assert.equal(ok.ok, true, ok.stderr);
  assert.equal(g(join(w.dir, 'origin.git'), 'rev-parse', 'refs/heads/feat'), next);
  const old = g(w.a, 'rev-parse', 'HEAD~1');
  const refused = await pushCommitTo(w.a, { remote: 'origin', sha: old, branch: 'feat' });
  assert.equal(refused.ok, false);
  assert.equal(g(join(w.dir, 'origin.git'), 'rev-parse', 'refs/heads/feat'), next);
});

test('pushCommitTo refuses a bad sha or branch without running git', async () => {
  const w = await fresh();
  assert.equal((await pushCommitTo(w.a, { sha: 'HEAD', branch: 'feat' })).ok, false);
  assert.equal((await pushCommitTo(w.a, { sha: 'a'.repeat(40), branch: '--force' })).ok, false);
});
