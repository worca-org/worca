// test/api-run-artifact.test.mjs
// P6a — the End-result artifact routes: `rel` never reaches the filesystem, it
// only SELECTS among the run's own indexed artifacts rows (exact rel_path, else
// the longest path SUFFIX `…/<rel_path>`), and the STORED rel_path is what is
// read — run dir first, store root second. Server idiom = test/history-api.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { recordArtifact } from '../src/core/artifacts.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, srv, base, prevHome, proj, key, id, dir, wsId;
const WS_KEY = 'wks-team-a-00000001';

before(async () => {
  homeDir = tmpDir('worca-p6-art-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();
  proj = tmpDir('worca-p6-art-proj-');
  ({ id, key, dir } = await seedPipeline(proj, { title: 'A', status: 'done' }));
  // Indexed artifacts: one plain file, a basename COLLISION across two dirs, and
  // a stored path with a `..` segment that must never be served.
  await writeFile(join(dir, 'plan-review.md'), '# review\n', 'utf8');
  await mkdir(join(dir, 'a'), { recursive: true });
  await mkdir(join(dir, 'b'), { recursive: true });
  await writeFile(join(dir, 'plan.md'), '# bare\n', 'utf8');
  await writeFile(join(dir, 'a', 'plan.md'), '# a\n', 'utf8');
  await writeFile(join(dir, 'b', 'plan.md'), '# b\n', 'utf8');
  await writeFile(join(dir, '..', 'outside.md'), 'never\n', 'utf8');
  await writeFile(join(dir, 'state.json'), '{}', 'utf8');            // present on disk, NOT indexed
  recordArtifact(id, 'review', 'plan-review.md');
  // An End node that bound a BARE `plan.md`: listArtifacts orders by (kind,
  // rel_path), so this row is listed BEFORE `plan/a/plan.md` — a first-match
  // `find` over the suffix test would serve it for `/x/a/plan.md`.
  recordArtifact(id, 'end', 'plan.md');
  recordArtifact(id, 'plan', 'a/plan.md');
  recordArtifact(id, 'plan', 'b/plan.md');
  recordArtifact(id, 'evil', '../outside.md');
  // The shared plan/review markdown is STORE-ROOT-relative (store/<key>/plans/…), not run-dir-relative.
  await mkdir(join(dir, '..', '..', 'plans'), { recursive: true });
  await writeFile(join(dir, '..', '..', 'plans', 'shared.md'), '# shared\n', 'utf8');
  recordArtifact(id, 'plan', 'plans/shared.md');
  // A workspace run under the workspace store namespace.
  const ws = await seedWorkspacePipeline(proj, WS_KEY, { title: 'ws run', status: 'done' },
    [{ projectKey: key, projectDir: proj, projectName: 'alpha' }]);
  wsId = ws.id;
  await writeFile(join(ws.dir, 'result.md'), '# ws\n', 'utf8');
  recordArtifact(wsId, 'result', 'result.md');
  await writeFile(join(ws.dir, 'state.json'), '{}', 'utf8');         // present on disk, NOT indexed
  await writeFile(join(ws.dir, '..', 'outside.md'), 'never\n', 'utf8');
  recordArtifact(wsId, 'evil', '../outside.md');
  // The same store-root-relative markdown, under the WORKSPACE's store folder.
  await mkdir(join(ws.dir, '..', '..', 'plans'), { recursive: true });
  await writeFile(join(ws.dir, '..', '..', 'plans', 'ws-shared.md'), '# ws shared\n', 'utf8');
  recordArtifact(wsId, 'plan', 'plans/ws-shared.md');
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true });
  await rm(proj, { recursive: true, force: true });
});

const q = (rel) => `?rel=${encodeURIComponent(rel)}`;

test('GET /api/runs/:id/artifact serves an indexed artifact by exact rel_path or by path suffix', async () => {
  const abs = await fetch(`${base}/api/runs/${id}/artifact${q('/abs/run/plan-review.md')}`);
  assert.equal(abs.status, 200);
  assert.deepEqual(await abs.json(), { rel: 'plan-review.md', text: '# review\n' });
  const exact = await fetch(`${base}/api/runs/${id}/artifact${q('plan-review.md')}`);
  assert.equal(exact.status, 200);
  assert.deepEqual(await exact.json(), { rel: 'plan-review.md', text: '# review\n' });
  // Store-root-relative rows are read from the store root when the run dir has no such file.
  const shared = await fetch(`${base}/api/runs/${id}/artifact${q('/abs/store/plans/shared.md')}`);
  assert.equal(shared.status, 200);
  assert.deepEqual(await shared.json(), { rel: 'plans/shared.md', text: '# shared\n' });
});

