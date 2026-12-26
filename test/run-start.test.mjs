import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { useSandboxHome } from './helpers/source-branch-current.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { appServer } from './helpers/app-server.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createWorkspace } from '../src/core/workspaces.mjs';
import { projectKey } from '../src/core/store.mjs';
import { readTeamPolicyPrefs, writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { setTotalCostLimitUsd } from '../src/core/settings.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { addManualServer, putMember } from '../src/core/mcp/store.mjs';
import { getDb } from '../src/core/db.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { createServerContext, provide } from '../ui/server/context.mjs';
import { createLiveRuns } from '../ui/server/live-runs.mjs';
import { createRunStart, originFrom } from '../ui/server/run-start.mjs';
import * as store from '../src/core/ask/store.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { getTicket } from '../src/core/scheduler.mjs';
import { addDiffComment, peekPendingCardComments, setPendingCardComments } from '../src/core/diff-comments.mjs';
import { _testing as gitTesting } from '../src/core/git-available.mjs';

useTempHome(after, 'worca-run-start-');
useSandboxHome(after);
const saved = {};
const setEnv = (env) => { for (const [k, v] of Object.entries(env)) { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
setEnv({ WORCA_MOCK: '1', WORCA_FLAGS: undefined, WORCA_IDENTITY_HEADER: 'x-test-user', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1,::1', WORCA_TEST_ALLOW_HOME_FALLBACK: '1' });

const real = { run: RunHarness.prototype.run, resume: RunHarness.prototype.resume, gate: RunHarness.prototype.engineStartRefusal };
let run = () => new Promise(() => {});
const built = [];
let mod; let srv; let base; let repo; let other; let ws; let earlier;

before(async () => {
  RunHarness.prototype.run = function () { return run(this); };
  RunHarness.prototype.resume = function () { return run(this); };
  RunHarness.prototype.engineStartRefusal = function (...a) { built.push(this.opts); return real.gate.apply(this, a); };
  mod = await import('../ui/server.mjs');
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  repo = gitDir('run-start-a'); other = gitDir('run-start-b');
  await addProject({ name: 'gateway', path: repo });
  await addProject({ name: 'billing', path: other });
  ws = await createWorkspace({ name: 'Shop', projectPaths: [repo, other], policyProject: repo });
  const pg = await addManualServer('pg', { type: 'stdio', command: 'node', args: ['/srv/pg.js'], fields: [] });
  await putMember('general', 'manual:pg', { enabled: true, values: {} }, { def: pg });
  earlier = (await seedPipeline(repo, { title: 'spent', status: 'done' })).id;
  recordCostDelta({ pipelineId: earlier, amountUsd: 5, tsMs: Date.now() });
});
beforeEach(() => mod._testing.ctx.runs.clear());
after(async () => {
  Object.assign(RunHarness.prototype, { run: real.run, resume: real.resume, engineStartRefusal: real.gate });
  mod._testing.ctx.runs.clear();
  await new Promise((r) => srv.close(r));
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const ANA = 'ana@acme.test'; const BO = 'bo@acme.test';
async function send(method, path, body, who = ANA) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-test-user': who }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const start = (body, who) => send('POST', '/api/run', body, who);
async function startInside(body, fields = {}, headers = {}) {
  let out = null;
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { out = { status: this.statusCode, body: b }; return this; } };
  await mod._testing.startRunHandler({ body, headers, ...fields }, res);
  return out;
}
function started(r) {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const entry = mod._testing.ctx.runs.get(r.body.runId);
  assert.ok(entry, 'the run is registered');
  return { entry, opts: entry.orch.opts };
}
const inHours = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const CODEX_REFUSED = /^engine codex: guardrail set "normal" has permission rules this engine cannot enforce/;

async function refusedInTurn(body, rows) {
  for (const [status, error, repair, more = {}] of rows) {
    const r = await start(body);
    const at = `before ${JSON.stringify(repair)}: ${JSON.stringify(r.body).slice(0, 300)}`;
    assert.equal(r.status, status, at);
    if (error instanceof RegExp) assert.match(r.body.error, error, at); else assert.equal(r.body.error, error, at);
    assert.deepEqual(Object.fromEntries(Object.keys(more).map((k) => [k, r.body[k]])), more, at);
    assert.deepEqual(Object.keys(r.body).filter((k) => k !== 'error' && !(k in more)), [], `${at}: nothing else in the answer`);
    for (const [k, v] of Object.entries(repair)) { if (v === undefined) delete body[k]; else body[k] = v; }
  }
}
const TAGS = { tagDimensions: [{ key: 'cc', label: 'Cost centre', values: ['4410', '4420'], required: true }], enforceTags: true };
async function withTagRule(fn, tags = TAGS) {
  assert.equal((await send('POST', '/api/settings', tags)).status, 200);
  try { return await fn(); } finally { await send('POST', '/api/settings', { tagDimensions: [], enforceTags: false }); }
}
async function withTeamCap(fields, fn) {
  const write = (f) => writeTeamPolicyPrefs(projectKey(repo), { present: true, hasOrigin: true, docKnown: true, slug: 'acme/gateway', headSha: 'abc1234def',
    delegateTo: null, unknownSchema: false, warnings: [], checkedAt: new Date().toISOString(), acks: {},
    doc: { schema: 1, fields: f, workspaceRuns: f, catalogs: { guardrailSets: [], models: [] } } });
  write({ 'cost.totalLimitUsd': { kind: 'soft', value: 2, onBreach: 'pause', ...fields } });
  try { return await fn(); } finally { write({}); }
}

test('a draining server refuses a start before it looks at it', async () => {
  mod._testing.ctx.DRAIN.on = true;
  try {
    assert.deepEqual(await start({ noProject: 'yes' }), { status: 503, body: { error: 'draining', message: 'worca is stopping: start this again once it is back' } });
  } finally { mod._testing.ctx.DRAIN.on = false; }
});

test('the checks every target shares are asked in one order', async () => {
  await setTotalCostLimitUsd(4);
  const body = {
    noProject: 'yes', workspaceId: 'ws_x', projectDir: repo, presetId: 'nope', askThreadId: 'x', sameAsSource: 'yes', featureBranchSuggested: 'x',
    featureBranch: 'main', sourceBranch: 'main', scheduledFor: 'soon', source: { type: 'nope' }, requirements: [{ seq: 1 }], workflowId: 'wf_nope',
    memoryScope: 5, noMemory: 'x', pr: 'draft', nightMode: 'x', tags: ['a b!'], labels: 'x', guardrailsId: 5, mcpOptOut: 'x',
    allowUnguardedEngine: 'x', execEnv: 'mars', overlay: { nodes: 5 }, plan: 5,
  };
  try {
    await refusedInTurn(body, [
      [400, 'noProject must be true or false', { noProject: undefined }],
      [400, 'provide workspaceId OR projectDir, not both', { workspaceId: undefined }],
      [404, 'preset "nope" not found', { presetId: undefined }],
      [400, 'askThreadId and askCardId must be provided together', { askThreadId: undefined }],
      [400, 'sameAsSource must be true or false', { sameAsSource: undefined }],
      [400, 'featureBranchSuggested must be true or false', { featureBranchSuggested: undefined }],
      [400, 'the new branch and the source branch are both "main": to commit onto it, set sameAsSource (Run on the source branch); otherwise name another branch', { featureBranch: undefined }],
      [400, 'scheduledFor must be ISO 8601 with a UTC offset or Z, e.g. 2026-09-19T02:00:00+02:00', { scheduledFor: undefined }],
      [400, 'unknown source.type "nope"', { source: undefined }],
      [403, 'Requirements disabled', { requirements: undefined, plan: undefined }, { code: 'REQUIREMENTS_DISABLED' }],
      [400, 'prompt or promptMarkdown is required', { prompt: 'do it', plan: 5 }],
      [400, 'The workflow "wf_nope" no longer exists. Pick another one.', { workflowId: 'wf_workspace_scan' }],
      [400, 'the workspace scan starts from the Workspaces view', { workflowId: 'wf_default' }],
      [400, 'memoryScope must be "global" or "project"', { memoryScope: 'project' }],
      [400, 'memoryScope is only valid with the Memory defragment workflow (wf_memory_defrag)', { memoryScope: undefined }],
      [400, 'noMemory must be true or false', { noMemory: undefined }],
      [400, 'pr must be an object like { "open": "draft" }', { pr: undefined }],
      [400, 'nightMode must be true or false', { nightMode: undefined }],
      [400, 'tags: "a b!": a tag is key:value, for example client:acme', { tags: ['bare'] }],
      [400, 'tags: "bare": a tag is key:value, for example client:acme', { tags: undefined }],
      [400, 'labels: labels must be a list of strings', { labels: undefined }],
      [400, 'guardrailsId must be a string', { guardrailsId: 'gr_nope' }],
      [400, 'unknown guardrailsId "gr_nope"', { guardrailsId: undefined }],
      [400, 'mcpOptOut must be at most 100 "<setId>|<serverId>" or "<setId>|<skillId>" entries', { mcpOptOut: undefined }],
      [400, 'allowUnguardedEngine must be true or false', { allowUnguardedEngine: undefined }],
      [400, 'unknown execution environment "mars" (known: local, e2b, docker)', { execEnv: undefined }],
      [400, 'overlay.nodes must be an object keyed by node id', { overlay: { nodes: { n_nope: { model: 'x' } } } }],
      [400, 'node "n_nope" is not an agent node of workflow wf_default', { overlay: undefined }],
    ]);
    const over = await start(body);
    assert.deepEqual([over.status, over.body.error, Object.keys(over.body), over.body.budget.totalLimitUsd], [403, 'total cost limit reached', ['error', 'budget'], 4]);
  } finally { await setTotalCostLimitUsd(''); }
  await refusedInTurn(body, [[400, 'plan must be one of { artifact: { run, path } }, { file } or { text }.', { plan: undefined }]]);
});

test('a project: the folder, the branch, the prompt file, the team cap, the run it waits for, its tags and its engine, in that order', async () => {
  const inner = join(repo, 'inner');
  mkdirSync(inner, { recursive: true });
  const codes = (code, needsPolicyAck) => ({ code, needsPolicyAck });
  const body = { projectDir: inner, sourceBranch: 'no-such-branch', source: { type: 'markdown', promptFile: 'none.md' }, engine: 'codex', guardrailsId: 'normal', after: { kind: 'ticket', id: 'gone' } };
  await withTagRule(() => withTeamCap({ requireReason: true }, async () => {
    const nested = await start(body);
    assert.equal(nested.status, 400);
    assert.match(nested.body.error, /inner is inside the project "gateway".*Run on "gateway" instead\.$/);
    assert.deepEqual([nested.body.code, nested.body.partOf, Object.keys(nested.body)], ['NESTED_IN_REPO', 'gateway', ['error', 'code', 'repoRoot', 'partOf']]);
    body.projectDir = repo;
    await refusedInTurn(body, [
      [400, 'unknown or invalid sourceBranch: no-such-branch (not a local branch and not on the remote)', { sourceBranch: undefined }],
      [400, /^cannot read prompt file .*none\.md: ENOENT/, { source: undefined, prompt: 'do it' }],
    ]);
    const cap = await start(body);
    assert.deepEqual([cap.status, cap.body.error, cap.body.policy.cap], [403, 'team total cap reached ($5.00 >= $2.00 this month, acme/gateway)', 2]);
    assert.deepEqual(codes(cap.body.code, cap.body.needsPolicyAck), codes('team_total', true));
    assert.deepEqual(Object.keys(cap.body), ['error', 'code', 'policy', 'needsPolicyAck']);
    body.pastTeamCap = true;
    const why = await start(body);
    assert.deepEqual([why.status, why.body.error], [400, 'the team policy on acme/gateway requires a reason to continue past its total cap']);
    assert.deepEqual(codes(why.body.code, why.body.needsPolicyAck), codes('reason_required', false));
    body.policyReason = 'the release is today';
    const MISSING = 'Add Cost centre to start';
    await refusedInTurn(body, [
      [400, 'no run or scheduled run has id gone', { after: undefined }],
      [422, MISSING, { tags: ['cc:4410'] }, { fields: { tags: MISSING } }],
      [409, CODEX_REFUSED, { scheduledFor: inHours(2) }, { code: 'engine-refused', overridable: true, engines: ['codex'] }],
      [409, CODEX_REFUSED, {}, { code: 'engine-refused', overridable: true, engines: ['codex'] }],
    ]);
  }));
});

test('no project and a workspace: their own checks, in order', async () => {
  const engine = { code: 'engine-refused', overridable: true, engines: ['codex'] };
  const MISSING = 'Add Cost centre to start';
  await withTagRule(async () => {
    await refusedInTurn({ noProject: true, projectDir: repo, scheduledFor: 'x', source: { type: 'markdown', promptFile: 'none.md' }, memoryScope: 'project', noMemory: true, workflowId: 'wf_memory_defrag', engine: 'codex', guardrailsId: 'normal' }, [
      [400, 'provide one of projectDir, workspaceId or noProject', { projectDir: undefined }],
      [400, 'a run without a project cannot be scheduled yet', { scheduledFor: undefined }],
      [400, 'memoryScope needs a project', { memoryScope: 'global' }],
      [400, 'noMemory cannot be set on a Memory defragment run', { noMemory: undefined }],
      [400, /^cannot read prompt file .*none\.md: ENOENT/, { source: undefined, prompt: 'do it', memoryScope: undefined, workflowId: 'wf_default' }],
      [422, MISSING, { tags: ['cc:4410'] }, { fields: { tags: MISSING } }],
      [409, CODEX_REFUSED, {}, engine],
    ]);
    await refusedInTurn({ workspaceId: 'nope', prompt: 'do it', sourceBranch: '-x', sourceBranchByKey: { a: '-y' }, memoryScope: 'global', workflowId: 'wf_memory_defrag', after: { kind: 'ticket', id: 'gone' }, engine: 'codex', guardrailsId: 'normal' }, [
      [400, 'a memory defragment run targets one project, not a workspace', { memoryScope: undefined, workflowId: 'wf_default' }],
      [404, 'workspace not found', { workspaceId: 'wks-gone-00000000' }],
      [404, 'workspace not found', { workspaceId: ws.id }],
      [400, 'unknown or invalid sourceBranch: -x', { sourceBranch: undefined }],
      [400, 'unknown or invalid sourceBranch: -y', { sourceBranchByKey: undefined, prompt: undefined, source: { type: 'markdown', promptFile: 'none.md' } }],
      [400, /^cannot read prompt file .*none\.md: ENOENT/, { source: undefined, prompt: 'do it' }],
      [400, 'no run or scheduled run has id gone', { after: undefined }],
      [422, MISSING, { tags: ['cc:4410'] }, { fields: { tags: MISSING } }],
      [409, CODEX_REFUSED, { scheduledFor: inHours(2) }, engine],
      [409, CODEX_REFUSED, {}, engine],
    ]);
  });
  await withTeamCap({}, async () => {
    const cap = await start({ workspaceId: ws.id, prompt: 'do it', sourceBranch: '-x' });
    assert.deepEqual([cap.status, cap.body.error, cap.body.code, cap.body.needsPolicyAck], [403, 'team total cap reached ($5.00 >= $2.00 this month, acme/gateway)', 'team_total', true]);
    assert.deepEqual(Object.keys(cap.body), ['error', 'code', 'policy', 'needsPolicyAck']);
  });
});

test('past the team cap: who went on and why is kept, for a start and for a resume', async () => {
  const kept = () => Object.values(readTeamPolicyPrefs(projectKey(repo)).acks).map(({ by, reason }) => [by, reason]);
  await withTeamCap({}, async () => {
    started(await start({ projectDir: repo, prompt: 'x', pastTeamCap: true, policyReason: 'the release is today' }));
    assert.deepEqual(kept(), [[ANA, 'the release is today']]);
    started(await start({ projectDir: repo, prompt: 'x' }, BO));
  });
  await withTeamCap({}, async () => {
    const paused = (await seedPipeline(repo, { title: 'held', status: 'paused', resumePoint: graphResumePoint({ pipelineDir: repo }),
      branch: { source: 'main', feature: 'f', worktreeDir: tmpDir('run-start-tree-'), reusedExisting: false } })).id;
    const held = await send('POST', '/api/resume', { pipelineId: paused }, BO);
    assert.deepEqual([held.status, held.body.error, held.body.code, held.body.needsPolicyAck, Object.keys(held.body)],
      [403, 'team total cap reached ($5.00 >= $2.00 this month, acme/gateway)', 'team_total', true, ['error', 'code', 'policy', 'needsPolicyAck']]);
    assert.deepEqual(kept(), []);
    const on = await send('POST', '/api/resume', { pipelineId: paused, pastTeamCap: true, policyReason: 'agreed with Mara' }, BO);
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.deepEqual(kept(), [[BO, 'agreed with Mara']]);
    const said = getDb().prepare('SELECT text, actor FROM pipeline_events WHERE pipeline_id = ?').all(paused).map((e) => [e.text, e.actor]);
    assert.ok(said.some(([text, actor]) => text === 'Continued past the team total cap by bo@acme.test (reason: agreed with Mara).' && actor === BO), JSON.stringify(said));
  });
});

test('a Folder project: neither a start nor a resume looks for its team policy with git', async () => {
  const folder = gitDir('run-start-plain');
  await addProject({ name: 'plain', path: folder, vcs: 'none' });
  assert.equal(started(await start({ projectDir: folder, prompt: 'x' })).opts.workMode, 'folder');
  const paused = (await seedPipeline(folder, { title: 'held', status: 'paused', resumePoint: graphResumePoint({ pipelineDir: folder }), branch: { workMode: 'folder', runRootMode: 'detached' } })).id;
  const on = await send('POST', '/api/resume', { pipelineId: paused });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(readTeamPolicyPrefs(projectKey(folder)), null, 'nobody asked');
});

test('one live defragment per scope, whichever target asks for it', async () => {
  const live = { id: 'held-defrag', orch: { memoryScope: 'global', pause: () => ({}) }, projectDir: repo, kind: 'run', status: 'running', events: [], pendingQuestion: null };
  mod._testing.ctx.runs.set(live.id, live);
  try {
    for (const target of [{ projectDir: repo }, { noProject: true }]) {
      const r = await start({ ...target, prompt: 'tidy', workflowId: 'wf_memory_defrag', memoryScope: 'global' });
      assert.deepEqual(r, { status: 409, body: { error: 'a defragment run for this memory scope is already live', runId: 'held-defrag' } }, JSON.stringify(target));
    }
  } finally { mod._testing.ctx.runs.delete(live.id); }
});

test('a defragment on another engine starts although the pair names a Claude model', async () => {
  const pair = { model: 'claude-sonnet-5', effort: 'medium' };
  const { opts } = started(await start({ projectDir: repo, prompt: 'tidy', workflowId: 'wf_memory_defrag', memoryScope: 'project', ...pair, engine: 'codex', allowUnguardedEngine: true }));
  assert.equal(opts.claude.engine, 'codex');
});

test('neither a workspace scan nor a defragment brings a branch up to date first, even when the start asks for it', async () => {
  const sync = { syncBeforeStart: true };
  const enabled = async (body, fields = {}) => started(await startInside({ prompt: 'x', ...sync, ...body }, fields)).opts.sync.enabled;
  assert.equal(await enabled({ projectDir: repo }), true, 'any other run does');
  assert.equal(await enabled({ projectDir: repo, workflowId: 'wf_memory_defrag', memoryScope: 'project' }), false);
  const _workspaceScan = { id: ws.id, name: 'Shop', projectPaths: [repo, other], description: '' };
  assert.equal(await enabled({ workspaceId: ws.id, workflowId: 'wf_workspace_scan' }, { _workspaceScan }), false);
});

test('git installed while the server runs: a workspace start finds it and gives each Git member a branch', async (t) => {
  await withEnv({ WORCA_GIT: undefined }, async () => {
    t.after(() => gitTesting.reset());
    gitTesting.set({ available: false, reason: 'not-on-path', checkedAt: Date.now() - 61_000 });
    gitTesting.useProbe(async () => ({ available: true, path: '/usr/bin/git', version: '2.43.0', reason: 'ok', checkedAt: Date.now() }));
    const own = ownRunStart({ mcpWorkspaceTarget: () => null });
    const r = await own.startRun({ workspaceId: ws.id, prompt: 'x' }, { caller: callerOf(ANA) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { projects } = own.ctx.runs.get(r.body.runId).orch.opts.workspace;
    assert.deepEqual(projects.map((p) => p.workMode ?? 'git'), ['git', 'git']);
  });
});

test('a schedule with an agent pick stores the tags that the tag rule filled in', async () => {
  const [cc] = TAGS.tagDimensions;
  await withTagRule(async () => {
    const r = await start({ projectDir: repo, prompt: 'x', overlay: { nodes: { n_plan: { askQuestions: false } } }, scheduledFor: inHours(3) });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const { request } = getTicket(r.body.runId, { withRequest: true });
    assert.deepEqual([request.tags, request.overlay], [['cc:4420'], { nodes: { n_plan: { askQuestions: false } } }]);
  }, { ...TAGS, tagDimensions: [{ ...cc, default: '4420' }] });
});

test('a schedule made from a prompt file runs the text the file had then, although the file is gone when it starts', async () => {
  writeFileSync(join(repo, 'task.md'), 'Add a billing page');
  const made = await start({ projectDir: repo, source: { type: 'markdown', promptFile: 'task.md' }, scheduledFor: inHours(3) });
  assert.equal(made.status, 202, JSON.stringify(made.body));
  await rm(join(repo, 'task.md'));
  const now = await send('POST', `/api/schedules/${made.body.runId}/run-now`, {});
  assert.equal(now.body.status, 'fired', JSON.stringify(now.body));
  assert.equal(started(now).opts.source.promptText, 'Add a billing page');
});

test('a run after another run that is moved to a time follows the missed-run settings it was made with', async (t) => {
  assert.equal((await send('POST', '/api/settings', { schedule: { ifMissed: 'skip', graceMin: 45 } })).status, 200);
  t.after(() => send('POST', '/api/settings', { schedule: { ifMissed: null, graceMin: null } }));
  const made = await start({ projectDir: repo, prompt: 'x', after: { kind: 'pipeline', id: earlier } });
  assert.equal(made.status, 202, JSON.stringify(made.body));
  const moved = await send('PATCH', `/api/schedules/${made.body.runId}`, { scheduledFor: inHours(3) });
  assert.deepEqual([moved.status, moved.body.item?.ifMissed, moved.body.item?.graceMin], [200, 'skip', 45], JSON.stringify(moved.body));
});

const PLAN = '# Billing page\n\nAdd a billing page to settings. It lists invoices.\n';
async function keysOf(fn) {
  const from = built.length;
  const r = await fn();
  assert.ok(r.status === 200 || r.status === 202, JSON.stringify(r.body));
  assert.equal(built.length, from + 1, 'one run was built and asked');
  const opts = built[from];
  return [Object.keys(opts).sort().join(' '), Object.keys(opts.claude).sort().join(' ')];
}

test('the options a run is built with, for each target, with nothing asked and with everything asked', async () => {
  const less = { prompt: 'do it' };
  const optOut = { mcpOptOut: ['general|manual:pg', 'general|manual:gone'] };
  const more = { promptMarkdown: 'do it', title: 'Billing', tags: ['client:acme'], labels: ['web'], nightMode: true, humanInLoop: false, rerunOf: earlier,
    overlay: { nodes: { n_plan: { askQuestions: false } } }, engine: 'codex', allowUnguardedEngine: true, ...optOut };
  const inside = { _startedBy: 'watch', _prWatchRunId: 'w1', _reportTo: { plugin: 'p', taskId: 't' }, _roundOf: { pipelineId: 'p1', round: 2 } };
  const ticket = { id: '00000001-0000-4000-8000-000000000001', scheduleId: null, runAt: inHours(0) };
  const stored = { internal: { auto: true, model: 'claude-sonnet-5', permissionMode: 'plan', startedBy: ANA } };
  const at = { scheduledFor: inHours(3) };
  const folder = tmpDir('run-start-folder-');
  await addProject({ name: 'notes', path: folder, vcs: 'none' });
  const RUN = 'agentsDir claude extras guardrailsId humanInLoop prompt startedBy startedBySource tags title workflowId';
  const NO_PROJECT = `${RUN} pipelineId projectDir projectKey workMode`;
  const WORKSPACE = `${RUN} branch labels prAuto sync workspace`;
  const PROJECT = `${RUN} branch labels prAuto projectDir sync workMode`;
  const ASKED = 'agentsDir claude guardrailsId mcpOptOut prompt title workflowId';
  const ALL = 'mcpOptOut nightMode overlay rerunOf runSetup source';
  const INSIDE = 'auto prWatchRunId reportTo';
  const HELD = 'mock permissionMode'; const ENGINE = 'allowUnguardedEngine engine mock';
  const defrag = { projectDir: repo, prompt: 'tidy', workflowId: 'wf_memory_defrag', memoryScope: 'project', model: 'claude-sonnet-5', effort: 'medium' };
  const planned = { plan: { text: PLAN }, workflowId: 'wf_auto' };
  const fired = (n) => ({ ...inside, _internal: { ticket: { ...ticket, id: `${ticket.id.slice(0, -1)}${n}` } } });
  const rows = [
    ['no project', () => start({ noProject: true, ...less }), `${NO_PROJECT} runSetup`, HELD],
    ['no project, all', () => start({ noProject: true, ...more, noMemory: true }), `${NO_PROJECT} ${ALL} noMemory`, `${ENGINE} permissionMode`],
    ['no project, defragment', () => start({ ...defrag, projectDir: undefined, noProject: true, memoryScope: 'global' }), `${NO_PROJECT} memoryScope`, `${HELD} effort model`],
    ['no project, a plan', () => start({ noProject: true, ...planned }), `${NO_PROJECT} planRef runSetup`, HELD],
    ['no project, a test try', () => startInside({ noProject: true, ...less }, { _workflowTest: { use: 'draft' } }), `${NO_PROJECT} noMemory runSetup testConnectors titleLocked workflowTest workflowUse`, HELD],
    ['workspace', () => start({ workspaceId: ws.id, ...less }), `${WORKSPACE} runSetup`, HELD],
    ['workspace, all', () => startInside({ workspaceId: ws.id, ...more, ...stored }, fired(1)), `${WORKSPACE} ${ALL} ${INSIDE}`, `${ENGINE} model permissionMode`],
    ['workspace, a plan', () => start({ workspaceId: ws.id, ...planned }), `${WORKSPACE} planRef runSetup titleLocked`, HELD],
    ['workspace, scheduled', () => start({ workspaceId: ws.id, ...less, ...at }), `${ASKED} workspace`, 'mock'],
    ['workspace, scheduled, all', () => start({ workspaceId: ws.id, ...more, ...at }), `${ASKED} overlay workspace`, ENGINE],
    ['project', () => start({ projectDir: repo, ...less }), `${PROJECT} runSetup`, HELD],
    ['project, all', () => startInside({ projectDir: repo, ...more, ...stored, noMemory: true, execEnv: 'e2b' }, fired(2)), `${PROJECT} ${ALL} ${INSIDE} execEnv noMemory`, `${ENGINE} model permissionMode`],
    ['project, a plan', () => start({ projectDir: repo, ...planned }), `${PROJECT} planRef runSetup titleLocked`, HELD],
    ['project, defragment', () => start(defrag), `${PROJECT} memoryScope`, `${HELD} effort model`],
    ['a folder', () => start({ projectDir: folder, ...less }), `${PROJECT} projectKey runSetup`, HELD],
    ['project, scheduled', () => start({ projectDir: repo, ...less, ...at }), `${ASKED} projectDir workMode`, 'mock'],
    ['project, scheduled, all', () => start({ projectDir: repo, ...more, ...at, execEnv: 'e2b' }), `${ASKED} execEnv overlay projectDir workMode`, ENGINE],
    ['project, defragment, scheduled', () => start({ ...defrag, ...at }), `${ASKED} memoryScope projectDir workMode`, 'mock'],
    ['a folder, scheduled', () => start({ projectDir: folder, ...less, ...at }), `${ASKED} projectDir projectKey workMode`, 'mock'],
  ];
  const sorted = (names) => names.split(' ').sort().join(' ');
  for (const [name, fn, options, claude] of rows) assert.deepEqual(await keysOf(fn), [sorted(options), sorted(claude)], name);
});

test('what only the server may say: each field of an in-process start reaches the run', async () => {
  const id = (n) => `0000000${n}-0000-4000-8000-0000000000aa`;
  const file = join(tmpDir('run-start-files-'), 'notes.md');
  writeFileSync(file, 'notes');
  const issue = { type: 'github', kind: 'issue', repo: 'acme/gateway', number: 7, url: 'https://github.com/acme/gateway/issues/7', title: 'Seven', prompt: 'fix it' };
  const at = inHours(0);
  const body = { projectDir: repo, prompt: 'do it' };
  const rows = [
    ['_startedBy', body, { _startedBy: 'watch', _startedBySource: 'operator' }, ({ opts, entry }) => [opts.startedBy, opts.startedBySource, entry.startedBy], ['watch', 'operator', 'watch']],
    ['_startedBy, no source', body, { _startedBy: 'requirements' }, ({ opts }) => [opts.startedBy, opts.startedBySource], ['requirements', null]],
    ['_runId', body, { _runId: id(1) }, ({ entry }) => entry.id, id(1)],
    ['_prWatchRunId', body, { _prWatchRunId: 'w1' }, ({ opts }) => [opts.prWatchRunId, opts.prAuto.exempt], ['w1', 'pr-watch']],
    ['_startedBy: pr-watch', body, { _startedBy: 'pr-watch' }, ({ opts }) => [opts.startedBy, opts.prAuto.exempt], ['pr-watch', 'pr-watch']],
    ['_resolveOf', body, { _resolveOf: { runId: 'r1', member: 'k1' } }, ({ opts }) => [opts.branch.resolves, opts.prAuto.exempt], [{ runId: 'r1', member: 'k1' }, 'resolve']],
    ['_resolveOf, no member', body, { _resolveOf: { runId: 'r1' } }, ({ opts }) => opts.branch.resolves, { runId: 'r1', member: null }],
    ['_resolveOf, not one', body, { _resolveOf: { runId: 5 } }, ({ opts }) => ['resolves' in opts.branch, 'exempt' in opts.prAuto], [false, false]],
    ['_roundOf', body, { _roundOf: { pipelineId: 'p1', round: 2 } }, ({ opts }) => [opts.branch.roundOf, opts.prAuto.exempt], [{ pipelineId: 'p1', round: 2 }, 'round']],
    ['_roundOf, not one', body, { _roundOf: { round: 2 } }, ({ opts }) => 'roundOf' in opts.branch, false],
    ['_mergeIn', body, { _mergeIn: { ref: 'origin/main', more: 1 } }, ({ opts }) => opts.branch.mergeIn, { ref: 'origin/main' }],
    ['_mergeIn, not one', body, { _mergeIn: { ref: 5 } }, ({ opts }) => 'mergeIn' in opts.branch, false],
    ['_reportTo', body, { _reportTo: { plugin: 'jira', taskId: 'P-1' } }, ({ opts }) => opts.reportTo, { plugin: 'jira', taskId: 'P-1' }],
    ['_reportTo, not one', body, { _reportTo: { plugin: 'jira' } }, ({ opts }) => 'reportTo' in opts, false],
    ['_extrasPaths', { ...body, extras: [{ name: 'own.md', dataBase64: 'eA==' }] }, { _extrasPaths: [file, '/gone/away.md', 5] }, ({ opts }) => opts.extras, [file]],
    ['_automation', { projectDir: repo, source: issue }, { _automation: true }, ({ opts }) => [opts.source.type, opts.source.url, opts.prAuto.exempt], ['github', issue.url, 'automation']],
    ['_cardStart', { ...body, guardrailsId: 'permissive' }, { _cardStart: true }, ({ opts }) => [opts.guardrailsId, /Normal, not Permissive/.test(opts.guardrailsNote)], ['normal', true]],
    ['_workflowTest', { noProject: true, prompt: 'do it' }, { _workflowTest: { use: 'draft', connectors: 'real' } }, ({ opts, entry }) => [opts.workflowUse, opts.testConnectors, entry.isTest], ['draft', 'real', true]],
    ['_internal', { ...body, internal: { startedBy: BO, startedBySource: 'header', extrasPaths: [file, '/gone/away.md'] } }, { _internal: { ticket: { id: id(2), scheduleId: 'sch_1', runAt: at } }, _runId: id(3) },
      ({ entry, opts }) => [entry.id, entry.ticketId, entry.scheduleId, entry.scheduledFor, opts.startedBy, opts.startedBySource, opts.extras], [id(2), id(2), 'sch_1', at, BO, 'header', [file]]],
    ['_internal, run now', { ...body, internal: { startedBy: BO } }, { _internal: { ticket: { id: id(4), runAt: at }, runNowBy: ANA, runNowBySource: 'header' }, _startedBy: 'nobody' }, ({ entry, opts }) => [entry.scheduleId, opts.startedBy], [null, ANA]],
    ['_workspaceScan', { workspaceId: ws.id, prompt: 'scan', workflowId: 'wf_workspace_scan' }, { _workspaceScan: { id: ws.id, name: 'Shop as scanned', projectPaths: [repo, other], description: '', models: { mapper: 'x' } } },
      ({ opts }) => [opts.workspace.name, opts.scanModels, opts.prAuto.exempt, 'runSetup' in opts], ['Shop as scanned', { mapper: 'x' }, 'no-work', false]],
  ];
  for (const [name, b, fields, read, want] of rows) assert.deepEqual(read(started(await startInside({ ...b }, fields))), want, name);

  assert.equal((await startInside({ projectDir: repo, source: issue })).body.error, 'unknown source.type "github"', 'without the field an issue is refused');
  const refused = await startInside({ projectDir: repo, prompt: 'x' }, { _workflowTest: { use: 'draft' } });
  assert.deepEqual([refused.status, refused.body.error], [400, "a test try runs without a project, or in Worca's copy of one"]);
});

test('what the answer to a start holds', async () => {
  const only = async (r) => { started(r); return Object.keys(r.body); };
  assert.deepEqual(await only(await start({ projectDir: repo, prompt: 'x' })), ['runId']);
  assert.deepEqual(await only(await start({ workspaceId: ws.id, prompt: 'x' })), ['runId']);
  const none = await start({ noProject: true, prompt: 'x' });
  assert.deepEqual([await only(none), none.body.pipelineId], [['runId', 'pipelineId'], started(none).entry.pipelineId]);
  const scan = await startInside({ workspaceId: ws.id, title: 'Scan', prompt: 'scan', workflowId: 'wf_workspace_scan' }, { _workspaceScan: { id: ws.id, name: 'Shop', projectPaths: [repo, other], description: '' } });
  const { entry } = started(scan);
  assert.deepEqual(scan.body, { runId: entry.id, workspaceId: ws.id, title: 'Scan', projectDir: entry.projectDir, projectNames: entry.projectNames });
  assert.equal(entry.projectNames.length, 2);
  const queued = await start({ projectDir: repo, prompt: 'x', scheduledFor: inHours(3) });
  assert.deepEqual([queued.status, queued.body.status], [202, 'scheduled'], JSON.stringify(queued.body));
});

test('an HTTP body cannot say what only the server may say', async () => {
  const inside = { startedBy: 'pr-watch', startedBySource: 'operator', runId: 'mine', prWatchRunId: 'w1', resolveOf: { runId: 'r1' }, roundOf: { pipelineId: 'p1' }, mergeIn: { ref: 'x' },
    reportTo: { plugin: 'p', taskId: 't' }, extrasPaths: ['/etc/hosts'], automation: true, cardStart: true, workflowTest: { use: 'draft' }, scan: { id: 'x', projectPaths: [] },
    workspaceScan: { id: 'x', projectPaths: [] }, internal: { auto: true, startedBy: BO, extrasPaths: ['/etc/hosts'] }, scheduled: { ticket: { id: 'mine' } }, caller: { name: BO, source: 'header' }, viewer: BO };
  const body = { projectDir: repo, prompt: 'x', ...inside, origin: inside, ...Object.fromEntries(Object.entries(inside).map(([k, v]) => [`_${k}`, v])) };
  const { entry, opts } = started(await start(body));
  assert.notEqual(entry.id, 'mine');
  assert.deepEqual([opts.startedBy, opts.startedBySource, opts.extras, opts.branch, 'exempt' in opts.prAuto], [ANA, 'header', [], { source: null, feature: null }, false]);
  for (const k of ['prWatchRunId', 'reportTo', 'auto', 'scanModels', 'workflowTest', 'guardrailsNote']) assert.equal(k in opts, false, k);
  assert.deepEqual(['ticketId' in entry, 'isTest' in entry], [false, false]);
});

test('two people: each start carries its own name and reads its own presets', async () => {
  const made = await send('POST', '/api/presets', { name: 'Mine', scope: { kind: 'global' }, setup: { workflowId: 'wf_default' }, basis: { projectDir: repo } }, ANA);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const presetId = made.body.preset?.id ?? made.body.id;
  const body = { projectDir: repo, prompt: 'x', presetId };
  const { opts, entry } = started(await start(body, ANA));
  assert.deepEqual([opts.startedBy, opts.startedBySource, entry.startedBy], [ANA, 'header', ANA]);
  assert.deepEqual(await start(body, BO), { status: 404, body: { error: `preset "${presetId}" not found` } });
  assert.equal(started(await start({ projectDir: repo, prompt: 'x' }, BO)).opts.startedBy, BO);
  const tidy = started(await send('POST', `/api/memory/projects/${projectKey(repo)}/defragment`, {}, BO));
  assert.deepEqual([tidy.opts.startedBy, tidy.opts.startedBySource], [BO, 'header'], 'the tidy-up of the Memory page is its own');
  const ticket = { id: '00000009-0000-4000-8000-0000000000aa', runAt: inHours(0) };
  started(await startInside({ ...body, internal: { presetOwner: ANA, startedBy: ANA } }, { _internal: { ticket } }));
  assert.equal((await startInside({ ...body, internal: { presetOwner: BO, startedBy: ANA } }, { _internal: { ticket } })).status, 404);
});

test('the tag rule holds for a person, whatever their name, and not for what the server starts itself', async () => {
  const body = { projectDir: repo, prompt: 'x' };
  const ticket = (n) => ({ ticket: { id: `0000000${n}-0000-4000-8000-0000000000bb`, runAt: inHours(0) } });
  await withTagRule(async () => {
    const MISSING = { status: 422, body: { error: 'Add Cost centre to start', fields: { tags: 'Add Cost centre to start' } } };
    for (const who of [ANA, 'pr-watch', 'requirements', 'local']) assert.deepEqual(await start(body, who), MISSING, who);
    assert.deepEqual(await startInside(body, {}, { 'x-test-user': 'pr-watch' }), MISSING);
    assert.deepEqual(await startInside(body, { _startedBy: 'requirements' }), MISSING);
    for (const [fields, b = body] of [
      [{ _startedBy: 'pr-watch' }], [{ _prWatchRunId: 'w1' }], [{ _resolveOf: { runId: 'r1' } }], [{ _automation: true }], [{ _cardStart: true }], [{ _internal: ticket(1) }],
      [{ _workflowTest: { use: 'draft' } }, { noProject: true, prompt: 'x' }],
      [{ _workspaceScan: { id: ws.id, name: 'Shop', projectPaths: [repo, other], description: '' } }, { workspaceId: ws.id, prompt: 'x', workflowId: 'wf_workspace_scan' }],
    ]) started(await startInside({ ...b }, fields));
    started(await start({ ...body, workflowId: 'wf_memory_defrag', memoryScope: 'project' }));
    assert.match((await start({ ...body, tags: ['spike'] })).body.error, /a tag is key:value/);
    assert.deepEqual(started(await startInside({ ...body, tags: ['spike'], labels: ['ok', ''] }, { _startedBy: 'pr-watch' })).opts.tags, ['spike']);
  });
});

test('a run that ends or fails: its entry, the frames tabs get, and the run that never came to be', async (t) => {
  const frames = [];
  const sock = { readyState: 1, OPEN: 1, bufferedAmount: 0, send: (m) => frames.push(JSON.parse(m)) };
  mod._testing.ctx.sockets.add(sock);
  t.after(() => { mod._testing.ctx.sockets.delete(sock); run = () => new Promise(() => {}); });
  const about = (runId) => frames.filter((x) => x.runId === runId && x.type === 'error').map((x) => x.message);
  const settled = (runId) => frames.some((x) => x.type === 'pipelines-changed' && x.settledRunId === runId);
  run = async () => { throw new Error('no disk'); };
  const failed = started(await start({ projectDir: repo, prompt: 'x' })).entry;
  await failed.launch;
  assert.deepEqual([failed.status, failed.settled, failed.events.at(-1)], ['error', true, { runId: failed.id, type: 'error', message: 'no disk' }]);
  assert.deepEqual([about(failed.id), settled(failed.id)], [['no disk'], true]);
  const hidden = started(await startInside({ noProject: true, prompt: 'x' }, { _workflowTest: { use: 'draft' } })).entry;
  await hidden.launch;
  assert.deepEqual([hidden.status, about(hidden.id), settled(hidden.id)], ['error', [], true]);
  run = async () => {};
  const ended = started(await start({ projectDir: repo, prompt: 'x' })).entry;
  await ended.launch;
  assert.deepEqual([ended.status, ended.settled, about(ended.id), settled(ended.id)], ['starting', true, [], true]);
  const count = mod._testing.ctx.runs.size;
  const refused = await startInside({ noProject: true, prompt: 'x' }, { _workflowTest: { use: 'draft', onOrch: () => { throw new Error('the test is over'); } } });
  assert.deepEqual([refused.status, refused.body], [500, { error: 'the test is over' }]);
  assert.equal(mod._testing.ctx.runs.size, count);
});

function card(state, more = {}) {
  const { id } = store.createThread({});
  const cardId = `card_${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
  store.appendMessage(id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state, card: { title: 'x', brief: 'x' }, ...more }] });
  return { askThreadId: id, askCardId: cardId };
}

test('a chat card taken while its start is checked: the start is withdrawn', async () => {
  const link = card('proposed');
  const body = { projectDir: repo, prompt: 'x', sourceBranch: undefined, ...link };
  const set = mod._testing.ctx.runs.set;
  let seen = null;
  mod._testing.ctx.runs.set = function (id, entry) { seen = id; store.updateCardBlock(link.askThreadId, link.askCardId, { state: 'dismissed' }); return set.call(this, id, entry); };
  let r;
  try { r = await start(body); } finally { delete mod._testing.ctx.runs.set; }
  assert.deepEqual([r.status, r.body], [409, { error: 'card is no longer proposed (dismissed)' }]);
  assert.ok(seen, 'the run was registered');
  assert.equal(mod._testing.ctx.runs.has(seen), false, 'and taken back');

  const ok = card('proposed');
  const { entry } = started(await start({ ...body, ...ok }));
  const block = store.findCard(ok.askThreadId, ok.askCardId).block;
  assert.deepEqual([block.state, block.runId], ['started', entry.id]);
  assert.equal((await start({ ...body, ...ok })).status, 409, 'a card starts one run');
});

async function heldAtEngineCheck(count, fn) {
  let go; const passed = new Promise((r) => { go = r; });
  let allIn; const reached = new Promise((r) => { allIn = r; });
  let asked = 0;
  const gate = RunHarness.prototype.engineStartRefusal;
  RunHarness.prototype.engineStartRefusal = async function (...a) {
    const refusal = await gate.apply(this, a);
    asked += 1;
    if (asked === count) allIn();
    if (asked <= count) await passed;
    return refusal;
  };
  try { return await fn({ reached, go }); } finally { go(); RunHarness.prototype.engineStartRefusal = gate; }
}

test('two starts of one chat card that pass every check at the same moment launch one run', async () => {
  const body = { projectDir: repo, prompt: 'x', ...card('proposed') };
  await heldAtEngineCheck(2, async ({ reached, go }) => {
    const both = [start(body), start(body)];
    await reached;
    go();
    const answers = await Promise.all(both);
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409], JSON.stringify(answers));
    assert.equal(answers.find((r) => r.status === 409).body.error, 'card is no longer proposed (started)');
  });
  assert.equal(mod._testing.ctx.runs.size, 1);
});

test('a card run whose review comments cannot be linked: the chat still follows the run, and the comments stay with the card', async (t) => {
  const link = card('proposed');
  const patchText = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-a\n+b\n';
  const comment = addDiffComment({ storeKey: projectKey(repo), pipelineId: earlier, patchText, path: 'a.js', side: 'new', line: 1, body: 'rename it', author: 'user' });
  assert.equal(setPendingCardComments(link.askCardId, [comment.id]), 1);
  getDb().exec("CREATE TEMP TRIGGER no_comment_ids BEFORE UPDATE OF comment_ids ON ask_run_links BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  t.after(() => getDb().exec('DROP TRIGGER no_comment_ids'));
  const said = t.mock.method(console, 'error', () => {});
  const followed = [];
  const own = ownRunStart({ flipCard: store.updateCardBlock, attachAskFollower: (orch, to) => { followed.push(to); } });
  const r = await own.startRun({ projectDir: repo, prompt: 'x', ...link }, { caller: callerOf(ANA) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(said.mock.calls.map((c) => c.arguments.join(' ')).join(), /handoff failed: disk full/);
  assert.deepEqual(followed, [{ threadId: link.askThreadId, runId: r.body.runId, cardId: link.askCardId }]);
  assert.deepEqual(peekPendingCardComments(link.askCardId), [comment.id]);
});

test('a scheduled card run with no branch still fires after its project was set to require one', async (t) => {
  writeProjectSettings({ projectDir: repo }, { 'chat.sourceBranch': 'require' });
  t.after(() => writeProjectSettings({ projectDir: repo }, { 'chat.sourceBranch': null }));
  const body = { projectDir: repo, prompt: 'x' };
  assert.equal((await start({ ...body, ...card('proposed') })).body.code, 'source-branch-required', 'a person is asked for the branch');
  const ticket = { id: '0000000c-0000-4000-8000-0000000000aa', scheduleId: null, runAt: inHours(0) };
  const { entry } = started(await startInside({ ...body, ...card('scheduled', { runId: ticket.id }) }, { _internal: { ticket } }));
  assert.equal(entry.id, ticket.id);
});

function ownRunStart({ deps = {}, ...over } = {}) {
  const told = [];
  const tell = (name, back) => (...args) => { told.push([name, ...args]); return back; };
  const ctx = createServerContext();
  const { memoryScopeKey, holdDefragScope } = createLiveRuns(ctx);
  provide(ctx, {
    designBuilds: { frameOwner: () => undefined }, DRAIN: { on: false }, DRAIN_REFUSAL: { error: 'draining' }, AGENTS_DIR: null,
    serverMockMode: () => true, parseMcpOptOut: () => ({ list: null }), knownMcpOptOut: async () => [], runSetupOf: async () => null,
    writeExtras: async () => [], memoryScopeKey, holdDefragScope, subscribe: (orch, name, fn) => orch.on(name, fn),
    chatActorReq: (email) => ({ headers: {}, worcaUser: { email } }), wireRun: tell('wired'), announceRun: tell('announced'),
    syncKeepAwake: tell('awake'), broadcastFor: tell('frame'), resolvePending: tell('question closed'), afterRunSettled: tell('settled'), ...over,
  });
  ctx.broadcast = tell('to all');
  return { ctx, told, ...createRunStart(ctx, { requirementsRunSummary: () => null, brokerRefusalFor: async () => null, ...deps }) };
}
const callerOf = (name, source = 'header') => ({ name, source });
const turn = () => new Promise((r) => setImmediate(r));

test('startRun needs no server and no request: a body, an origin and a small context', async () => {
  const own = ownRunStart();
  const body = { projectDir: repo, prompt: 'do it', tags: ['client:acme', 'client:acme'], sourceBranch: undefined };
  const r = await own.startRun(body, { caller: callerOf(ANA), runId: 'given-id', prWatchRunId: 'w1' });
  assert.deepEqual(r, { status: 200, body: { runId: 'given-id' } });
  const entry = own.ctx.runs.get('given-id');
  assert.deepEqual([entry.orch.opts.startedBy, entry.orch.opts.startedBySource, entry.orch.opts.prWatchRunId], [ANA, 'header', 'w1']);
  assert.deepEqual(own.told.map(([name]) => name), ['wired', 'announced'], 'registered, wired and announced once');
  assert.deepEqual(body.tags, ['client:acme'], 'the body itself is put right: a schedule stores it');
  assert.equal(mod._testing.ctx.runs.has('given-id'), false, 'the server knows nothing of it');
  const shared = { projectDir: repo, prompt: 'x' };
  assert.equal((await own.startRun(shared, { caller: callerOf(ANA), startedBy: 'watch', startedBySource: 'operator', runId: 'b' })).status, 200);
  assert.deepEqual([own.ctx.runs.get('b').orch.opts.startedBy, own.ctx.runs.get('b').orch.opts.startedBySource], ['watch', 'operator']);
  assert.equal((await own.startRun({ ...shared }, { caller: callerOf('pr-watch'), runId: 'c' })).status, 200);
  assert.deepEqual([own.ctx.runs.get('c').orch.opts.startedBy, 'exempt' in own.ctx.runs.get('c').orch.opts.prAuto], ['pr-watch', false], 'its pull request is opened like anybody\'s');

  assert.deepEqual(await own.startRun(undefined, { caller: callerOf(ANA) }), { status: 400, body: { error: 'provide one of projectDir, workspaceId or noProject' } });
  const broken = ownRunStart({ runSetupOf: async () => { throw new Error('no such column'); } });
  assert.deepEqual(await broken.startRun({ projectDir: repo, prompt: 'x' }, { caller: callerOf(ANA) }), { status: 500, body: { error: 'no such column' } }, 'an error is an answer, not a throw');
  assert.equal(broken.ctx.runs.size, 0);
});

test('one defragment per memory scope: a start holds the scope while it is checked, and a failed start lets go of it', async () => {
  let go; const checked = new Promise((r) => { go = r; });
  let bothIn; const waiting = new Promise((r) => { bothIn = r; });
  let asked = 0;
  let mcp = async () => { asked += 1; if (asked === 2) bothIn(); await checked; return []; };
  const own = ownRunStart({ knownMcpOptOut: () => mcp() });
  const target = { a: { projectDir: repo }, b: { projectDir: other }, none: { noProject: true } };
  const defrag = (runId, at, memoryScope) => own.startRun({ ...target[at], prompt: 'tidy up', workflowId: 'wf_memory_defrag', memoryScope, sourceBranch: undefined }, { caller: callerOf(ANA), runId });
  const first = defrag('first', 'a', 'global');
  const inRepo = defrag('in-repo', 'a', 'project');
  await waiting;
  const late = Promise.all([defrag('second', 'b', 'global'), defrag('third', 'none', 'global'), defrag('fourth', 'a', 'project')]);
  const refusal = (runId) => ({ status: 409, body: { error: 'a defragment run for this memory scope is already live', runId } });
  const answers = await Promise.race([late, new Promise((r) => { setTimeout(r, 2000, 'they wait too'); })]);
  assert.deepEqual(answers, [refusal('first'), refusal('first'), refusal('in-repo')], 'each names the start that has the scope');
  go();
  assert.deepEqual((await Promise.all([first, inRepo])).map((r) => r.status), [200, 200], 'another scope is not held back');
  assert.deepEqual([...own.ctx.runs.keys()].sort(), ['first', 'in-repo']);
  assert.deepEqual(await defrag('fifth', 'b', 'global'), refusal('first'), 'and now it is the live run that has it');

  for (const [at, scope] of [['none', 'global'], ['b', 'project']]) {
    own.ctx.runs.clear();
    mcp = async () => { throw new Error('no such column'); };
    assert.equal((await defrag('broken', at, scope)).status, 500);
    mcp = async () => [];
    const gate = RunHarness.prototype.engineStartRefusal;
    RunHarness.prototype.engineStartRefusal = async () => ({ error: 'not on this engine', engines: [] });
    try { assert.equal((await defrag('refused', at, scope)).status, 409); } finally { RunHarness.prototype.engineStartRefusal = gate; }
    assert.equal((await defrag('next', at, scope)).status, 200);
  }
});

test('a second defragment of a scope is refused while the engine check of the first is still out', async () => {
  const own = ownRunStart();
  const defrag = (runId, projectDir) => own.startRun({ projectDir, prompt: 'tidy up', workflowId: 'wf_memory_defrag', memoryScope: 'global' }, { caller: callerOf(ANA), runId });
  await heldAtEngineCheck(1, async ({ reached, go }) => {
    const first = defrag('first', repo);
    await reached;
    const second = await defrag('second', other);
    assert.deepEqual([second.status, second.body.runId], [409, 'first']);
    go();
    assert.equal((await first).status, 200);
  });
  assert.deepEqual([...own.ctx.runs.keys()], ['first']);
});

test('the key a start needs is asked of the caller, and of nobody for one that is no shared sign-in', async (t) => {
  process.env.WORCA_MOCK = '';
  t.after(() => { process.env.WORCA_MOCK = '1'; });
  const asked = [];
  const own = ownRunStart({ serverMockMode: () => false, deps: { brokerRefusalFor: async (personOf, models) => { asked.push([personOf(), models]); return personOf() === BO ? 'Add your own key first' : null; } } });
  const body = { projectDir: repo, prompt: 'x', model: ' claude-sonnet-5 ', guardrailsId: 5 };
  const past = { status: 400, body: { error: 'guardrailsId must be a string' } };
  assert.deepEqual(await own.startRun(body, { caller: callerOf(BO) }), { status: 409, body: { error: 'Add your own key first', code: 'credential-missing' } });
  assert.deepEqual(await own.startRun(body, { caller: callerOf(ANA) }), past);
  assert.deepEqual(await own.startRun(body, { caller: callerOf(BO, 'local') }), past);
  assert.deepEqual(await own.startRun(body, { caller: callerOf(ANA), startedBy: BO, startedBySource: 'header' }), past, 'the caller pays, whatever name the run gets');
  assert.deepEqual(asked, [[BO, ['claude-sonnet-5']], [ANA, ['claude-sonnet-5']], [null, ['claude-sonnet-5']], [ANA, ['claude-sonnet-5']]]);
  const fired = { ticket: { id: '0000000a-0000-4000-8000-0000000000aa', runAt: inHours(0) } };
  assert.deepEqual(await own.startRun(body, { caller: callerOf(BO), scheduled: fired }), past, 'a fired ticket was checked when it was made');
  assert.equal(asked.length, 4);
});

test('what an in-process start adds becomes its origin: each _x as x, and nothing else', () => {
  const caller = callerOf(ANA);
  const drop = () => {};
  const given = { _startedBy: 1, _startedBySource: 2, _runId: 3, _prWatchRunId: 4, _internal: 5, _workspaceScan: 6, _workflowTest: 7, _resolveOf: 8, _roundOf: 9, _mergeIn: 10, _reportTo: 11, _extrasPaths: 12, _automation: 13, _cardStart: 14 };
  const want = { startedBy: 1, startedBySource: 2, runId: 3, prWatchRunId: 4, scheduled: 5, scan: 6, workflowTest: 7, resolveOf: 8, roundOf: 9, mergeIn: 10, reportTo: 11, extrasPaths: 12, automation: 13, cardStart: 14 };
  assert.deepEqual(originFrom(caller, { ...given, _dropOnceCopied: drop, _caller: callerOf(BO), body: {}, headers: {}, startedBy: BO }), { ...want, caller });
  assert.deepEqual(originFrom(caller, {}), { caller });
});

test('a start in somebody\'s name: its caller, its origin, and the copied files that go once the run has its own', async (t) => {
  const own = ownRunStart();
  let end; run = () => new Promise((r) => { end = r; });
  t.after(() => { run = () => new Promise(() => {}); });
  const dropped = [];
  const as = (body, name) => own.startRunAs({ headers: { 'x-test-user': ANA }, _startedBy: BO }, body, { _roundOf: { pipelineId: 'p1' }, _dropOnceCopied: () => { dropped.push(name); } });
  const started1 = await as({ projectDir: repo, prompt: 'x' }, 'copied');
  const { orch, launch } = own.ctx.runs.get(started1.body.runId);
  assert.deepEqual([orch.opts.startedBy, orch.opts.startedBySource, orch.opts.branch.roundOf], [ANA, 'header', { pipelineId: 'p1' }]);
  orch.emit('state', {});
  assert.deepEqual(dropped, [], 'the run has no folder yet');
  orch.pipeline = { dir: '/runs/x' };
  orch.emit('state', {});
  assert.deepEqual(dropped, ['copied']);
  end(); await launch; await turn();
  assert.deepEqual(dropped, ['copied'], 'once');
  const started2 = await as({ projectDir: repo, prompt: 'x' }, 'ended early');
  assert.deepEqual(dropped, ['copied']);
  end(); await own.ctx.runs.get(started2.body.runId).launch; await turn();
  assert.deepEqual(dropped, ['copied', 'ended early']);
  assert.equal((await as({ projectDir: repo }, 'refused')).status, 400);
  assert.deepEqual(dropped, ['copied', 'ended early', 'refused'], 'at once');
  assert.equal((await own.startRunAs({ headers: {} }, { projectDir: repo })).status, 400, 'the extras are optional');
});

test('files that go with a start that names no run id are there until the run has its own copy', async () => {
  const own = ownRunStart();
  const path = join(tmpDir('run-start-chosen-'), 'notes.md');
  writeFileSync(path, 'notes');
  const r = await own.invokeStartRun({ projectDir: repo, prompt: 'x' }, null, { extrasFiles: [{ path, name: 'notes.md' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { orch } = own.ctx.runs.get(r.body.runId);
  const [staged] = orch.opts.extras;
  assert.equal(orch.listenerCount('state'), 1, 'the files wait for the run to have its copy');
  assert.ok(existsSync(staged));
  orch.pipeline = { dir: '/runs/x' };
  orch.emit('state', {});
  await waitFor(() => !existsSync(staged));
});

test('a start the server makes itself: its fields, the person it is for, and nobody without one', async () => {
  const own = ownRunStart();
  const go = async (opts, internal = null) => { const r = await own.invokeStartRun({ projectDir: repo, prompt: 'x' }, internal, opts); assert.equal(r.status, 200, JSON.stringify(r.body)); return own.ctx.runs.get(r.body.runId); };
  const read = (e) => [e.orch.opts.startedBy, e.orch.opts.startedBySource];
  assert.deepEqual(read(await go()), ['local', 'local']);
  assert.deepEqual(read(await go({ viewer: BO })), [BO, 'access']);
  assert.deepEqual(read(await go({ viewer: BO, startedBy: 'ana via Slack' })), ['ana via Slack', null]);
  assert.deepEqual(read(await go({ startedBy: ANA, startedBySource: 'header' })), [ANA, 'header']);
  const all = await go({ runId: 'r9', prWatchRunId: 'w1', roundOf: { pipelineId: 'p1' }, reportTo: { plugin: 'p', taskId: 't' }, mergeIn: { ref: 'main' } });
  assert.deepEqual([all.id, all.orch.opts.prWatchRunId, all.orch.opts.branch.roundOf, all.orch.opts.reportTo, all.orch.opts.branch.mergeIn], ['r9', 'w1', { pipelineId: 'p1' }, { plugin: 'p', taskId: 't' }, { ref: 'main' }]);
  const ticket = { id: '0000000b-0000-4000-8000-0000000000aa', scheduleId: null, runAt: inHours(0) };
  const fired = await go({ startedBy: 'nobody' }, { ticket, runNowBy: ANA, runNowBySource: 'header' });
  assert.deepEqual([fired.id, fired.ticketId, ...read(fired)], [ticket.id, ticket.id, ANA, 'header']);
});

test('launchEntry: how a run ends, and what a resume that lost its claim does in place of that', async () => {
  const lost = () => Object.assign(new Error('taken'), { code: 'RESUME_CLAIM_LOST' });
  const endOf = async (fails, on) => {
    const { told, launchEntry } = ownRunStart();
    const entry = { id: 'r1', status: 'running', events: [], orch: {} };
    const seen = [];
    const back = launchEntry(entry, async () => { seen.push('ran'); if (fails) throw fails; }, on?.(entry, seen));
    assert.deepEqual([back, seen, typeof entry.launch.then], [undefined, [], 'function'], 'it answers before the run begins');
    await entry.launch;
    return { entry, seen, told: told.map(([name, first]) => (name === 'to all' ? [name, first.type, first.settledRunId] : [name])) };
  };
  const settled = [['to all', 'pipelines-changed', 'r1'], ['settled']];
  const onLost = (entry, seen) => ({ onClaimLost: () => seen.push(`lost, settled: ${entry.settled}`) });
  for (const on of [undefined, onLost]) {
    const ok = await endOf(null, on);
    assert.deepEqual([ok.entry.status, ok.entry.settled, ok.entry.events, ok.seen, ok.told], ['running', true, [], ['ran'], settled]);
    const bad = await endOf(new Error('no disk'), on);
    assert.deepEqual([bad.entry.status, bad.entry.events, bad.seen, bad.told], ['error', [{ runId: 'r1', type: 'error', message: 'no disk' }], ['ran'], [['frame'], ['question closed'], ['awake'], ...settled]]);
  }
  const claim = await endOf(lost(), onLost);
  assert.deepEqual([claim.entry.status, claim.entry.events, claim.seen, claim.told], ['running', [], ['ran', 'lost, settled: true'], []], 'nothing is told: this entry never ran');
  assert.equal((await endOf(lost())).entry.status, 'error', 'a start has no claim to lose: the error shows');
});
