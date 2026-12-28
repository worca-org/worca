import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { writeStoreMeta, findPipelineRowById, persistPrState } from '../src/core/artifacts.mjs';
import { setExecEnvSetting } from '../src/core/settings.mjs';
import { updateBranchRecords } from '../src/core/checkout.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { g, GITCONFIG, world as makeWorld, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ENV_KEYS = ['WORCA_HOME', 'WORCA_MOCK', 'HOME', 'USERPROFILE', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'WORCA_RUN_ROOT'];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let root, mod, srv, base;
let conflict;

const post = async (path, rid, q, body = {}) => {
  const r = await fetch(`${base}/api/runs/${encodeURIComponent(rid)}/${path}?${new URLSearchParams(q)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const brOf = (id) => JSON.parse(findPipelineRowById(id).branch);

async function seedRun(w, branch = {}, state = {}) {
  const { id, key } = await seedPipeline(w.a, { title: 'My feature', prompt: 'Build the thing', status: 'done', ...state,
    branch: { source: 'dev', feature: 'feat', branchKept: true, ...branch } });
  writeStoreMeta(key, 'project', { key, name: 'a', path: w.a });
  return { id, key, w };
}

before(async () => {
  root = tmpDir('base-check-api-');
  await writeFile(join(root, 'gitconfig'), GITCONFIG);
  Object.assign(process.env, { WORCA_HOME: join(root, 'home'), WORCA_MOCK: '1', HOME: root, USERPROFILE: root,
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', WORCA_RUN_ROOT: 'legacy' });
  closeDbForTests();
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;

  const wc = makeWorld(root); commitOnFeat(wc, 'f.txt', 'feature\n'); teammatePush(wc, 'f.txt', 'upstream\n');
  conflict = await seedRun(wc);
});

after(async () => {
  await stopAndSettle(mod._testing.ctx.runs);
  if (srv) await new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); });
  closeDbForTests();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

test('a merged or closed PR is final: base-check, update-branch and resolve-* refuse it; the check on open skips it', async () => {
  for (const [state, code] of [['MERGED', 'PR_MERGED'], ['CLOSED', 'PR_CLOSED']]) {
    const wc = makeWorld(root); commitOnFeat(wc, 'f.txt', 'feature\n'); teammatePush(wc, 'f.txt', 'u\n');
    const s = await seedRun(wc);
    const head = g(wc.a, 'rev-parse', 'feat');
    persistPrState(s.id, { url: `https://github.com/o/r/pull/${state}${s.id.slice(-6)}`, number: 2, state });
    for (const path of ['base-check', 'update-branch', 'resolve-pipeline', 'resolve-terminal']) {
      const r = await post(path, s.id, { projectKey: s.key });
      assert.equal(r.status, 409, `${state} ${path}`); assert.equal(r.json.code, code, `${state} ${path}`);
    }
    const r = await post('base-check', s.id, { projectKey: s.key }, { auto: true });
    assert.equal(r.status, 200, 'the check on open answers without checking the shipped branch');
    assert.deepEqual(r.json.members, []);
    assert.equal(brOf(s.id).baseCheck, undefined, 'nothing was checked or recorded');
    assert.equal(brOf(s.id).baseResolve, undefined);
    assert.equal(g(wc.a, 'rev-parse', 'feat'), head, 'the branch did not move');
  }
});

test('simultaneous resolve-pipeline requests start exactly one run', async () => {
  const wc = makeWorld(root); commitOnFeat(wc, 'f.txt', 'feature\n'); teammatePush(wc, 'f.txt', 'u\n');
  const s = await seedRun(wc);
  const beforeIds = new Set(mod._testing.ctx.runs.keys());

  const replies = await Promise.all([
    post('resolve-pipeline', s.id, { projectKey: s.key }),
    post('resolve-pipeline', s.id, { projectKey: s.key }),
  ]);

  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const loser = replies.find((r) => r.status === 409);
  const winner = replies.find((r) => r.status === 200);
  assert.equal(loser.json.code, 'RESOLVING');
  const added = [...mod._testing.ctx.runs.entries()].filter(([runId]) => !beforeIds.has(runId));
  assert.equal(added.length, 1);
  assert.equal(added[0][0], winner.json.runId);
  assert.equal(brOf(s.id).baseResolve.runId, winner.json.runId);
  await stopAndSettle(mod._testing.ctx.runs, (e) => e === added[0][1]);
  updateBranchRecords(s.id, [s.key], (br) => { delete br.baseResolve; });
});

test('POST resolve-pipeline starts a mock run on the existing branch and marks the original', async (t) => {
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  await setExecEnvSetting('e2b');
  t.after(async () => { await setExecEnvSetting(null); delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; });
  const r = await post('resolve-pipeline', conflict.id, { projectKey: conflict.key });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const { runId } = r.json;
  const entry = mod._testing.ctx.runs.get(runId);
  const mark = brOf(conflict.id).baseResolve;
  assert.deepEqual([mark.via, mark.runId, mark.files], ['pipeline', runId, ['f.txt']]);
  assert.equal(entry.orch.execEnvKind, 'local', 'the agent merges the base: never in a cloud sandbox');
  assert.equal(entry.orch.opts.prAuto.open, 'none', 'a resolve run opens no pull request');
  const ownBranch = () => { const id = entry.orch.state.id; const row = id && findPipelineRowById(id); return row?.branch ? JSON.parse(row.branch) : null; };
  for (let i = 0; i < 200 && !ownBranch()?.worktreeDir; i++) await new Promise((res) => setTimeout(res, 50));
  const own = ownBranch();
  assert.deepEqual([own.feature, own.reusedExisting, own.mergeIn.ref], ['feat', true, 'origin/dev']);
  assert.deepEqual(own.resolves, { runId: conflict.id, member: conflict.key });
  await stopAndSettle(mod._testing.ctx.runs, (e) => e === entry);
  const after = brOf(conflict.id);
  assert.deepEqual([after.baseCheck.status, after.baseResolve.runId], ['conflicts', runId]);
  updateBranchRecords(conflict.id, [conflict.key], (b) => { delete b.baseResolve; });
});

