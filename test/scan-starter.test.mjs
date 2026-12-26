import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { addWorkspaceMembers, createWorkspace, readWorkspace, rootsHash, workspaceKey } from '../src/core/workspaces.mjs';
import { listModels } from '../src/core/config.mjs';
import { projectKey } from '../src/core/store.mjs';
import { addGlobalModel } from '../src/core/settings.mjs';
import { CLAUDE_AUTH_ENV_FLAGS, CLAUDE_AUTH_ENV_KEYS, CLAUDE_SIGNED_OUT_MESSAGE, clearClaudeAuthCache } from '../src/core/preflight.mjs';

useTempHome(after);

const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
const PICK = { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' };
const CODEX_PICK = { engine: 'codex', scanModel: 'gpt-5.5', scanEffort: null, agentModel: null, agentEffort: null };
const prevEnv = {};
const made = [];
const repo = () => { const d = templateRepo('scan-start-repo', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } }); made.push(d); return d; };

let sandboxHome;
before(() => {
  sandboxHome = tmpDir('worca-cc-scanstart-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK', 'WORCA_IDENTITY_HEADER', 'WORCA_IDENTITY_TRUSTED_PROXIES']) prevEnv[k] = process.env[k];
  Object.assign(process.env, { HOME: sandboxHome, USERPROFILE: sandboxHome, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_MOCK: '1',
    WORCA_IDENTITY_HEADER: 'x-test-user', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1' });
});
let server = null;
after(async () => {
  if (server) {
    await stopAndSettle(server._testing.ctx.runs);
    await new Promise((r) => { server.server.close(r); server.server.closeAllConnections?.(); });
  }
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  for (const d of [sandboxHome, ...made]) rmSync(d, RM);
});

async function rig(answer = null, { mock = true } = {}) {
  const { createScanStarter } = await import('../src/core/workspace-map/start.mjs');
  const runs = new Map();
  const asked = [];
  const starter = createScanStarter({
    runs, listModels, mockMode: () => mock,
    startRun: async (a) => {
      asked.push(a);
      if (answer) return answer(a);
      const id = `run-${asked.length}`;
      runs.set(id, { id, kind: 'workspace-run', workspaceId: a.body.workspaceId, status: 'running', orch: { workflowId: a.body.workflowId } });
      return { status: 200, body: { runId: id } };
    },
  });
  return { starter, runs, asked };
}
const targetOf = (name, projectPaths, more = {}) => ({ id: workspaceKey({ name, projectPaths }), name, projectPaths, rescan: false, ...more });

test('a start hands the run its body, the target set and who asked, and answers what the run start answered', async () => {
  const { starter, asked } = await rig(() => ({ status: 409, body: { error: 'no', code: 'x' } }));
  const paths = ['/w/shop-web', '/w/shop-api'];
  const who = { any: 'thing' };
  const target = targetOf('Shop', paths, { models: PICK, engine: 'codex', allowUnguardedEngine: true });
  assert.deepEqual(await starter.start(target, { mock: true, starter: who }), { status: 409, body: { error: 'no', code: 'x' } });
  assert.equal(asked[0].starter, who, 'the very object, unread');
  assert.deepEqual(asked[0].workspaceScan, { id: target.id, name: 'Shop', projectPaths: paths, description: '', models: PICK });
  const { prompt, title, ...rest } = asked[0].body;
  assert.deepEqual(rest, { workspaceId: target.id, workflowId: 'wf_workspace_scan', guardrailsId: 'normal', noMemory: true, engine: 'codex', allowUnguardedEngine: true, mock: true });
  assert.match(prompt, /shop-web/);
  assert.match(title, /Shop/);

  await starter.start(targetOf('Shop', paths));
  assert.equal('mock' in asked[1].body, false, 'nobody asked for a mock run');
  assert.equal('allowUnguardedEngine' in asked[1].body, false, 'nor to run without the guardrails');
  assert.equal(asked[1].body.engine, 'claude');
  assert.equal(asked[1].starter, undefined);
});

test('two starts of one set in the same tick give one run, whatever the name and the order', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const { starter, asked } = await rig(async () => { await held; return { status: 200, body: { runId: 'r1' } }; });
  const first = starter.start(targetOf('One', ['/w/a', '/w/b']));
  const second = starter.start(targetOf('Two', ['/w/b', '/w/a']));
  const third = starter.start(targetOf('Three', ['/w/b', '/w/a'], { rescan: true }));
  const other = starter.start(targetOf('Other', ['/w/b', '/w/c']));
  assert.deepEqual(await second, { status: 409, body: { error: 'a scan of this project set is already running' } });
  assert.deepEqual(await third, { status: 409, body: { error: 'a live run exists for this workspace' } });
  release();
  assert.equal((await first).status, 200);
  assert.equal((await other).status, 200, 'another set is not held back');
  assert.equal(asked.length, 2);
  assert.equal((await starter.start(targetOf('One', ['/w/a', '/w/b']))).status, 200, 'the hold ends with the start (this one left no run)');
});

