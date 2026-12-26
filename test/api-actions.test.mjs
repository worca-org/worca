import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { writeFile, rm, realpath } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const prev = { WORCA_HOME: process.env.WORCA_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const created = [];
let homeDir, srv, base, wsBase, ctx, repo, key, id, id2, id3, id4, SRV;
let factsWs, factsMs, factsRun;
const JSONH = { 'Content-Type': 'application/json' };
const NODE = `"${process.execPath}"`;
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

function freshRepo(prefix = 'worca-cc-apiact-') {
  const dir = templateRepo('apiact', { branch: 'main', user: true, files: { 'README.md': '# hi\n' }, prefix });
  created.push(dir);
  return dir;
}

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const put = (p, body) => fetch(`${base}${p}`, { method: 'PUT', headers: JSONH, body: JSON.stringify(body) });
const getJson = async (p) => (await fetch(`${base}${p}`)).json();
let RUN;
async function seed(feature) {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  git(repo, ['branch', feature]);
  const s = await seedPipeline(repo, { status: 'done',
    branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`)
    .run(join(worcaHome(), 'runs', s.id, 'repos', s.key), s.id);
  return s;
}
async function workspaceRun(name) {
  const { createWorkspace, workspaceMembers } = await import('../src/core/workspaces.mjs');
  const { addProject, worcaHome } = await import('../src/core/projects.mjs');
  const { seedPipelineRow } = await import('./helpers/db-seed.mjs');
  const a = await freshRepo('worca-cc-apiact-wa-');
  const b = await freshRepo('worca-cc-apiact-wb-');
  for (const d of [a, b]) await addProject({ name: basename(d), path: d });
  const ws = await createWorkspace({ name, projectPaths: [a, b] });
  const members = await workspaceMembers(ws.id);
  const wsId = randomUUID().slice(0, 8);
  const branches = {};
  for (const [i, m] of members.entries()) {
    const feature = `worca-cc/ws${i}`;
    git(m.projectDir, ['switch', '-q', '-c', feature]);
    git(m.projectDir, ['commit', '-q', '--allow-empty', '-m', 'work']);
    git(m.projectDir, ['switch', '-q', 'main']);
    branches[m.projectKey] = { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true,
      worktreeDir: join(worcaHome(), 'runs', wsId, 'repos', m.projectKey) };
  }
  seedPipelineRow({ id: wsId, projectKey: members[0].projectKey, workspaceKey: ws.id, target: 'workspace', status: 'done',
    workspaceMeta: { runRootMode: 'detached', projects: members.map((m) => ({ projectKey: m.projectKey, projectDir: m.projectDir, projectName: m.name })), branches } });
  return { ws, members, wsId, scope: `workspaceId=${ws.id}` };
}
const configure = (setup) => put(`/api/projects/${key}/actions`, { setup, actions: [RUN] });

function openWs(query = '') {
  const ws = new WebSocket(`${wsBase}${query}`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const msgs = [];
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  const opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  return { ws, msgs, opened };
}
async function waitFor(pred, timeoutMs = 20000) {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

before(async () => {
  homeDir = tmpDir('worca-cc-apiact-home-');
  process.env.WORCA_HOME = homeDir;
  // Why: With WORCA_HOME alone, these tests would read the developer's real settings.json.
  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;
  _resetForTests();
  SRV = join(homeDir, 'srv.mjs');
  await writeFile(SRV, `import http from 'node:http';
http.createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '127.0.0.1');
console.log('listening on ' + process.env.PORT);
`);
  RUN = { id: 'run', label: 'Run', kind: 'service', cmd: `${NODE} "${SRV}"`,
    env: [{ name: 'PORT', type: 'port', value: 'auto' }], openUrl: 'http://localhost:{PORT}', ready: { kind: 'port' } };

  const { addProject } = await import('../src/core/projects.mjs');
  repo = await realpath(await freshRepo());
  await addProject({ name: basename(repo), path: repo });
  ({ id, key } = await seed('worca-cc/x'));
  ({ id: id2 } = await seed('worca-cc/x2'));
  ({ id: id3 } = await seed('worca-cc/x3'));
  ({ id: id4 } = await seed('worca-cc/x4'));

  const mod = await import('../ui/server.mjs');
  srv = mod.server;
  ({ ctx } = mod._testing);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}/ws`;
  assert.equal((await configure(`${NODE} -e "console.log('installing')"`)).status, 200);
});

after(async () => {
  delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  if (base) {
    for (const s of await getJson('/api/actions/running').catch(() => [])) {
      await post(`/api/actions/instances/${encodeURIComponent(s.instanceId)}/stop`, {}).catch(() => {});
    }
  }
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await Promise.all([homeDir, ...created].filter(Boolean).map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
});

test('GET /api/runs/:id/actions shows not-checked-out with copy command', async () => {
  const r = await getJson(`/api/runs/${id}/actions?projectKey=${key}`);
  assert.equal(r.enabled, true);
  assert.equal(r.members[0].state, 'not-checked-out');
  assert.equal(r.members[0].copyCommand, `cd "${repo}"\ngit switch worca-cc/x`);
});

test('checkout runs setup once and streams action-* frames with replay', async () => {
  const { ws, msgs, opened } = openWs(); await opened;
  const res = await post(`/api/runs/${id}/checkout?projectKey=${key}`, {});
  assert.equal(res.status, 200);
  await waitFor(() => msgs.some((m) => m.type === 'actions-changed'));
  await waitFor(() => msgs.some((m) => m.type === 'action-status' && m.snapshot.actionId === '__setup' && m.snapshot.status === 'exited'));
  await waitFor(() => msgs.some((m) => m.type === 'actions-changed' && m.action === 'setup-done'));
  const model = await getJson(`/api/runs/${id}/actions?projectKey=${key}`);
  assert.equal(model.members[0].checkout.setup.status, 'ok');
  assert.equal(model.members[0].setupQueued, false, 'the frame comes after the setup job is gone');
  assert.equal(model.members[0].state, 'checked-out');
  const before = msgs.filter((m) => m.type === 'action-status' && m.snapshot.actionId === '__setup').length;
  assert.equal((await post(`/api/runs/${id}/checkout?projectKey=${key}`, {})).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(msgs.filter((m) => m.type === 'action-status' && m.snapshot.actionId === '__setup').length, before);
  const setupId = `act:${id}:${key}:__setup`;
  const again = openWs(); await again.opened;
  again.ws.send(JSON.stringify({ type: 'subscribe', instanceId: setupId }));
  await waitFor(() => again.msgs.some((m) => m.type === 'action-line' && m.instanceId === setupId));
  const third = openWs(`?instanceId=${encodeURIComponent(setupId)}`); await third.opened;
  await waitFor(() => third.msgs.some((m) => m.type === 'action-line' && m.instanceId === setupId && /installing/.test(m.text)));
  ws.close(); again.ws.close(); third.ws.close();
});

test('service starts on an allocated port, appears in /api/actions/running, stops', async () => {
  const s = await (await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, {})).json();
  assert.ok(s.ports.PORT >= 4400 && s.ports.PORT <= 4499);
  await waitFor(async () => (await getJson('/api/actions/running')).some((x) => x.instanceId === s.instanceId && x.status === 'ready'));
  const setupAgain = await post(`/api/runs/${id}/setup?projectKey=${key}`, {});
  assert.equal(setupAgain.status, 409);
  assert.equal((await setupAgain.json()).code, 'SERVICES_RUNNING');
  assert.equal((await post(`/api/runs/${id}/actions/run/stop?projectKey=${key}`, {})).status, 200);
  assert.equal((await getJson('/api/actions/running')).some((x) => x.instanceId === s.instanceId), false);
});

test('raw command bodies are rejected', async () => {
  const r = await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, { cmd: 'rm -rf /' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, 'RAW_COMMAND');
});

test('agent isolation: a loopback caller cannot start actions or set the actions settings (D4)', async () => {
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(homeDir, 'agent');
  try {
    const r = await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, {});
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, 'AGENT_CALLER_BLOCKED');
    const p = await put(`/api/projects/${key}/actions`, { setup: 'true', actions: [] });
    assert.equal(p.status, 403);
    assert.equal((await p.json()).code, 'AGENT_CALLER_BLOCKED');
    const s = await post('/api/settings', { actions: { editor: '/tmp/x.sh' } });
    assert.equal(s.status, 403);
    assert.equal((await s.json()).code, 'AGENT_CALLER_BLOCKED');
    assert.equal((await post('/api/settings', { schedule: {} })).status, 403);
    const t = await post('/api/actions/launchers/try', { kind: 'editor', line: 'true' });
    assert.equal(t.status, 403, 'Try runs a command line: the same guard as saving one');
    assert.equal((await t.json()).code, 'AGENT_CALLER_BLOCKED');
  } finally {
    delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  }
  assert.equal((await getJson('/api/settings')).actions.editor, '');
  assert.equal((await getJson(`/api/projects/${key}/actions`)).config.actions[0].id, 'run');
});