test('a basename collision resolves by the longest SUFFIX, never by basename alone', async () => {
  const b = await fetch(`${base}/api/runs/${id}/artifact${q('/x/b/plan.md')}`);
  assert.deepEqual(await b.json(), { rel: 'b/plan.md', text: '# b\n' });
  // The run also indexes a BARE `plan.md`, so `/x/a/plan.md` ends with the suffix
  // of TWO rows (`/plan.md` and `/a/plan.md`): the longer one is the right file.
  const a = await fetch(`${base}/api/runs/${id}/artifact${q('/x/a/plan.md')}`);
  assert.deepEqual(await a.json(), { rel: 'a/plan.md', text: '# a\n' });
  const exactBare = await fetch(`${base}/api/runs/${id}/artifact${q('plan.md')}`);
  assert.deepEqual(await exactBare.json(), { rel: 'plan.md', text: '# bare\n' }, 'an EXACT rel_path still wins outright');
  // `plans/shared.md` is indexed, `shared.md` is not: a bare basename never
  // matches a nested row (the suffix must start at a '/').
  const bare = await fetch(`${base}/api/runs/${id}/artifact${q('shared.md')}`);
  assert.equal(bare.status, 404, 'a bare basename never matches a nested row');
});

test('un-indexed files, traversal and a stored `..` path all 404, for a project run and for a workspace run', async () => {
  for (const [run, runId] of [['a project run', id], ['a workspace run', wsId]]) {
    // A stored `..` path is refused even when the request matches it exactly or by suffix.
    for (const rel of ['state.json', '../../../etc/passwd', '../outside.md', '/x/../outside.md']) {
      const r = await fetch(`${base}/api/runs/${runId}/artifact${q(rel)}`);
      assert.equal(r.status, 404, `${run}: ${rel}`);
      assert.deepEqual(await r.json(), { error: 'artifact not found' }, `${run}: ${rel}`);
    }
  }
});

test('an unknown run id is a 404 that names the run, whatever its shape', async () => {
  for (const unknown of ['00000000', 'no-such-id', encodeURIComponent('../etc'), encodeURIComponent(`workspaces/${WS_KEY}`)]) {
    const r = await fetch(`${base}/api/runs/${unknown}/artifact${q('plan-review.md')}`);
    assert.equal(r.status, 404, unknown);
    assert.deepEqual(await r.json(), { error: 'pipeline not found' }, unknown);
  }
});

test('the id route is the only one: under a store key there is the run itself, no artifact', async () => {
  for (const [saved, runId, rel] of [
    [`/api/history/${key}/${id}`, id, 'plan-review.md'],
    [`/api/workspaces/${WS_KEY}/runs/${wsId}`, wsId, 'result.md'],
  ]) {
    const status = async (url) => { const r = await fetch(base + url); await r.arrayBuffer(); return r.status; };
    assert.equal(await status(saved), 200, saved);
    for (const rest of [`artifact${q(rel)}`, `artifact-raw/${rel}`]) {
      assert.equal(await status(`/api/runs/${runId}/${rest}`), 200, rest);
      assert.equal(await status(`${saved}/${rest}`), 404, `${saved}/${rest}`);
    }
  }
});

test('a saved workspace run is read by its id alone: by suffix, by exact path and from the workspace store folder', async () => {
  for (const [rel, body] of [
    ['/abs/ws/result.md', { rel: 'result.md', text: '# ws\n' }],
    ['result.md', { rel: 'result.md', text: '# ws\n' }],
    ['/abs/store/plans/ws-shared.md', { rel: 'plans/ws-shared.md', text: '# ws shared\n' }],
  ]) {
    const r = await fetch(`${base}/api/runs/${wsId}/artifact${q(rel)}`);
    assert.equal(r.status, 200, rel);
    assert.deepEqual(await r.json(), body, rel);
  }
});