test('a workspace whose projects changed between two re-scans in the same tick is scanned once', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const { starter, asked } = await rig(async () => { await held; return { status: 200, body: { runId: 'r1' } }; });
  const ws = targetOf('Shop', ['/w/a', '/w/b'], { rescan: true });
  const first = starter.start(ws);
  const second = starter.start({ ...ws, projectPaths: ['/w/a', '/w/b', '/w/c'] });
  const other = starter.start(targetOf('Other', ['/w/d', '/w/e'], { rescan: true }));
  await new Promise((r) => setImmediate(r));
  assert.equal(asked.length, 2, 'the other workspace is not held back');
  release();
  assert.deepEqual([await first, await second, await other].map((r) => r.status), [200, 409, 200]);
  assert.equal((await starter.start(ws)).status, 200, 'the hold ends with the start');
});

test('the models of a scan come from the member its run uses, in whatever order the projects are given', async () => {
  const { createScanStarter } = await import('../src/core/workspace-map/start.mjs');
  const paths = ['/w/1/zeta', '/w/2/alpha', '/w/3/mid'];
  const ws = await createWorkspace({ name: 'Members', projectPaths: [repo(), repo()] });
  const asked = [];
  const starter = createScanStarter({ runs: new Map(), startRun: null, mockMode: () => true, listModels: async (dir) => { asked.push(dir); return listModels(); } });
  for (const order of [paths, [...paths].reverse(), ws.projectPaths, [...ws.projectPaths].reverse()]) await starter.scanModelsFor({ models: PICK }, order);
  assert.deepEqual(asked, ['/w/2/alpha', '/w/2/alpha', ws.projectPaths[0], ws.projectPaths[0]]);
});

test('a live run holds back a scan of the projects its workspace has now, not of those it was made with', async () => {
  const { starter, runs } = await rig();
  const [a, b, c] = [repo(), repo(), repo()];
  const ws = await createWorkspace({ name: 'Moved on', projectPaths: [a, b] });
  await addWorkspaceMembers(ws.id, [c]);
  runs.set('live', { kind: 'workspace-run', workspaceId: ws.id, status: 'running', orch: { workflowId: 'wf_default' } });
  assert.equal((await starter.start(targetOf('Now', [a, b, c]))).status, 409);
  assert.equal((await starter.start(targetOf('Before', [a, b]))).status, 200);
});

test('a start that throws lets the next one through', async () => {
  let boom = true;
  const { starter } = await rig(() => { if (boom) throw new Error('disk full'); return { status: 200, body: { runId: 'r1' } }; });
  await assert.rejects(starter.start(targetOf('One', ['/w/a', '/w/b'])), /disk full/);
  boom = false;
  assert.equal((await starter.start(targetOf('One', ['/w/a', '/w/b']))).status, 200);
});

