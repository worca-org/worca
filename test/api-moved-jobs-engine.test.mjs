// test/api-moved-jobs-engine.test.mjs — the server side of the jobs that moved off Claude to the default harness: the Run
// naming catalog, the command-summary pick, automation triage (through runHelper) and agent generation. Each takes the
// default harness (`runEngine`), never `claude` by habit; an off or unable harness is refused in words (`refusalWords`),
// and nothing is spawned. Also the model-jobs table rows for those jobs (the "Covers:" line).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { coversOf, jobRow } from '../src/shared/model-jobs.mjs';

useTempHome(after);
let sandboxHome, srv, base, runs, mod;
const prevEnv = {};
const JSONH = { 'Content-Type': 'application/json' };
const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: JSONH, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const saveUser = async (obj) => {
  await mkdir(join(sandboxHome, '.worca-cc'), { recursive: true });
  await writeFile(join(sandboxHome, '.worca-cc', 'settings.json'), JSON.stringify({ chat: { replyToRuns: false }, ...obj }));
};

before(async () => {
  sandboxHome = tmpDir('worca-cc-moved-jobs-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK', 'WORCA_FLAGS']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'smartRunNaming';
  mod = await import('../ui/server.mjs');
  ({ runs } = mod);
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  for (const e of runs?.values?.() ?? []) { try { e.orch?.stop?.(); } catch { /* best effort */ } }
  if (srv) await Promise.race([
    new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
    new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
  ]);
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});

// ── the table: a moved job's "Covers:" follows the purpose's list, not Claude alone ────────────────────────────────

test('model-jobs: the moved text jobs are covered on every Chat harness, agent generation where a write run has a sandbox', () => {
  for (const id of ['naming', 'automationTriage', 'commandSummary', 'pinpoint', 'workflowTestJudge']) assert.equal(jobRow(id).engines, 'helpers', id);
  const quick = (e) => coversOf('quick', e);
  for (const e of ['claude', 'codex', 'qwen', 'opencode']) {
    for (const label of ['Run naming', 'Automation triage', 'Command summaries']) assert.ok(quick(e).includes(label), `${e}: ${label}`);
  }
  assert.ok(coversOf('everyday', 'codex').includes('Agent generation'));
  assert.ok(coversOf('everyday', 'claude').includes('Agent generation'));
  for (const e of ['gemini', 'goose', 'opencode', 'qwen']) assert.ok(!coversOf('everyday', e).includes('Agent generation'), `${e} has no write-capable run adapter`);
  assert.ok(coversOf('deep', 'opencode').includes('Workflow-test judge'));
  assert.equal(jobRow('subagentAlias').engines, 'claude', 'sub-agent aliases stay Claude');
});

// ── Run naming: the catalog is the default harness's ────────────────────────────────────────────────────────────────

test('naming catalog: the default harness (codex) supplies the models and the pick; Claude models are not offered', async () => {
  await saveUser({ runEngine: 'codex' });
  const { rows, picked, engine } = await mod.namingCatalog();
  assert.equal(engine, 'codex');
  assert.equal(picked.engine, 'codex');
  assert.ok(rows.length > 0 && rows.every((m) => (m.engine || 'claude') === 'codex' || (Array.isArray(m.engines) && m.engines.includes('codex'))), 'only codex rows');
  assert.ok(picked.model && rows.some((m) => m.id === picked.model), `picked ${picked.model} is a codex model`);
  const r = await call('GET', '/api/naming/config');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.picked.engine, 'codex');
});

test('naming catalog: unset follows Claude as before (I5)', async () => {
  await saveUser({});
  const { picked, engine } = await mod.namingCatalog();
  assert.equal(engine, 'claude');
  assert.equal(picked.refusal ?? null, null);
});

