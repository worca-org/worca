import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { repoSnapshot } from './helpers/repo-snapshot.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let homeDir, prevHome, srv, base, project, key, artifacts, store;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

before(async () => {
  homeDir = tmpDir('worca-cc-wftr2-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_FLAGS = 'workflowTests';
  const mod = await import('../ui/server.mjs');
  srv = http.createServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  project = templateRepo('wftr2', { branch: 'main', user: true, files: { 'README.md': '# r2\n' } });
  artifacts = await import('../src/core/artifacts.mjs');
  store = await import('../src/core/store.mjs');
  key = store.projectKey(project);
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_FLAGS;
  for (const d of [homeDir, project]) await rm(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function seed(isTest, { feature, status = 'done', retained = false } = {}) {
  const now = new Date().toISOString();
  const { id, dir } = await artifacts.createPipeline(project, { prompt: 'p', title: isTest ? 'Test: x · try 1' : 'normal', isTest });
  const f = feature || `worca-cc/x-${id}`;
  await artifacts.writeState(dir, { projectKey: key, id, status, startedAt: now, updatedAt: now, steps: [],
    branch: { source: 'main', feature: f, baseSha: 'a'.repeat(40), branchKept: true,
      ...(retained ? { commitFailed: { at: now, step: 'commit', message: 'hook failed' }, worktreeDir: join(homeDir, 'nope', id) } : {}) } });
  return { id, feature: f };
}
const scope = () => `?projectDir=${encodeURIComponent(project)}`;

test('Delete (archive) of a test try never touches the person\'s repository, even with a branch of the same name there', async () => {
  const t = await seed(true);
  git(project, 'branch', t.feature);
  const was = repoSnapshot(project);
  const r = await fetch(`${base}/api/runs/${t.id}${scope()}`, { method: 'DELETE' });
  assert.equal(r.status, 200, await r.text());
  assert.equal(repoSnapshot(project), was, 'the person\'s branch is kept, nothing else changed');
  const n = await seed(false);
  git(project, 'branch', n.feature);
  const rn = await fetch(`${base}/api/runs/${n.id}${scope()}`, { method: 'DELETE' });
  assert.equal(rn.status, 200);
  assert.throws(() => git(project, 'rev-parse', '--verify', '--quiet', `refs/heads/${n.feature}`), undefined, 'a normal run\'s own branch still goes');
});