test('running rows carry histKey; a service stops by instance id without a run scope (D28)', async () => {
  const s = await (await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, {})).json();
  const rows = await getJson('/api/actions/running');
  const row = rows.find((x) => x.instanceId === s.instanceId);
  assert.equal(row.histKey, key);
  assert.equal(row.workspaceId, null);
  const r = await post(`/api/actions/instances/${encodeURIComponent(s.instanceId)}/stop`, {});
  assert.equal(r.status, 200);
  assert.equal((await post(`/api/actions/instances/${encodeURIComponent('act:nope:x:y')}/stop`, {})).status, 404);
  assert.equal((await post(`/api/actions/instances/${encodeURIComponent(s.instanceId)}/stop`, { cmd: 'x' })).status, 400);
});

test('action entries never appear as live runs', async () => {
  const s = await (await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, {})).json();
  assert.ok(s.instanceId);
  const { ws, msgs, opened } = openWs(); await opened;
  await waitFor(() => msgs.some((m) => m.type === 'hello'));
  assert.equal(msgs.find((m) => m.type === 'hello').runs.some((r) => String(r.runId).startsWith('act:')), false);
  ws.close();
});

test('discard stops services first then removes the worktree', async () => {
  await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, {});
  const { ws, msgs, opened } = openWs(); await opened;
  const r = await fetch(`${base}/api/runs/${id}/checkout?projectKey=${key}`, { method: 'DELETE', headers: JSONH, body: '{}' });
  assert.equal(r.status, 200);
  await waitFor(() => msgs.some((m) => m.type === 'actions-changed' && m.action === 'checkout'));
  ws.close();
  assert.equal((await getJson('/api/actions/running')).length, 0);
  assert.equal((await getJson(`/api/runs/${id}/actions?projectKey=${key}`)).members[0].state, 'not-checked-out');
});

test('a run that reads done while its worktree is still being saved cannot be checked out yet', async () => {
  const { ctx } = (await import('../ui/server.mjs'))._testing;
  const run = await seed('worca-cc/ending');
  ctx.runs.set('ending', { id: 'ending', pipelineId: run.id, status: 'done', events: [], settled: false });
  try {
    const r = await post(`/api/runs/${run.id}/checkout?projectKey=${key}`, {});
    assert.deepEqual([r.status, (await r.json()).code], [409, 'NOT_FINISHED']);
  } finally { ctx.runs.delete('ending'); }
});

test('a run whose service or terminal belongs to another Worca on this home is in use, so its checkout is not released', async () => {
  const { ctx } = (await import('../ui/server.mjs'))._testing;
  const files = [ctx.actionsPidFileNow(), ctx.terminalPidFileNow()];
  try {
    for (const [i, file] of files.entries()) {
      mkdirSync(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify([{ pid: 1, ownerPid: process.ppid, instanceId: `act:run-of-another-${i}:${key}:run` }]));
    }
    assert.deepEqual([...ctx.busyActionRunIds()].filter((x) => x.startsWith('run-of-another')), ['run-of-another-0', 'run-of-another-1']);
  } finally { for (const file of files) await rm(file, { force: true }); }
});

test('PUT /api/projects/:key/actions validates and stores; a javascript: open link is refused', async () => {
  const bad = await put(`/api/projects/${key}/actions`, { actions: [{ id: 'x', kind: 'daemon', cmd: 'a' }] });
  assert.equal(bad.status, 400);
  const xss = await put(`/api/projects/${key}/actions`, { actions: [{ id: 'x', kind: 'task', cmd: 'a', openUrl: 'javascript:alert(1)' }] });
  assert.equal(xss.status, 400);
  assert.equal((await xss.json()).field, 'actions[0].openUrl');
  const ok = await put(`/api/projects/${key}/actions`, { setup: 'true', actions: [] });
  assert.equal(ok.status, 200);
  assert.deepEqual((await getJson(`/api/projects/${key}/actions`)).config.actions, []);
});