test('naming catalog: a default harness that is off is refused in words and nothing is moved (I3)', async () => {
  await saveUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const { rows, picked } = await mod.namingCatalog();
  assert.deepEqual(rows, []);
  assert.equal(picked.model, null);
  assert.equal(picked.refusal.code, 'engine-off');
  assert.equal(picked.refusal.engine, 'codex');
  assert.equal(picked.refusal.message, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
  const r = await call('GET', '/api/naming/config');
  assert.equal(r.status, 200);
  assert.equal(r.body.picked.refusal.message, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
});

test('naming catalog: Claude off with Claude the default is refused too, not moved to another harness (I2)', async () => {
  await saveUser({ enginesOff: ['claude'] });
  const { picked } = await mod.namingCatalog();
  assert.equal(picked.refusal.code, 'engine-off');
  assert.equal(picked.refusal.engine, 'claude');
  assert.match(picked.refusal.message, /Claude Code is off/);
});

test('naming catalog: a default harness that cannot run helper jobs (cursor) is refused with its reason', async () => {
  await saveUser({ runEngine: 'cursor' });
  const { picked } = await mod.namingCatalog();
  assert.equal(picked.refusal.code, 'engine-cannot');
  assert.equal(picked.refusal.message, 'Cursor cannot run helper jobs: it has no verified chat lockdown.');
});

// ── Command summaries ───────────────────────────────────────────────────────────────────────────────────────────────

test('command summary pick: the default harness, its model; a refusal carries the words', async () => {
  await saveUser({ runEngine: 'codex' });
  const ok = await mod.commandSummaryPick();
  assert.equal(ok.engine, 'codex');
  assert.ok(ok.model, 'a codex model');
  await saveUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const off = await mod.commandSummaryPick();
  assert.equal(off.model, null);
  assert.equal(off.refusal.message, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
});

// ── Automation triage: runHelper on the default harness ────────────────────────────────────────────────────────────

const EVENT = { repo: 'example-org/example-repo', number: 7, title: 'Crash on save', body: 'It breaks when I press save.', labels: [] };
const TRIAGE_ANSWER = '{"kind":"bug","reason":"a crash"}';
const withRealCalls = async (fn) => {
  const prev = process.env.WORCA_MOCK; process.env.WORCA_MOCK = '';
  try { return await fn(); } finally { if (prev === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prev; }
};

test('automation triage runs on the default harness (codex), never claude', async () => {
  await saveUser({ runEngine: 'codex' });
  const seen = [];
  const run = async (o) => { seen.push(o); return { text: TRIAGE_ANSWER }; };
  const out = await withRealCalls(() => mod.automationClassify(EVENT, { run }));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].engine, 'codex');
  assert.ok(seen[0].model, 'a codex model');
  assert.deepEqual(out && out.kind, 'bug');
});

test('automation triage on an off default is skipped with nothing spawned', async () => {
  await saveUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const seen = [];
  const out = await withRealCalls(() => mod.automationClassify(EVENT, { run: async (o) => { seen.push(o); return { text: TRIAGE_ANSWER }; } }));
  assert.equal(out, null);
  assert.equal(seen.length, 0, 'nothing spawned');
  await saveUser({ enginesOff: ['claude'] });
  const claudeOff = await withRealCalls(() => mod.automationClassify(EVENT, { run: async (o) => { seen.push(o); return { text: TRIAGE_ANSWER }; } }));
  assert.equal(claudeOff, null);
  assert.equal(seen.length, 0, 'Claude off spawns no claude (I2)');
});

// ── Agent generation ────────────────────────────────────────────────────────────────────────────────────────────────

const GEN = { name: 'Gen Test', purpose: 'Summarise things' };

test('agent generation: the default harness is passed to the run (codex)', async () => {
  await saveUser({ runEngine: 'codex' });
  const genId = await mod.startAgentGen(GEN);
  const entry = runs.get(genId);
  assert.equal(entry.orch.claude.engine, 'codex');
  entry.orch.stop();
});

test('agent generation on a harness with no write-capable run adapter is refused (409 engine-cannot) with its words', async () => {
  await saveUser({ runEngine: 'opencode' });
  const before = runs.size;
  const r = await call('POST', '/api/agents/generate', GEN);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'engine-cannot');
  assert.equal(r.body.error, 'OpenCode cannot run agent generation: it has no write-capable run adapter.');
  assert.equal(runs.size, before, 'no generation was registered');
});

test('agent generation on an off default is refused (409 engine-off); unset still runs on Claude (I5)', async () => {
  await saveUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const off = await call('POST', '/api/agents/generate', GEN);
  assert.equal(off.status, 409, JSON.stringify(off.body));
  assert.equal(off.body.code, 'engine-off');
  assert.equal(off.body.error, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
  await saveUser({});
  const ok = await call('POST', '/api/agents/generate', GEN);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(runs.get(ok.body.genId).orch.claude.engine, 'claude');
  runs.get(ok.body.genId).orch.stop();
});

test('agentGenEngine: the harness a generation runs on (the Claude sign-in gate applies to Claude only); null when refused', async () => {
  await saveUser({ runEngine: 'codex' });
  assert.equal(mod.agentGenEngine(), 'codex');
  await saveUser({ runEngine: 'opencode' });
  assert.equal(mod.agentGenEngine(), null, 'refused (no sandbox): startAgentGen answers the 409');
  await saveUser({});
  assert.equal(mod.agentGenEngine(), 'claude');
});
