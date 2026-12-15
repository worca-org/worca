// test/api-engine-off.test.mjs — a harness switched off (`enginesOff`, cascade id `engines.off`) at the server: the run
// refusal from run-harness answers 409 `engine-off` on all three start arms and on resume (Claude included, I2), the settings
// patch checks the union of what is stored and what is posted (one POST for "Use only X" and for its Undo), a chat on an off
// harness is refused on its next turn, and offImpact counts the saved picks that name the harnesses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome, srv, base, runs, mod, projectDir, getDb;
const prevEnv = {};
const JSONH = { 'Content-Type': 'application/json' };
const post = async (p, b) => { const r = await fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(b ?? {}) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const saveUser = async (obj) => {
  await mkdir(join(sandboxHome, '.worca-cc'), { recursive: true });
  await writeFile(join(sandboxHome, '.worca-cc', 'settings.json'), JSON.stringify({ chat: { replyToRuns: false }, ...obj }));
};
async function until(pred, ms = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = pred(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('condition never held');
}

before(async () => {
  sandboxHome = tmpDir('worca-cc-engoff-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  ({ runs } = mod);
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const { addProject } = await import('../src/core/projects.mjs');
  ({ getDb } = await import('../src/core/db.mjs'));
  projectDir = gitDir('engoff');
  await addProject({ name: 'engoff', path: projectDir });
});
after(async () => {
  if (runs) await stopAndSettle(runs).catch(() => {});
  if (srv) await Promise.race([
    new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
    new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
  ]);
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
});

async function seedWorkspace() {
  const r = await post('/api/workspaces', { name: `Off ${Date.now()}`, projectPaths: [gitDir('engoff-a'), gitDir('engoff-b')] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.workspace.id;
}
const userSettings = async () => (await import('../src/core/settings.mjs')).readSettings();

// ── start: the run-harness refusal becomes 409 engine-off on every arm ───────────────────────────────────────────────

test('a start naming an off harness answers 409 engine-off on the project, workspace and no-project arms', async () => {
  await saveUser({ enginesOff: ['codex'] });
  const workspaceId = await seedWorkspace();
  const before = runs.size;
  for (const target of [{ projectDir }, { workspaceId }, { noProject: true }]) {
    const r = await post('/api/run', { ...target, prompt: 'demo task', mock: true, engine: 'codex' });
    assert.equal(r.status, 409, `${JSON.stringify(target)}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, 'engine-off', JSON.stringify(target));
    assert.match(r.body.error, /Codex is off/);
    assert.deepEqual(r.body.engines, ['codex']);
  }
  assert.equal(runs.size, before, 'nothing was registered or announced');
});

test('Claude Code off refuses a start too (I2): the default is another harness and the pick is claude', async () => {
  await saveUser({ runEngine: 'codex', enginesOff: ['claude'] });
  const r = await post('/api/run', { projectDir, prompt: 'demo task', mock: true, engine: 'claude' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'engine-off');
  assert.match(r.body.error, /Claude Code is off/);
});

test('unset: nothing is off and a start is accepted (I5)', async () => {
  await saveUser({});
  const r = await post('/api/run', { projectDir, prompt: 'demo task', mock: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => getDb().prepare('SELECT id FROM pipelines WHERE id = ?').get(runs.get(r.body.runId)?.orch?.state?.id || ''));
  await stopAndSettle(runs, (e) => e.id === r.body.runId);
});

test('a resume on an off harness answers 409 engine-off and the run stays paused', async () => {
  await saveUser({});
  const r = await post('/api/run', { projectDir, prompt: 'demo task', mock: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => runs.get(r.body.runId)?.pendingQuestion);
  assert.equal((await post('/api/pause', { runId: r.body.runId })).status, 200);
  const pipelineId = await until(() => {
    const id = runs.get(r.body.runId)?.orch?.state?.id;
    const row = id && getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id);
    return row?.status === 'paused' ? id : null;
  });
  await saveUser({ enginesOff: ['codex'] });
  const res = await post('/api/resume', { pipelineId, engine: 'codex', mock: true });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.code, 'engine-off');
  assert.match(res.body.error, /Codex is off/);
  assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(pipelineId).status, 'paused');
  // Claude off, another default: the paused Claude run is not resumed either.
  await saveUser({ runEngine: 'codex', enginesOff: ['claude'] });
  const second = await post('/api/resume', { pipelineId, engine: 'claude', mock: true });
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.code, 'engine-off');
  assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(pipelineId).status, 'paused');
});

// ── settings patch ───────────────────────────────────────────────────────────────────────────────────────────────────

test('applySettingsPatch: the harnesses that are off are checked as a set against the default harness', async () => {
  await saveUser({});
  const bad = async (body, re) => {
    const r = await post('/api/settings', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, re, JSON.stringify(body));
    return r;
  };
  assert.equal((await bad({ enginesOff: ['claude'] }, /default harness/)).body.field, 'enginesOff');   // unset default = claude
  await bad({ enginesOff: ['nope'] }, /not a harness Worca can turn off/);
  await bad({ enginesOff: 'codex' }, /must be a list/);
  await bad({ enginesOff: ['codex', 'codex'] }, /more than once/);
  await bad({ enginesOff: ['codex', 'opencode', 'copilot', 'cursor', 'gemini', 'goose', 'qwen', 'claude'] }, /default harness|Leave at least one/);
  assert.equal((await userSettings()).enginesOff, undefined, 'a refused patch wrote nothing');
  // Stored off + a runEngine patch naming it: the union is refused.
  assert.equal((await post('/api/settings', { enginesOff: ['codex'] })).status, 200);
  assert.deepEqual((await userSettings()).enginesOff, ['codex']);
  await bad({ runEngine: 'codex' }, /default harness/);
  assert.equal((await userSettings()).runEngine, undefined);
  // Posting a list that is empty or null clears it.
  assert.equal((await post('/api/settings', { enginesOff: [] })).status, 200);
  assert.equal((await userSettings()).enginesOff === undefined || (await userSettings()).enginesOff.length === 0, true);
  // An off-only POST is a known key: it must not read as the legacy body that clears root.
  assert.equal((await post('/api/settings', { enginesOff: ['codex'] })).status, 200);
  assert.equal((await post('/api/settings', { enginesOff: null })).status, 200);
  assert.deepEqual((await userSettings()).enginesOff ?? [], []);
});

test('"Use only X" is one POST and so is its Undo', async () => {
  await saveUser({});
  const only = await post('/api/settings', { runEngine: 'codex', enginesOff: ['claude', 'opencode', 'copilot', 'cursor', 'gemini', 'goose', 'qwen'].filter((e) => e !== 'codex') });
  assert.equal(only.status, 200, JSON.stringify(only.body));
  const stored = await userSettings();
  assert.equal(stored.runEngine, 'codex');
  assert.ok(stored.enginesOff.includes('claude') && !stored.enginesOff.includes('codex'));
  // Undo: the previous default and the previous (empty) off list, in one body.
  const undo = await post('/api/settings', { runEngine: null, enginesOff: [] });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  const back = await userSettings();
  assert.equal(back.runEngine, undefined);
  assert.deepEqual(back.enginesOff ?? [], []);
});

test('the project layer is checked with the broker locks passed in', async () => {
  await saveUser({});
  const r = await fetch(`${base}/api/projects`).then((x) => x.json()).catch(() => null);
  const key = (Array.isArray(r) ? r : r?.projects || []).find((p) => p.name === 'engoff')?.key;
  assert.ok(key, 'the project is registered');
  const res = await fetch(`${base}/api/projects/${encodeURIComponent(key)}/settings`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ 'engines.off': ['claude'] }) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /default harness/);
});

// ── chat ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a chat locked to an off harness is refused 409 engine-off on its next turn', async () => {
  await saveUser({ enginesOff: ['codex'] });
  const store = await import('../src/core/ask/store.mjs');
  const thread = store.createThread({ title: 'off', model: null });
  store.updateThread(thread.id, { engine: 'codex' });
  store.appendMessage(thread.id, { role: 'assistant', text: 'hi', status: 'done', engine: 'codex' });
  const gate = mod.askChatEngineGate(thread.id, store.getThread(thread.id));
  assert.equal(gate?.status, 409);
  assert.equal(gate.code, 'engine-off');
  assert.match(gate.error, /Codex, which is off/);
  await saveUser({});
  assert.equal(mod.askChatEngineGate(thread.id, store.getThread(thread.id)), null, 'on again: no refusal');
});

// ── offImpact ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('offImpact counts the saved picks that name the harnesses', async () => {
  await saveUser({ runEngine: 'codex', askEngine: 'codex', workspaceScan: { engine: 'codex', scanModel: 'x', scanEffort: '' } });
  const db = getDb();
  const wid = await seedWorkspace();
  db.prepare('UPDATE workspaces SET scan_models_json = ? WHERE id = ?').run(JSON.stringify({ engine: 'codex', scanModel: 'x' }), wid);
  const { writeProjectSettings } = await import('../src/core/settings-cascade.mjs');
  writeProjectSettings({ projectDir }, { 'run.engine': 'codex' });
  const r = { body: mod.offImpact(['codex']) };
  assert.deepEqual(r.body.engines, ['codex']);
  assert.equal(r.body.projects, 1);
  assert.equal(r.body.userDefault, true);
  assert.equal(r.body.askEngine, true);
  assert.equal(r.body.scan, 2, 'the Settings pick and one workspace');
  assert.equal(typeof r.body.stepPins, 'number');
  assert.equal(typeof r.body.designs, 'number');
  assert.equal(r.body.total, r.body.projects + r.body.stepPins + r.body.scan + r.body.designs + 2);
  assert.equal(mod.offImpact(['opencode']).total, 0);
  // A legacy scan pick with no harness named means Claude Code.
  db.prepare('UPDATE workspaces SET scan_models_json = ? WHERE id = ?').run(JSON.stringify({ scanModel: 'x' }), wid);
  assert.equal(mod.offImpact(['claude']).scan, 1);
});

// ── the read routes the pages ask: engine-locks (with scope), settings (the user's own list), off-impact ──────────────

const get = async (p) => { const r = await fetch(`${base}${p}`); return { status: r.status, body: await r.json().catch(() => null) }; };

test('GET /api/engine-locks lists an off harness as kind off, and a project layer\'s Off when projectDir names it', async () => {
  await saveUser({ runEngine: 'claude', enginesOff: ['codex'] });
  const { writeProjectSettings } = await import('../src/core/settings-cascade.mjs');
  writeProjectSettings({ projectDir }, { 'run.engine': null });   // an earlier test left the project on codex
  writeProjectSettings({ projectDir }, { 'engines.off': ['opencode'] });
  const user = await get('/api/engine-locks');
  assert.deepEqual(user.body.engines.map((l) => [l.engine, l.kind]), [['codex', 'off']]);
  const scoped = await get(`/api/engine-locks?projectDir=${encodeURIComponent(projectDir)}`);
  assert.equal(scoped.status, 200, JSON.stringify(scoped.body));
  assert.deepEqual(scoped.body.engines.map((l) => [l.engine, l.kind]), [['opencode', 'off']], 'the project list replaces the user list');
  writeProjectSettings({ projectDir }, { 'engines.off': null });
});

test('GET /api/settings carries the user\'s own enginesOff list ([] when unset)', async () => {
  await saveUser({ enginesOff: ['codex', 'gemini'] });
  assert.deepEqual((await get('/api/settings')).body.enginesOff, ['codex', 'gemini']);
  await saveUser({});
  assert.deepEqual((await get('/api/settings')).body.enginesOff, []);
});

test('GET /api/engines/off-impact?engines=a,b answers offImpact; an empty or unknown list is 400', async () => {
  await saveUser({ runEngine: 'codex' });
  const ok = await get('/api/engines/off-impact?engines=codex,codex');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.engines, ['codex']);
  assert.equal(ok.body.userDefault, true);
  assert.equal((await get('/api/engines/off-impact')).status, 400);
  assert.equal((await get('/api/engines/off-impact?engines=')).status, 400);
  assert.equal((await get('/api/engines/off-impact?engines=nope')).status, 400);
});