test('start while setup is still running is queued (202) and runs after setup (D25)', async () => {
  await configure(`${NODE} -e "setTimeout(() => {}, 800)"`);
  await post(`/api/runs/${id2}/checkout?projectKey=${key}`, {});
  const r = await post(`/api/runs/${id2}/actions/run/start?projectKey=${key}`, {});
  assert.equal(r.status, 202);
  const { queued, instanceId } = await r.json();
  assert.equal(queued, true);
  await waitFor(async () => (await getJson('/api/actions/running')).some((x) => x.instanceId === instanceId));
  const model = await getJson(`/api/runs/${id2}/actions?projectKey=${key}`);
  assert.equal(model.members[0].checkout.setup.status, 'ok');
  await post(`/api/runs/${id2}/actions/run/stop?projectKey=${key}`, {});
});

test('setup failure blocks start with 409 SETUP_FAILED; POST /setup re-runs it, its frames numbered on, or the page would drop them', async () => {
  const { ws, msgs, opened } = openWs(); await opened;
  await configure(`${NODE} -e "process.exit(3)"`);
  await post(`/api/runs/${id3}/checkout?projectKey=${key}`, {});
  await waitFor(async () => (await getJson(`/api/runs/${id3}/actions?projectKey=${key}`)).members[0].checkout?.setup?.status === 'failed');
  const r = await post(`/api/runs/${id3}/actions/run/start?projectKey=${key}`, {});
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'SETUP_FAILED');
  assert.equal((await post(`/api/runs/${id3}/setup?projectKey=${key}`, {})).status, 202);
  await waitFor(async () => (await getJson(`/api/runs/${id3}/actions?projectKey=${key}`)).members[0].setupQueued === false);
  const frames = () => msgs.filter((m) => m.instanceId === `act:${id3}:${key}:__setup`);
  await waitFor(() => frames().filter((m) => m.snapshot?.status === 'exited').length === 2);
  assert.ok(frames().every((m, i, all) => i === 0 || m.seq > all[i - 1].seq), `${frames().map((m) => m.seq)}`);
  ws.close();
});

test('a queued start whose setup fails sends a snapshot-less action-status with the reason', async () => {
  await configure(`${NODE} -e "setTimeout(() => process.exit(3), 400)"`);
  const { ws, msgs, opened } = openWs(); await opened;
  await post(`/api/runs/${id4}/checkout?projectKey=${key}`, {});
  const r = await post(`/api/runs/${id4}/actions/run/start?projectKey=${key}`, {});
  assert.equal(r.status, 202);
  const { instanceId } = await r.json();
  ws.send(JSON.stringify({ type: 'subscribe', instanceId }));
  const frame = await waitFor(() => msgs.find((m) => m.type === 'action-status' && m.instanceId === instanceId));
  assert.equal(frame.snapshot, null);
  assert.match(frame.error, /^Not started: the setup command did not finish/);
  ws.close();
});

test('a stack step on a member whose setup is pending runs that setup first (D29)', async () => {
  const { setSetupState } = await import('../src/core/checkout.mjs');
  const { ws, members, wsId, scope } = await workspaceRun('Actions WS');
  const pk = members[0].projectKey;
  const setupSrc = join(homeDir, 'ws-setup.mjs');
  await writeFile(setupSrc, `setTimeout(() => console.log('installed'), 300);\n`);
  for (const m of members) {
    const r = await put(`/api/projects/${m.projectKey}/actions`, { setup: `${NODE} "${setupSrc}"`, actions: [RUN] });
    assert.equal(r.status, 200);
  }
  const st = await put(`/api/workspaces/${ws.id}/actions`, { stacks: [{ id: 'dev', label: 'Dev', kind: 'service', steps: [{ member: pk, action: 'run', env: [] }] }] });
  assert.equal(st.status, 200);
  const wsModel = await getJson(`/api/workspaces/${ws.id}/actions`);
  assert.equal(wsModel.stacks[0].id, 'dev');
  assert.ok(wsModel.members.every((m) => typeof m.alias === 'string'));

  assert.equal((await post(`/api/runs/${wsId}/checkout?${scope}`, {})).status, 200);
  await waitFor(async () => (await getJson(`/api/runs/${wsId}/actions?${scope}`)).members.every((m) => m.checkout?.setup?.status === 'ok'));
  setSetupState(wsId, pk, { status: 'pending' });

  const r = await post(`/api/runs/${wsId}/stacks/dev/start?${scope}`, {});
  assert.equal(r.status, 200);
  await waitFor(async () => (await getJson(`/api/runs/${wsId}/actions?${scope}`)).stackStates.some((s) => s.stackId === 'dev' && s.status === 'running'));
  const model = await getJson(`/api/runs/${wsId}/actions?${scope}`);
  assert.equal(model.members.find((m) => m.projectKey === pk).checkout.setup.status, 'ok');
  const setupInst = model.instances.find((x) => x.member === pk && x.actionId === '__setup');
  const runInst = model.instances.find((x) => x.member === pk && x.actionId === 'run');
  assert.ok(setupInst.endedAt <= runInst.startedAt, 'setup ended before the step started');
  assert.equal((await post(`/api/runs/${wsId}/stacks/dev/stop?${scope}`, {})).status, 200);
  assert.equal((await getJson('/api/actions/running')).some((x) => x.runId === wsId), false);
  assert.equal((await fetch(`${base}/api/runs/${wsId}/checkout?${scope}`, { method: 'DELETE', headers: JSONH, body: '{}' })).status, 200);
});