test('which runs own a workspace: every active one, and a paused scan or re-synthesis', async () => {
  const { starter, runs } = await rig();
  const run = (status, workflowId) => ({ status, orch: { workflowId } });
  for (const [entry, owns] of [
    [run('running', 'wf_default'), true], [run('Running', undefined), true],
    [run('paused', 'wf_workspace_scan'), true], [run('paused', 'wf_workspace_resynth'), true],
    [run('paused', 'wf_default'), false], [run('paused', 'wf_memory_defrag'), false], [run('done', 'wf_workspace_scan'), false], [{}, false],
  ]) assert.equal(starter.ownsWorkspaceTarget(entry), owns, JSON.stringify(entry));

  const paths = ['/w/a', '/w/b'];
  const ask = async () => (await starter.start(targetOf('Mine', paths))).status;
  const held = (more) => { runs.clear(); runs.set('x', { kind: 'workspace-run', workspaceId: `wks-other-${rootsHash(paths)}`, ...run('paused', 'wf_workspace_scan'), ...more }); };
  held({}); assert.equal(await ask(), 409, 'the same set under another name');
  held({ status: 'done' }); assert.equal(await ask(), 200);
  held({ workspaceId: 'wks-other-00000000' }); assert.equal(await ask(), 200, 'another set');
  held({ kind: 'run' }); assert.equal(await ask(), 200, 'a run of a project');
  held({ workspaceId: targetOf('Mine', paths).id }); assert.equal((await starter.start({ ...targetOf('Mine', paths), projectPaths: ['/w/a', '/w/c'] })).status, 409, 'the same workspace, whose members changed since');
});

test('an automatic re-scan starts for nobody in particular and tags its run', async () => {
  const { starter, runs, asked } = await rig();
  const ws = await createWorkspace({ name: 'Auto', projectPaths: [repo(), repo()], scanModels: PICK });
  const out = await starter.autoRescan(ws, { workflowId: 'wf_workspace_resynth' });
  assert.deepEqual(out, { runId: 'run-1' });
  assert.equal(runs.get('run-1').autoRescan, true);
  assert.equal(asked[0].starter, undefined);
  assert.equal(asked[0].body.workflowId, 'wf_workspace_resynth');
  assert.equal('mock' in asked[0].body, false);
  assert.equal(asked[0].workspaceScan.models.scanModel, PICK.scanModel, 'the pick the workspace keeps');
  assert.deepEqual(await starter.autoRescan(ws), { skipped: 'a live run exists for this workspace' });
});

test('an automatic re-scan that does not start says why', async () => {
  const ws = await createWorkspace({ name: 'Auto no', projectPaths: [repo(), repo()], scanModels: PICK });
  const outOf = async (status, body) => (await rig(() => ({ status, body }))).starter.autoRescan(ws);
  assert.deepEqual(await outOf(409, { error: 'engine claude: no', code: 'engine-refused', overridable: true, engines: ['claude'] }),
    { skipped: 'engine claude: no', engineRefused: { overridable: true, engines: ['claude'] } });
  assert.deepEqual(await outOf(409, { error: 'engine claude: no', code: 'engine-refused' }), { skipped: 'engine claude: no', engineRefused: { overridable: false, engines: [] } });
  assert.deepEqual(await outOf(422, { error: 'a tag is missing' }), { skipped: 'a tag is missing' });
  assert.deepEqual(await outOf(503, null), { skipped: 'the re-scan could not start (HTTP 503)' });
  const { starter, asked } = await rig();
  const gone = await starter.autoRescan({ ...ws, projectPaths: ['/no/such/folder', ws.projectPaths[0]] });
  assert.match(gone.skipped, /^read-only workspace scan: \/no\/such\/folder does not exist/);
  assert.equal(asked.length, 0);
});

test('a workspace with no scan model asks for one, unless its first scan may take the default and keep it', async () => {
  const { starter, asked } = await rig();
  const bare = await createWorkspace({ name: 'Bare', projectPaths: [repo(), repo()] });
  assert.deepEqual(await starter.autoRescan(bare), { needsModel: true });
  assert.equal(asked.length, 0);
  assert.equal((await readWorkspace(bare.id)).scanModels ?? null, null, 'asking stores nothing');
  assert.deepEqual(await starter.autoRescan(bare, { seedPick: true }), { runId: 'run-1' });
  assert.equal((await readWorkspace(bare.id)).scanModels.scanModel, asked[0].workspaceScan.models.scanModel);

  const second = await rig();
  const gone = await createWorkspace({ name: 'Gone model', projectPaths: [repo(), repo()], scanModels: { ...PICK, scanModel: 'claude-gone-1' } });
  assert.deepEqual(await second.starter.autoRescan(gone, { seedPick: true }), { needsModel: true }, 'a pick somebody made is asked about, never replaced');
  assert.equal(second.asked.length, 0);
  assert.equal((await readWorkspace(gone.id)).scanModels.scanModel, 'claude-gone-1');
});

