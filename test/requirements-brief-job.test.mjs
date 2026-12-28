import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { getBrief, setBriefSections } from '../src/core/requirements/store.mjs';
import { makeBrief } from '../src/core/requirements/brief-job.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
beforeEach(() => { delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; });

const scratch = [];
after(() => { for (const d of scratch) { try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch {} } });
const tmp = (prefix) => { const d = realpathSync(tmpDir(prefix)); scratch.push(d); return d; };

function repo(branch = 'main', { empty = false } = {}) {
  const dir = tmp('req-brief-repo-');
  const g = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  g('init', '-q', '-b', branch); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false');
  const commit = (file, msg = file) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), `${msg}\n${Math.random()}\n`);
    g('add', '.'); g('commit', '-q', '-m', msg);
    return g('rev-parse', 'HEAD');
  };
  if (!empty) commit('README.md', 'init');
  const originHead = (b = branch) => { g('update-ref', `refs/remotes/origin/${b}`, `refs/heads/${b}`); g('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${b}`); };
  return { dir, g, commit, originHead, sha: (ref = 'HEAD') => g('rev-parse', ref) };
}
const gitSha = (dir, ref) => spawnSync('git', ['rev-parse', ref], { cwd: dir, encoding: 'utf8' }).stdout.trim() || null;

let seq = 0;
const key = () => `shop-${String(++seq).padStart(8, '0')}`;
const project = (k, dir, name = 'Shop') => ({ key: k, name, path: dir, exists: true });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

function fakeRunner(replies) {
  const calls = [];
  const runClaudeImpl = async (opts) => {
    calls.push(opts);
    let reply = replies.shift();
    if (typeof reply === 'function') reply = await reply(opts);
    if (reply && reply.costFirst) {
      opts.onEvent?.({ type: 'result', raw: { type: 'result', total_cost_usd: reply.costFirst, result: '' }, costUsd: reply.costFirst });
      throw reply.error;
    }
    if (reply instanceof Error) throw reply;
    const text = typeof reply === 'string' ? reply : JSON.stringify(reply);
    opts.onEvent?.({ type: 'result', raw: { type: 'result', total_cost_usd: 0.1, result: text }, costUsd: 0.1 });
    return { text };
  };
  return { calls, runClaudeImpl };
}

function looks() {
  const lk = { opened: [], ws: [], closed: 0, lookDir: tmp('auto-look-') };
  const close = async () => { lk.closed += 1; };
  lk.openLook = async (dir, base, o = {}) => {
    lk.opened.push({ dir, base, ref: o.ref, signal: o.signal });
    return { cwd: lk.lookDir, commit: gitSha(dir, o.ref), close };
  };
  lk.openWorkspaceLook = async (members, base, o = {}) => {
    lk.ws.push({ members: members.map((m) => m.projectKey), refs: o.refs, signal: o.signal });
    const made = members.filter((m) => !lk.failKeys?.includes(m.projectKey));
    return { cwd: lk.lookDir, members: made.map((m) => m.projectKey), commits: Object.fromEntries(made.map((m) => [m.projectKey, gitSha(m.projectDir, o.refs[m.projectKey])])), close };
  };
  return lk;
}

const MODELS = [{ id: 'claude-sonnet-5', label: 'Sonnet 5' }, { id: 'claude-opus-5-5[1m]', label: 'Opus 5.5 (1M)' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }];
function deps({ runner = fakeRunner([]), lk = looks(), projects = [], ws = null, wsRow = null, ...extra } = {}) {
  return {
    runClaudeImpl: runner.runClaudeImpl, listModels: async () => MODELS,
    listProjects: async () => projects, workspaceTarget: async () => ws, readWorkspace: async () => wsRow,
    openLook: lk.openLook, openWorkspaceLook: lk.openWorkspaceLook,
    budget: () => ({ blocked: false, totalLimitUsd: null }), onChange: () => {},
    interviewSlot: () => ({}),
    userSignIn: () => false,
    ...extra,
  };
}

const goodReply = (lookDir, over = {}) => ({
  product: 'An online shop for home goods.',
  users: [{ name: 'Shopper', can: 'browses and orders.' }],
  terms: [{ term: 'Packed', meaning: 'in a box.' }],
  areas: [{ name: 'Orders', text: 'checkout; no cancel.', status: 'partly', files: [join(lookDir, 'src', 'orders.mjs')] }],
  files: [join(lookDir, 'README.md'), join(lookDir, 'src', 'orders.mjs')],
  ...over,
});

test('what a person wrote in the brief survives a refresh, also when it was written while the refresh ran or when the refresh fails', async () => {
  const r = repo();
  const lk = looks();
  const gate = deferred();
  const called = deferred();
  const runner = fakeRunner([
    goodReply(lk.lookDir),
    () => { called.resolve(); return gate.promise.then(() => goodReply(lk.lookDir, { product: 'Second product.', users: [{ name: 'Model', can: 'x' }], terms: [{ term: 'Model', meaning: 'y' }] })); },
    ...Array.from({ length: 6 }, () => new Error('the model did not answer')),
  ]);
  const k = key();
  const d = deps({ runner, lk, projects: [project(k, r.dir)] });
  await (await makeBrief('project', k, {}, d)).job;
  const first = getBrief('project', k);
  setBriefSections(first.id, { sections: { ...first.sections, users: [{ name: 'Owner', can: 'decides.' }] }, edited: { users: true } });

  const { job } = await makeBrief('project', k, {}, d);
  await called.promise;
  const now = getBrief('project', k);
  assert.equal(now.status, 'making');
  setBriefSections(now.id, { sections: { ...now.sections, terms: [{ term: 'Mine', meaning: 'kept.' }] }, edited: { users: true, terms: true } });
  gate.resolve();
  await job;

  const b = getBrief('project', k);
  assert.equal(b.status, 'ready');
  assert.equal(b.sections.product, 'Second product.');
  assert.deepEqual(b.sections.users, [{ name: 'Owner', can: 'decides.' }]);
  assert.deepEqual(b.sections.terms, [{ term: 'Mine', meaning: 'kept.' }]);
  assert.deepEqual(b.edited, { users: true, terms: true });

  await (await makeBrief('project', k, {}, d)).job;
  const failed = getBrief('project', k);
  assert.ok(failed.error);
  assert.deepEqual([failed.status, failed.sections, failed.edited, failed.madeAt], ['ready', b.sections, b.edited, b.madeAt], 'a refresh that fails leaves the brief that is there');
});