test('a discard while a stack is starting ends the stack: its next step does not start in the discarded project', { skip: process.platform === 'win32' && 'no SIGTERM there' }, async () => {
  const { ws, members, wsId, scope } = await workspaceRun('Discard WS');
  const [first, second] = members.map((m) => m.projectKey);
  const asked = join(homeDir, 'asked-to-stop');
  const service = async (name, text, code) => {
    await writeFile(join(homeDir, `${name}.mjs`), `import { existsSync, writeFileSync } from 'node:fs';\nconst asked = ${JSON.stringify(asked)};\n${code}`);
    return { id: name, label: name, kind: 'service', cmd: `${NODE} "${join(homeDir, `${name}.mjs`)}"`, ready: { kind: 'output', text } };
  };
  const slow = await service('slow', 'up', "setInterval(() => { if (existsSync(asked)) console.log('up'); }, 20);");
  const held = await service('held', 'on', "process.on('SIGTERM', () => { writeFileSync(asked, ''); setTimeout(() => process.exit(), 250); }); setInterval(() => {}, 1000); console.log('on');");
  await put(`/api/projects/${first}/actions`, { setup: '', actions: [slow] });
  await put(`/api/projects/${second}/actions`, { setup: '', actions: [held, RUN] });
  await put(`/api/workspaces/${ws.id}/actions`, { stacks: [{ id: 'dev', label: 'Dev', kind: 'service', steps: [{ member: first, action: 'slow', env: [] }, { member: second, action: 'run', env: [] }] }] });
  const model = () => getJson(`/api/runs/${wsId}/actions?${scope}`);
  const statusOf = async (action) => (await model()).instances.find((x) => x.actionId === action)?.status;
  await post(`/api/runs/${wsId}/checkout?${scope}`, {});
  await waitFor(async () => (await model()).members.every((m) => m.checkout?.setup?.status === 'none' && !m.setupQueued));
  await post(`/api/runs/${wsId}/actions/held/start?${scope}`, { member: second });
  await waitFor(async () => await statusOf('held') === 'ready');
  await post(`/api/runs/${wsId}/stacks/dev/start?${scope}`, {});
  await waitFor(async () => await statusOf('slow') === 'running');
  assert.equal((await fetch(`${base}/api/runs/${wsId}/checkout?${scope}`, { method: 'DELETE', headers: JSONH, body: JSON.stringify({ members: [second], force: true }) })).status, 200);
  await waitFor(async () => await statusOf('slow') === 'stopped' || await statusOf('run'));
  assert.deepEqual([await statusOf('run'), (await model()).members.find((m) => m.projectKey === second).checkout], [undefined, null]);
});

async function factsWorld() {
  if (factsRun) return;
  const { createWorkspace, workspaceMembers } = await import('../src/core/workspaces.mjs');
  const { addProject } = await import('../src/core/projects.mjs');
  const { seedWorkspacePipeline } = await import('./helpers/db-seed.mjs');
  const a = await freshRepo('worca-cc-apiact-fa-');
  const b = await freshRepo('worca-cc-apiact-fb-');
  for (const d of [a, b]) await addProject({ name: basename(d), path: d });
  factsWs = await createWorkspace({ name: 'Facts WS', projectPaths: [a, b] });
  factsMs = await workspaceMembers(factsWs.id);
  const branches = {};
  for (const [i, m] of factsMs.entries()) { git(m.projectDir, ['branch', `worca-cc/f${i}`]); branches[m.projectKey] = { source: 'main', feature: `worca-cc/f${i}`, runRootMode: 'detached', worktreeRemoved: true, branchKept: true }; }
  const projects = factsMs.map((m) => ({ projectKey: m.projectKey, projectDir: m.projectDir, projectName: m.name }));
  factsRun = await seedWorkspacePipeline(factsMs[0].projectDir, factsWs.id, { title: 'facts', status: 'done',
    projects, projectKeys: factsMs.map((m) => m.projectKey), branches, branch: {} }, projects);
  const sum = (n, add) => ({ filesNew: n, filesChanged: 0, filesDeleted: 0, linesAdded: add, linesRemoved: 0 });
  await writeFile(join(factsRun.dir, 'results.json'), JSON.stringify({ summary: sum(3, 30),
    perProject: { [factsMs[0].projectKey]: { summary: sum(3, 30) }, [factsMs[1].projectKey]: { summary: sum(0, 0) } } }));
}

test('GET /actions carries per-member change facts and a totals object', async () => {
  await factsWorld();
  const r = await getJson(`/api/runs/${factsRun.id}/actions?workspaceId=${factsWs.id}`);
  const byKey = Object.fromEntries(r.members.map((m) => [m.projectKey, m]));
  assert.equal(byKey[factsMs[0].projectKey].affected, true);
  assert.equal(byKey[factsMs[0].projectKey].files, 3);
  assert.equal(byKey[factsMs[0].projectKey].added, 30);
  assert.equal(byKey[factsMs[1].projectKey].affected, false, 'an all-zero frozen summary proves unchanged');
  assert.deepEqual(r.totals, { members: 2, changed: 1, files: 3, added: 30, removed: 0 });
});

test('GET /actions totals: a count no changed member carries is null, not 0', async () => {
  const { seedWorkspacePipeline } = await import('./helpers/db-seed.mjs');
  const branches = Object.fromEntries(factsMs.map((m, i) => [m.projectKey, { source: 'main', feature: `worca-cc/f${i}` }]));
  const projects = factsMs.map((m) => ({ projectKey: m.projectKey, projectDir: m.projectDir, projectName: m.name }));
  const going = await seedWorkspacePipeline(factsMs[0].projectDir, factsWs.id, { title: 'going', status: 'running',
    projects, projectKeys: factsMs.map((m) => m.projectKey), branches, branch: {} }, projects);
  const r = await getJson(`/api/runs/${going.id}/actions?workspaceId=${factsWs.id}`);
  assert.deepEqual(r.totals, { members: 2, changed: 2, files: null, added: null, removed: null });
  const refused = await post(`/api/runs/${going.id}/checkout?workspaceId=${factsWs.id}`, { members: [factsMs[1].projectKey] });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, 'NOT_FINISHED');
});

test('checkout refuses a member the run did not change (409), and an all-members call checks out only the changed ones', async () => {
  const scope = `workspaceId=${factsWs.id}`;
  const refused = await post(`/api/runs/${factsRun.id}/checkout?${scope}`, { members: [factsMs[1].projectKey] });
  assert.equal(refused.status, 409);
  const body = await refused.json();
  assert.equal(body.code, 'NOT_AFFECTED');
  assert.equal(body.error, 'No changes in this project');
  assert.deepEqual(body.members, [factsMs[1].projectKey]);
  assert.equal((await post(`/api/runs/${factsRun.id}/checkout?${scope}`, { members: [factsMs[0].projectKey] })).status, 200);
  await fetch(`${base}/api/runs/${factsRun.id}/checkout?${scope}`, { method: 'DELETE', headers: JSONH, body: JSON.stringify({ force: true }) });
  const all = await post(`/api/runs/${factsRun.id}/checkout?${scope}`, {});
  assert.equal(all.status, 200);
  assert.deepEqual((await all.json()).members.map((m) => m.projectKey), [factsMs[0].projectKey]);
  const after = await getJson(`/api/runs/${factsRun.id}/actions?${scope}`);
  assert.equal(after.members.find((m) => m.projectKey === factsMs[1].projectKey).checkout, null, 'no empty worktree for the unchanged one');
  await fetch(`${base}/api/runs/${factsRun.id}/checkout?${scope}`, { method: 'DELETE', headers: JSONH, body: JSON.stringify({ force: true }) });
});