test('signed out of Claude: an automatic re-scan does not start, unless its model goes through its own endpoint', { skip: process.platform === 'win32' ? 'the stand-in claude is a shell script' : false }, async () => {
  const dir = tmpDir('scan-start-claude-');
  made.push(dir);
  const bin = join(dir, 'claude');
  writeFileSync(bin, '#!/bin/sh\necho \'{"loggedIn": false}\'\nexit 1\n');
  chmodSync(bin, 0o755);
  const keys = ['WORCA_CLAUDE_BIN', 'ORCH_CLAUDE_BIN', ...CLAUDE_AUTH_ENV_KEYS, ...CLAUDE_AUTH_ENV_FLAGS];
  const held = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.WORCA_CLAUDE_BIN = bin;
  clearClaudeAuthCache();
  try {
    await addGlobalModel({ id: 'claude-via-gateway', env: { ANTHROPIC_BASE_URL: 'https://gateway.example/v1' } });
    const { starter, asked } = await rig(null, { mock: false });
    const out = await createWorkspace({ name: 'Signed out', projectPaths: [repo(), repo()], scanModels: PICK });
    assert.deepEqual(await starter.autoRescan(out), { skipped: CLAUDE_SIGNED_OUT_MESSAGE });
    assert.equal(asked.length, 0);
    const routed = await createWorkspace({ name: 'Routed', projectPaths: [repo(), repo()], scanModels: { ...PICK, scanModel: 'claude-via-gateway', scanEffort: null } });
    assert.deepEqual(await starter.autoRescan(routed), { runId: 'run-1' });
    assert.deepEqual(await (await rig()).starter.autoRescan(out), { runId: 'run-1' }, 'a mock server asks nobody to sign in');
  } finally {
    for (const [k, v] of Object.entries(held)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    clearClaudeAuthCache();
  }
});

async function boot() {
  if (!server) {
    server = await import('../ui/server.mjs');
    await new Promise((r) => server.server.listen(0, '127.0.0.1', r));
  }
  const base = `http://127.0.0.1:${server.server.address().port}`;
  return { runs: server._testing.ctx.runs, testing: server._testing,
    post: (p, body, who) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(who ? { 'x-test-user': who } : {}) }, body: JSON.stringify(body) }) };
}

test('a scan is recorded under the person who asked; a re-scan the server starts itself is nobody\'s', { timeout: 60000 }, async () => {
  const { runs, testing, post } = await boot();
  const startOf = async (path, body, who) => {
    const res = await post(path, body, who);
    assert.equal(res.status, 200, await res.clone().text());
    const { runId } = await res.json();
    const entry = runs.get(runId);
    await stopAndSettle(runs, (e) => e.id === runId);
    return entry;
  };
  const first = await startOf('/api/workspaces/scan', { name: 'By Ana', projectPaths: [repo(), repo()], models: PICK }, 'ana');
  assert.equal(first.startedBy, 'ana');
  assert.equal(first.autoRescan, undefined);
  const ws = await createWorkspace({ name: 'By Bo', projectPaths: [repo(), repo()], scanModels: PICK });
  const again = await startOf(`/api/workspaces/${ws.id}/scan`, {}, 'bo');
  assert.equal(again.startedBy, 'bo');
  assert.equal(again.autoRescan, undefined, 'a scan a person started is not the server\'s to replace');
  const tagged = await startOf(`/api/workspaces/${ws.id}/scan`, { autoRescan: true }, 'bo');
  assert.equal(tagged.startedBy, 'bo');
  assert.equal(tagged.autoRescan, true, 'the next member change may replace it');
  const { runId } = await testing.startAutoRescan(ws);
  assert.equal(runs.get(runId).startedBy, 'local');
  await stopAndSettle(runs, (e) => e.id === runId);
});