test('checkout with no members on a workspace run that changed nothing: 409 NOT_AFFECTED, no worktrees', async () => {
  const { seedWorkspacePipeline } = await import('./helpers/db-seed.mjs');
  const branches = Object.fromEntries(factsMs.map((m, i) => [m.projectKey, { source: 'main', feature: `worca-cc/f${i}`, runRootMode: 'detached', worktreeRemoved: true, branchKept: true }]));
  const projects = factsMs.map((m) => ({ projectKey: m.projectKey, projectDir: m.projectDir, projectName: m.name }));
  const idle = await seedWorkspacePipeline(factsMs[0].projectDir, factsWs.id, { title: 'idle', status: 'done',
    projects, projectKeys: factsMs.map((m) => m.projectKey), branches, branch: {} }, projects);
  const zero = { summary: { filesNew: 0, filesChanged: 0, filesDeleted: 0, linesAdded: 0, linesRemoved: 0 } };
  await writeFile(join(idle.dir, 'results.json'), JSON.stringify({ summary: zero.summary,
    perProject: Object.fromEntries(factsMs.map((m) => [m.projectKey, zero])) }));
  const r = await post(`/api/runs/${idle.id}/checkout?workspaceId=${factsWs.id}`, {});
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.equal(body.code, 'NOT_AFFECTED');
  assert.equal(body.error, 'No project changed in this run');
  const model = await getJson(`/api/runs/${idle.id}/actions?workspaceId=${factsWs.id}`);
  assert.ok(model.members.every((m) => m.checkout === null));
});

test('a stack step on a member the run did not change checks it out itself, so the 409 guard is not a dead end', async () => {
  const scope = `workspaceId=${factsWs.id}`;
  const cold = factsMs[1].projectKey;
  assert.equal((await put(`/api/projects/${cold}/actions`, { setup: '', actions: [RUN] })).status, 200);
  assert.equal((await put(`/api/workspaces/${factsWs.id}/actions`,
    { stacks: [{ id: 'cold', label: 'Cold', kind: 'service', steps: [{ member: cold, action: 'run', env: [] }] }] })).status, 200);
  const before = await getJson(`/api/runs/${factsRun.id}/actions?${scope}`);
  assert.equal(before.members.find((m) => m.projectKey === cold).checkout, null, 'it starts out not checked out');
  assert.equal((await post(`/api/runs/${factsRun.id}/checkout?${scope}`, { members: [cold] })).status, 409);

  assert.equal((await post(`/api/runs/${factsRun.id}/stacks/cold/start?${scope}`, {})).status, 200);
  // Why: The stack can read running before the checkout record lands: wait for both, or this test flakes.
  const model = await waitFor(async () => {
    const m = await getJson(`/api/runs/${factsRun.id}/actions?${scope}`);
    const s = m.stackStates.find((x) => x.stackId === 'cold');
    if (!s || s.status === 'starting') return null;
    return s.error || m.members.find((x) => x.projectKey === cold)?.checkout?.worktreeDir ? m : null;
  });
  const state = model.stackStates.find((x) => x.stackId === 'cold');
  assert.equal(state.error, null, 'not "<name> is not checked out"');
  assert.equal(state.status, 'running');
  const rec = model.members.find((m) => m.projectKey === cold);
  assert.ok(rec.checkout?.worktreeDir, 'stack start checked the unchanged member out');
  assert.equal(rec.affected, false, 'and it is still reported as unchanged');
  assert.ok(model.instances.some((x) => x.member === cold && x.actionId === 'run'), 'its step really started');
  assert.equal((await post(`/api/runs/${factsRun.id}/stacks/cold/stop?${scope}`, {})).status, 200);
  await fetch(`${base}/api/runs/${factsRun.id}/checkout?${scope}`, { method: 'DELETE', headers: JSONH, body: JSON.stringify({ force: true }) });
});

async function heldStack(t) {
  await factsWorld();
  const scope = `workspaceId=${factsWs.id}`; const member = factsMs[0].projectKey; const ids = ['one', 'two', 'three'];
  assert.equal((await put(`/api/projects/${member}/actions`, { setup: '', actions: ids.map((x) => ({ ...RUN, id: x, label: x })) })).status, 200);
  assert.equal((await put(`/api/workspaces/${factsWs.id}/actions`,
    { stacks: [{ id: 'held', label: 'Held', kind: 'service', steps: ids.map((action) => ({ member, action, env: [] })) }] })).status, 200);
  assert.equal((await post(`/api/runs/${factsRun.id}/checkout?${scope}`, { members: [member] })).status, 200);
  const model = () => getJson(`/api/runs/${factsRun.id}/actions?${scope}`);
  await waitFor(async () => { const m = (await model()).members.find((x) => x.projectKey === member); return m.checkout?.setup?.status === 'none' && !m.setupQueued; });
  t.after(() => fetch(`${base}/api/runs/${factsRun.id}/checkout?${scope}`, { method: 'DELETE', headers: JSONH, body: JSON.stringify({ force: true }) }));
  const held = { started: [], waits: [], onStop: async () => {}, turn: () => new Promise((r) => setImmediate(r)),
    ask: async (verb) => assert.equal((await post(`/api/runs/${factsRun.id}/stacks/held/${verb}?${scope}`, {})).status, 200, verb),
    state: async () => (await model()).stackStates.find((s) => s.stackId === 'held') };
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(ctx.actions, 'start', async ({ action }) => { held.started.push(action.id); return { instanceId: action.id }; });
  t.mock.method(ctx.actions, 'waitFor', () => new Promise((end) => { held.waits.push((status) => end({ status })); }));
  t.mock.method(ctx.actions, 'stop', (x) => held.onStop(x));
  return held;
}

test('Stop while a stack is starting never starts its next service', async (t) => {
  const held = await heldStack(t);
  await held.ask('start');
  await waitFor(() => held.waits.length === 1);
  held.waits[0]('ready');
  await waitFor(() => held.waits.length === 2);
  held.onStop = async () => { held.waits[1]('ready'); await held.turn(); };
  await held.ask('stop');
  await held.turn();
  assert.deepEqual([held.started, await held.state()], [['one', 'two'], undefined]);
});

test('a stack that is stopped and started again while it was starting starts each service once', async (t) => {
  const held = await heldStack(t);
  await held.ask('start');
  await waitFor(() => held.waits.length === 1);
  await held.ask('stop');
  await held.ask('start');
  await waitFor(() => held.waits.length === 2);
  held.waits[0]('ready');
  await held.turn();
  held.waits[1]('ready');
  await waitFor(() => held.started.length >= 3);
  await held.turn();
  assert.deepEqual(held.started, ['one', 'one', 'two']);
  await held.ask('stop');
});

test('a stack whose first service fails and then cannot be stopped reads failed, and the server goes on', async (t) => {
  const held = await heldStack(t);
  const lost = [];
  const onLost = (e) => lost.push(e.message);
  process.on('unhandledRejection', onLost);
  try {
    held.onStop = async () => { throw new Error('no such process'); };
    await held.ask('start');
    await waitFor(() => held.waits.length === 1);
    held.waits[0]('failed');
    await waitFor(async () => (await held.state()).status === 'failed');
    await held.turn();
  } finally { process.off('unhandledRejection', onLost); }
  assert.deepEqual(lost, []);
  held.onStop = async () => {};
  await held.ask('stop');
});

test('a branch checked out in the project folder: the model names it (heldBy), Check out answers 409 with the holder, useExisting links it', async () => {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  git(repo, ['switch', '-q', '-c', 'worca-cc/held']);
  try {
    const s = await seedPipeline(repo, { status: 'done',
      branch: { source: 'main', feature: 'worca-cc/held', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
    getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(join(worcaHome(), 'runs', s.id, 'repos', s.key), s.id);
    const q = `projectKey=${key}`;
    const m0 = (await getJson(`/api/runs/${s.id}/actions?${q}`)).members[0];
    assert.equal(m0.state, 'not-checked-out');
    assert.equal(await realpath(m0.heldBy), repo);
    const refused = await post(`/api/runs/${s.id}/checkout?${q}`, {});
    assert.equal(refused.status, 409);
    const body = await refused.json();
    assert.equal(body.code, 'BRANCH_CHECKED_OUT');
    assert.equal(await realpath(body.holder), repo);
    const linked = await post(`/api/runs/${s.id}/checkout?${q}`, { useExisting: true });
    assert.equal(linked.status, 200, await linked.clone().text());
    const m1 = (await getJson(`/api/runs/${s.id}/actions?${q}`)).members[0];
    assert.equal(m1.state, 'checked-out');
    assert.equal(m1.checkout.external, true);
    assert.equal(await realpath(m1.checkout.worktreeDir), repo);
    assert.equal(m1.checkout.setup.status, 'skipped', 'setup never runs by itself in the person\'s folder');
    assert.equal((await post('/api/settings', { actions: { editor: `${NODE} -e "process.exit(3)"` } })).status, 200);
    const failed = await post(`/api/runs/${s.id}/builtins/editor?${q}`, { member: key });
    assert.equal(failed.status, 409);
    assert.deepEqual(await failed.json(), { error: 'Editor did not open: the command exited with code 3', code: 'LAUNCH_FAILED' });
    assert.equal((await post('/api/settings', { actions: { editor: `${NODE} -e 0 {folder} {branch}` } })).status, 200);
    assert.equal((await post(`/api/runs/${s.id}/builtins/editor?${q}`, { member: key })).status, 200);
    assert.equal((await post('/api/settings', { actions: { editor: '' } })).status, 200);
    const unlink = await fetch(`${base}/api/runs/${s.id}/checkout?${q}`, { method: 'DELETE', headers: JSONH, body: '{}' });
    assert.equal(unlink.status, 200);
    assert.ok((await realpath(repo)) && git(repo, ['branch', '--show-current']).stdout.trim() === 'worca-cc/held', 'the folder is left as it was');
  } finally { git(repo, ['switch', '-q', 'main']); }
});

test('launchers: what Choose… lists and the examples for this OS; Try runs a line on the home folder; a save warns about a missing program', async () => {
  const l = await getJson('/api/actions/launchers');
  assert.equal(l.platform, process.platform);
  assert.ok(Array.isArray(l.editor) && Array.isArray(l.terminal));
  assert.ok(l.examples.editor.length && l.examples.terminal.length);
  assert.deepEqual(Object.keys(l.detected).sort(), ['editor', 'terminal']);
  if (process.platform === 'darwin') assert.ok(l.terminal.some((t) => t.label === 'Terminal'));

  assert.equal((await post('/api/actions/launchers/try', { kind: 'browser', line: 'x' })).status, 400);
  process.env.WORCA_NO_NATIVE_DIALOG = '1';
  try {
    assert.deepEqual(await (await post('/api/actions/launchers/browse', { kind: 'editor' })).json(), { status: 'unsupported' });
    assert.equal((await post('/api/actions/launchers/browse', { kind: 'x' })).status, 400);
  } finally { delete process.env.WORCA_NO_NATIVE_DIALOG; }
  const ok = await post('/api/actions/launchers/try', { kind: 'editor', line: `${NODE} -e 0` });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal((await ok.json()).ok, true);
  if (process.platform !== 'win32') {
    const bad = await post('/api/actions/launchers/try', { kind: 'editor', line: 'worca-no-such-editor-xyz' });
    assert.equal(bad.status, 409);
    assert.match((await bad.json()).error, /worca-no-such-editor-xyz/);
  }

  const saved = await (await post('/api/settings', { actions: { editor: 'worca-no-such-editor-xyz {folder}', terminal: '' } })).json();
  assert.equal(saved.actions.editor, 'worca-no-such-editor-xyz {folder}', 'saved as typed');
  assert.match(saved.actionsWarnings.editor, /^worca-no-such-editor-xyz was not found on this machine/);
  assert.equal(saved.actionsWarnings.terminal, undefined);
  const cleared = await (await post('/api/settings', { actions: { editor: '' } })).json();
  assert.deepEqual(cleared.actionsWarnings, {});
  assert.equal((await post('/api/settings', { actions: { editor: 'x'.repeat(2001) } })).status, 400);
});

let ARGV_OUT;
async function useArgvEditor(tail = '{folder} {file} {line}') {
  const script = join(homeDir, 'argv-editor.mjs');
  ARGV_OUT = join(homeDir, 'argv.json');
  await writeFile(script, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(ARGV_OUT)}, JSON.stringify(process.argv.slice(2)));\n`);
  assert.equal((await post('/api/settings', { actions: { editor: `${NODE} "${script}" ${tail}` } })).status, 200);
  await rm(ARGV_OUT, { force: true });
}
async function argvOf() {
  const { readFile } = await import('node:fs/promises');
  try { return JSON.parse(await readFile(ARGV_OUT, 'utf8')); } catch { return null; }
}
const openIn = (runId, scope, body) => post(`/api/runs/${runId}/open-in-editor?${scope}`, body);
async function liveSeed(status) {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  const { mkdir } = await import('node:fs/promises');
  const s = await seedPipeline(repo, { status, branch: { source: 'main', feature: `worca-cc/live-${randomUUID().slice(0, 6)}`, runRootMode: 'detached' } });
  const dir = join(worcaHome(), 'runs', s.id, 'repos', s.key);
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', 'a.mjs'), 'x\n');
  await writeFile(join(dir, '.env'), 'K=v\n');
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(dir, s.id);
  return { ...s, dir };
}

test('open-in-editor: a live run opens its worktree, and a file there at its line', async () => {
  const mod = await import('../ui/server.mjs');
  const s = await liveSeed('running');
  const runId = `uuid-OPEN-${randomUUID().slice(0, 6)}`;
  mod._testing.ctx.runs.set(runId, { id: runId, pipelineId: s.id, kind: 'run', status: 'running', title: 'live', projectDir: repo });
  try {
    await useArgvEditor();
    const r = await openIn(s.id, `projectKey=${key}`, {});
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(await argvOf(), [s.dir, s.dir, '1'], 'no file: {file} is the folder, {line} is 1');
    await rm(ARGV_OUT, { force: true });
    assert.equal((await openIn(s.id, `projectKey=${key}`, { file: 'src/a.mjs', line: 3 })).status, 200);
    assert.deepEqual(await argvOf(), [s.dir, join(s.dir, 'src', 'a.mjs'), '3']);
  } finally { mod._testing.ctx.runs.delete(runId); }
});

test('open-in-editor: a paused run opens its worktree', async () => {
  const s = await liveSeed('paused');
  await useArgvEditor();
  assert.equal((await openIn(s.id, `projectKey=${key}`, { file: 'src/a.mjs' })).status, 200);
  assert.deepEqual(await argvOf(), [s.dir, join(s.dir, 'src', 'a.mjs'), '1']);
});

test('open-in-editor: path escapes, the floor, a deleted file and a bad line are refused before any launch', async () => {
  const s = await liveSeed('paused');
  await useArgvEditor();
  const q = `projectKey=${key}`;
  for (const [body, status, code] of [
    [{ file: '../x' }, 400, 'BAD_PATH'],
    [{ file: '/etc/passwd' }, 400, 'BAD_PATH'],
    [{ file: '.env' }, 400, 'PROTECTED_PATH'],
    [{ file: 'src/gone.mjs', line: 2 }, 404, 'FILE_NOT_FOUND'],
    [{ file: 'src/a.mjs', line: 0 }, 400, 'BAD_REQUEST'],
    [{ file: 'src/a.mjs', line: 1.5 }, 400, 'BAD_REQUEST'],
    [{ line: 4 }, 400, 'BAD_REQUEST'],
  ]) {
    const r = await openIn(s.id, q, body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.equal((await r.json()).code, code, JSON.stringify(body));
  }
  assert.equal(await argvOf(), null, 'the editor never ran');
});

test('open-in-editor: editor off → 409 DISABLED; no editor → 409 NOT_AVAILABLE; an exit code 3 → 409 LAUNCH_FAILED', async () => {
  const s = await liveSeed('paused');
  const q = `projectKey=${key}`;
  await useArgvEditor();
  const cfg = (await getJson(`/api/projects/${key}/actions`)).config;
  assert.equal((await put(`/api/projects/${key}/actions`, { ...cfg, builtins: { ...cfg.builtins, editor: false } })).status, 200);
  try {
    const off = await openIn(s.id, q, { file: 'src/a.mjs' });
    assert.equal(off.status, 409);
    assert.deepEqual(await off.json(), { error: 'editor is turned off for this project', code: 'DISABLED' });
  } finally {
    assert.equal((await put(`/api/projects/${key}/actions`, { ...cfg, builtins: { ...cfg.builtins, editor: true } })).status, 200);
  }
  assert.equal(await argvOf(), null);
  const { mkdtemp: mk } = await import('node:fs/promises');
  const empty = await mk(join(homeDir, 'nopath-'));
  const savedPath = process.env.PATH;
  assert.equal((await post('/api/settings', { actions: { editor: '' } })).status, 200);
  process.env.PATH = empty;
  let none;
  try { none = await openIn(s.id, q, {}); } finally { process.env.PATH = savedPath; }
  assert.equal(none.status, 409);
  assert.deepEqual(await none.json(), { error: 'editor is not available on this machine', code: 'NOT_AVAILABLE' });
  assert.equal((await post('/api/settings', { actions: { editor: `${NODE} -e "process.exit(3)"` } })).status, 200);
  const failed = await openIn(s.id, q, {});
  assert.equal(failed.status, 409);
  assert.deepEqual(await failed.json(), { error: 'Editor did not open: the command exited with code 3', code: 'LAUNCH_FAILED' });
  assert.equal((await post('/api/settings', { actions: { editor: '' } })).status, 200);
});

test('open-in-editor: not checked out → 409 and nothing changes; after Check out the file opens in the checkout', async () => {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  git(repo, ['switch', '-q', '-c', 'worca-cc/open1']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'work']);
  git(repo, ['switch', '-q', 'main']);
  const s = await seedPipeline(repo, { status: 'done',
    branch: { source: 'main', feature: 'worca-cc/open1', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(join(worcaHome(), 'runs', s.id, 'repos', s.key), s.id);
  const q = `projectKey=${key}`;
  await useArgvEditor();
  const before = await getJson(`/api/runs/${s.id}/actions?${q}`);
  assert.equal(before.checkoutBlocked, null, 'a finished run with git: Check out is offered');
  const refused = await openIn(s.id, q, { file: 'README.md', line: 1 });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: 'Check out the run first.', code: 'NOT_CHECKED_OUT' });
  assert.equal((await getJson(`/api/runs/${s.id}/actions?${q}`)).members[0].state, 'not-checked-out', 'a refusal checks nothing out');
  assert.equal(await argvOf(), null);
  assert.equal((await post(`/api/runs/${s.id}/checkout?${q}`, { members: [key] })).status, 200);
  const dir = (await getJson(`/api/runs/${s.id}/actions?${q}`)).members[0].checkout.worktreeDir;
  const ok = await openIn(s.id, q, { file: 'README.md', line: 1 });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.deepEqual(await argvOf(), [dir, join(dir, 'README.md'), '1']);
  await fetch(`${base}/api/runs/${s.id}/checkout?${q}`, { method: 'DELETE', headers: JSONH, body: JSON.stringify({ force: true }) });
  assert.equal((await post('/api/settings', { actions: { editor: '' } })).status, 200);
});

test('a branch held by a folder that cannot be found: the model offers no such folder, and Check out says why it cannot go on, or frees the branch of a deleted one', async () => {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  const s = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: 'worca-cc/unseen', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(join(worcaHome(), 'runs', s.id, 'repos', s.key), s.id);
  git(repo, ['branch', 'worca-cc/unseen']);
  const own = worktreeOutOfReach(repo, 'worca-cc/unseen');
  const q = `projectKey=${key}`;
  for (const [says, body] of [[/cannot be found now/, {}], [/cannot be found now/, { useExisting: true }], [/has no "\.git" any more/, { useExisting: true }]]) {
    if (/git/.test(says.source)) mkdirSync(own.dir);
    const [m] = (await getJson(`/api/runs/${s.id}/actions?${q}`)).members;
    assert.deepEqual([m.state, m.heldBy], ['not-checked-out', undefined]);
    const refused = await post(`/api/runs/${s.id}/checkout?${q}`, body);
    const said = await refused.json();
    assert.deepEqual([refused.status, said.code, said.holder], [409, 'BRANCH_OUT_OF_REACH', own.dir]);
    assert.ok(said.error.includes(own.dir) && says.test(said.error), said.error);
  }
  await rm(own.dir, { recursive: true });
  mkdirSync(join(dirname(own.dir), 'something-else'));
  assert.equal((await post(`/api/runs/${s.id}/checkout?${q}`, {})).status, 200);
  assert.equal((await getJson(`/api/runs/${s.id}/actions?${q}`)).members[0].state, 'checked-out');
  assert.equal((await fetch(`${base}/api/runs/${s.id}/checkout?${q}`, { method: 'DELETE', headers: JSONH, body: '{}' })).status, 200);
});

test('open-in-editor: a linked folder (Use that folder) opens the file there', async () => {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  git(repo, ['switch', '-q', '-c', 'worca-cc/open-held']);
  try {
    const s = await seedPipeline(repo, { status: 'done',
      branch: { source: 'main', feature: 'worca-cc/open-held', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
    const q = `projectKey=${key}`;
    assert.equal((await post(`/api/runs/${s.id}/checkout?${q}`, { members: [key], useExisting: true })).status, 200);
    await useArgvEditor();
    assert.equal((await openIn(s.id, q, { file: 'README.md', line: 2 })).status, 200);
    const argv = await argvOf();
    assert.equal(await realpath(argv[0]), repo);
    assert.equal(await realpath(argv[1]), join(repo, 'README.md'));
    assert.equal(argv[2], '2');
    await fetch(`${base}/api/runs/${s.id}/checkout?${q}`, { method: 'DELETE', headers: JSONH, body: '{}' });
    assert.equal((await post('/api/settings', { actions: { editor: '' } })).status, 200);
  } finally { git(repo, ['switch', '-q', 'main']); }
});

test('open-in-editor: a live workspace run with no member opens repos/; legacy worktrees answer NO_FOLDER; finished needs a member', async () => {
  const { seedPipelineRow } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  const { mkdir } = await import('node:fs/promises');
  const projects = factsMs.map((m) => ({ projectKey: m.projectKey, projectDir: m.projectDir, projectName: m.name }));
  const scope = `workspaceId=${factsWs.id}`;
  const seedWs = async (status, dirOf, runRootMode) => {
    const wsId = randomUUID().slice(0, 8);
    const branches = {};
    for (const m of factsMs) {
      const dir = dirOf(wsId, m);
      await mkdir(dir, { recursive: true });
      branches[m.projectKey] = { source: 'main', feature: `worca-cc/w-${wsId}`, runRootMode };
    }
    seedPipelineRow({ id: wsId, projectKey: factsMs[0].projectKey, workspaceKey: factsWs.id, target: 'workspace', status,
      workspaceMeta: { runRootMode, projects, branches } });
    return wsId;
  };
  await useArgvEditor();
  const detached = await seedWs('running', (w, m) => join(worcaHome(), 'runs', w, 'repos', m.projectKey), 'detached');
  const ok = await openIn(detached, scope, {});
  assert.equal(ok.status, 200, await ok.clone().text());
  const repos = join(worcaHome(), 'runs', detached, 'repos');
  assert.deepEqual(await argvOf(), [repos, repos, '1']);
  await rm(ARGV_OUT, { force: true });
  const legacy = await seedWs('running', (w, m) => join(m.projectDir, '.worca-cc', 'worktrees', w), 'legacy');
  const nf = await openIn(legacy, scope, {});
  assert.equal(nf.status, 409);
  assert.deepEqual(await nf.json(), { error: 'This run has no shared folder. Open a file from its list instead.', code: 'NO_FOLDER' });
  const done = await seedWs('done', (w, m) => join(worcaHome(), 'runs', w, 'repos', m.projectKey), 'detached');
  const need = await openIn(done, scope, {});
  assert.equal(need.status, 400);
  assert.equal((await need.json()).error, 'member is required for a workspace run');
  assert.equal(await argvOf(), null);
  assert.equal((await post('/api/settings', { actions: { editor: '' } })).status, 200);
});

test('live-diff carries protectedPaths, and the cached body is never written to', async () => {
  const mod = await import('../ui/server.mjs');
  const patch = 'diff --git a/.env b/.env\nnew file mode 100644\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+K=v\n'
    + 'diff --git a/src/a.mjs b/src/a.mjs\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1 +1 @@\n-x\n+y\n';
  let calls = 0;
  const runId = `uuid-LD-${randomUUID().slice(0, 6)}`;
  const entry = { id: runId, pipelineId: `p-${runId}`, kind: 'run', status: 'running', title: 'ld', projectDir: repo,
    orch: { liveDiff: async () => { calls += 1; return { results: { summary: {} }, patch, untrackedCapped: false }; } } };
  mod._testing.ctx.runs.set(runId, entry);
  try {
    const first = await getJson(`/api/runs/${runId}/live-diff`);
    assert.deepEqual(first.protectedPaths, ['.env']);
    assert.equal('protectedPaths' in entry._liveDiff, false, 'the cache keeps the orchestrator\'s object as it was');
    const second = await getJson(`/api/runs/${runId}/live-diff`);
    assert.deepEqual(second, first, 'a second read within 3 s answers the same body');
    assert.equal(calls, 1);
  } finally { mod._testing.ctx.runs.delete(runId); }
});