test('a refused re-scan answers as the run start did, tagged automatic or not', async () => {
  const { runs, post } = await boot();
  const ws = await createWorkspace({ name: 'Refused', projectPaths: [repo(), repo()], scanModels: CODEX_PICK });
  const count = runs.size;
  for (const body of [{}, { autoRescan: true }]) {
    const res = await post(`/api/workspaces/${ws.id}/scan`, body);
    assert.equal(res.status, 409);
    const j = await res.json();
    assert.equal(j.code, 'engine-refused');
    assert.match(j.error, /^engine codex:/);
  }
  assert.equal(runs.size, count);
  assert.deepEqual((await readWorkspace(ws.id)).scanModels, CODEX_PICK, 'a start that failed keeps no consent');
});

test('the consent given with an automatic re-scan is kept on the workspace', { timeout: 60000 }, async () => {
  const { runs, post } = await boot();
  const ws = await createWorkspace({ name: 'Consent', projectPaths: [repo(), repo()], scanModels: CODEX_PICK });
  const res = await post(`/api/workspaces/${ws.id}/scan`, { autoRescan: true, allowUnguardedEngine: true });
  assert.equal(res.status, 200, await res.clone().text());
  const { runId } = await res.json();
  assert.equal(runs.get(runId).autoRescan, true);
  assert.deepEqual((await readWorkspace(ws.id)).scanModels, { ...CODEX_PICK, allowUnguardedEngine: true });
  await stopAndSettle(runs, (e) => e.id === runId);
});

test('the Mock switch of a scan reaches its run when the server itself is not in mock mode', { timeout: 60000 }, async () => {
  const { runs, testing } = await boot();
  const paths = [repo(), repo()];
  const res = { statusCode: 200, body: null, headersSent: false, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; this.headersSent = true; return this; } };
  delete process.env.WORCA_MOCK;
  try { await testing.scanRequest({ body: { mock: true }, headers: {} }, res, targetOf('Mocked', paths, { models: PICK })); } finally { process.env.WORCA_MOCK = '1'; }
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const entry = runs.get(res.body.runId);
  await stopAndSettle(runs, (e) => e.id === res.body.runId);
  assert.equal(entry.orch.claude.mock, true);
});

test('the Mock switch reaches an automatic re-scan a request starts', { timeout: 60000 }, async () => {
  const { runs, post } = await boot();
  const ws = await createWorkspace({ name: 'Mocked again', projectPaths: [repo(), repo()], scanModels: PICK });
  const key = process.env.ANTHROPIC_API_KEY;
  delete process.env.WORCA_MOCK;
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  let res;
  try { res = await post(`/api/workspaces/${ws.id}/scan`, { autoRescan: true, mock: true }); } finally {
    process.env.WORCA_MOCK = '1';
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key;
  }
  assert.equal(res.status, 200, await res.clone().text());
  const { runId } = await res.json();
  const entry = runs.get(runId);
  await stopAndSettle(runs, (e) => e.id === runId);
  assert.equal(entry.orch.claude.mock, true);
});

test('a paused scan resumes though the branch it started from is gone: it is read-only', async () => {
  const { post } = await boot();
  const { seedWorkspacePipeline } = await import('./helpers/db-seed.mjs');
  const origin = tmpDir('scan-start-origin-');
  made.push(origin);
  execFileSync('git', ['init', '-q', '--bare', origin]);
  const [a, b] = [repo(), repo()];
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: a });
  const ws = await createWorkspace({ name: 'Paused', projectPaths: [a, b], scanModels: PICK });
  const members = ws.projectPaths.map((d) => ({ projectKey: projectKey(d), projectDir: d, projectName: basename(d) }));
  const resumeOf = async (workflowId) => {
    const { id } = await seedWorkspacePipeline(a, ws.id, { status: 'paused', workspaceName: ws.name, projects: members, projectKeys: members.map((m) => m.projectKey),
      branches: { [projectKey(a)]: { source: 'gone', feature: 'worca-cc/x' } }, resumePoint: { version: 2, kind: 'boundary', workflowId } }, members);
    const res = await post('/api/resume', { pipelineId: id, baseCheck: true });
    return { status: res.status, ...(await res.json()) };
  };
  assert.equal((await resumeOf('wf_default')).code, 'base-missing', 'an ordinary run is asked about it');
  const scan = await resumeOf('wf_workspace_scan');
  assert.notEqual(scan.code, 'base-missing', JSON.stringify(scan));
});
