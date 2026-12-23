// test/run-start-checks.test.mjs — the four checks a run start and a resume ask before anything is created, as data
// (src/core/run-start-checks.mjs). The rows are what the server and the CLI hand in; each caller words its own refusal.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { fakeGithub } from './helpers/fake-github.mjs';
import { withNoGit } from './helpers/git-off.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createWorkspace } from '../src/core/workspaces.mjs';
import { projectKey } from '../src/core/store.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeTeamPolicyPrefs, writeProjectDefaultTags } from '../src/core/config.mjs';
import { setTotalCostLimitUsd, setUserTagDimensions, setUserEnforceTags } from '../src/core/settings.mjs';
import { recordCostDelta, costWindowStart } from '../src/core/cost-budget.mjs';
import { readTotalAck } from '../src/core/policy/state.mjs';
import { normalizePolicyDoc, serializePolicyDoc } from '../src/core/policy/registry.mjs';
import { writeGuardrailSet } from '../src/core/guardrail-store.mjs';
import { insertRunTags } from '../src/core/run-tags-store.mjs';
import { createTicket } from '../src/core/scheduler.mjs';
import { _testing as github } from '../src/core/git-free/github.mjs';
import { checkBudget, checkTeamTotal, checkGuardrailSet, checkStartTags } from '../src/core/run-start-checks.mjs';

useTempHome(after);
const saved = {};
let proj; let other; let ws; let spentRun;

const cachePolicy = (dir, fields, workspaceRuns = {}) => writeTeamPolicyPrefs(projectKey(dir), {
  present: true, hasOrigin: true, docKnown: true, slug: 'acme/gateway', headSha: 'abc1234def', delegateTo: null, unknownSchema: false, warnings: [],
  checkedAt: new Date().toISOString(), acks: {}, doc: { schema: 1, fields, workspaceRuns, catalogs: { guardrailSets: [], models: [] } },
});
const totalCap = (value, extra = {}) => ({ 'cost.totalLimitUsd': { kind: 'soft', value, onBreach: 'pause', ...extra } });
const spend = (amountUsd) => {
  getDb().exec('DELETE FROM cost_ledger');
  if (amountUsd) recordCostDelta({ pipelineId: spentRun, amountUsd, tsMs: Date.now() });
};
const savedAck = () => readTotalAck(projectKey(proj), 'acme/gateway', costWindowStart(new Date(), 'monthly').getTime());

before(async () => {
  const home = tmpDir('worca-start-checks-home-');
  // The settings are read only when a test names a home of its own.
  const env = { HOME: home, USERPROFILE: home, WORCA_TEST_ALLOW_HOME_FALLBACK: '1' };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  const restoreGit = withNoGit();   // two plain folders are enough for a workspace then
  proj = tmpDir('worca-start-checks-a-'); other = tmpDir('worca-start-checks-b-');
  await addProject({ name: 'gateway', path: proj });
  await addProject({ name: 'billing', path: other });
  ws = (await createWorkspace({ name: 'Shop', projectPaths: [proj, other], policyProject: proj })).id;
  restoreGit();
  spentRun = (await seedPipeline(proj, { title: 'spent', status: 'done' })).id;
});
beforeEach(async () => {
  spend(0);
  cachePolicy(proj, {});
  await setTotalCostLimitUsd('');
  await setUserTagDimensions(null);
  await setUserEnforceTags(false);
});
after(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

test('the budget: a start and a resume stop at the limit, a schedule only hears that it is reached', async () => {
  const rows = [   // [limit, spent, what the caller hands in, atLimit, blocked]
    ['', 9, [{}], false, false],
    [5, 4.99, [{}], false, false],
    [5, 5, [{}], true, true],
    [5, 5, [], true, true],                          // a resume hands in nothing
    [5, 5, [{ scheduling: true }], true, false],
    [5, 1, [{ scheduling: true }], false, false],
  ];
  for (const [limit, spent, args, atLimit, blocked] of rows) {
    await setTotalCostLimitUsd(limit);
    spend(spent);
    const got = checkBudget(...args);
    const at = `limit ${limit || 'none'}, ${spent} spent, ${JSON.stringify(args)}`;
    assert.deepEqual(Object.keys(got).sort(), ['atLimit', 'blocked', 'budget'], at);
    assert.deepEqual([got.atLimit, got.blocked], [atLimit, blocked], at);
    // The callers print the numbers, a resume reads the run's own limit from the same object.
    assert.deepEqual([got.budget.totalLimitUsd, got.budget.windowSpendUsd, got.budget.blocked], [limit || null, spent, atLimit], at);
    assert.ok('pipelineLimitUsd' in got.budget && got.budget.windowEndMs > Date.now(), at);
  }
});

test('the team total: each refusal carries its status, its code and what the dialog needs', async () => {
  cachePolicy(proj, totalCap(2, { requireReason: true }), totalCap(3));
  spend(3.5);
  const sorry = 'the team policy on acme/gateway requires a reason to continue past its total cap';
  const over = (cap) => `team total cap reached ($3.50 >= $${cap}.00 this month, acme/gateway)`;
  const rows = [   // [target, what the caller hands in, status, code, error, needsPolicyAck, cap]
    [{ projectDir: proj }, { pastTeamCap: false, reason: null, by: 'ana@acme.test', discover: 'if-missing' }, 403, 'team_total', over(2), true, 2],
    [{ workspaceId: ws }, { pastTeamCap: false, reason: null, by: 'ana@acme.test' }, 403, 'team_total', over(3), true, 3],
    [{ projectDir: proj }, { unattended: false, discover: false }, 403, 'team_total', over(2), true, 2],   // the CLI names nobody
    [{ projectDir: proj }, undefined, 403, 'team_total', over(2), true, 2],
    [{ projectDir: proj }, { pastTeamCap: true, reason: null }, 400, 'reason_required', sorry, false, 2],
    [{ projectDir: proj }, { pastTeamCap: true, reason: '  ' }, 400, 'reason_required', sorry, false, 2],
  ];
  for (const [target, opts, status, code, error, needsPolicyAck, cap] of rows) {
    const got = await checkTeamTotal(target, opts);
    const at = JSON.stringify([target, opts]);
    const { policy, caps, ...rest } = got;
    assert.deepEqual(rest, { blocked: true, status, code, error, needsPolicyAck }, at);
    assert.deepEqual([policy.home, policy.cap, policy.spent, policy.window], ['acme/gateway', cap, 3.5, 'month'], at);
    assert.equal(caps.total.cap, cap, `${at}: a resume reads the run's own cap from the same fold`);
  }
  assert.equal(savedAck(), null, 'a refusal records nothing');
});

test('the team total: what lets a run through, and what is written down', async () => {
  cachePolicy(proj, totalCap(2));
  spend(1);
  let got = await checkTeamTotal({ projectDir: proj }, { discover: false });
  assert.deepEqual(Object.keys(got).sort(), ['blocked', 'caps']);
  assert.equal(got.blocked, false);

  spend(3.5);
  got = await checkTeamTotal({ projectDir: proj }, { unattended: true, discover: false });   // worca --yes: nobody to ask
  assert.deepEqual([got.blocked, got.warned, 'ack' in got, savedAck()], [false, true, false, null]);

  got = await checkTeamTotal({ projectDir: proj }, { pastTeamCap: true, reason: ' hotfix ', by: 'ana@acme.test' });
  assert.deepEqual([got.blocked, got.ack.reason, got.ack.by, 'warned' in got], [false, 'hotfix', 'ana@acme.test', false]);
  assert.deepEqual([savedAck().reason, savedAck().by], ['hotfix', 'ana@acme.test'], 'the choice holds for the whole window');
  got = await checkTeamTotal({ projectDir: proj });
  assert.deepEqual(Object.keys(got).sort(), ['blocked', 'caps'], 'the next run in the window is not asked again');
  assert.equal(got.blocked, false);

  cachePolicy(proj, totalCap(2, { onBreach: 'warn' }));
  got = await checkTeamTotal({ projectDir: proj }, {});
  assert.deepEqual([got.blocked, got.warned], [false, true]);

  got = await checkTeamTotal({ projectDir: tmpDir('worca-start-checks-none-') }, { discover: false });   // no policy at all
  assert.deepEqual([got.blocked, got.caps.policy], [false, null]);
});

test('the team total: a policy nobody has read yet is looked for, unless the caller says not to', async (t) => {
  withNoGit(t);
  const hub = await fakeGithub();
  github.setFetch(hub.fetch);
  t.after(() => { github.reset(); hub.close(); });
  spend(3.5);
  const unread = async (name) => {
    const dir = tmpDir(`worca-start-checks-${name}-`);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'config'), `[remote "origin"]\n\turl = https://github.com/acme/${name}.git\n`);
    await addProject({ name, path: dir });
    hub.repo(`acme/${name}`, { files: { a: '1' } });
    hub.commit(`acme/${name}`, { branch: 'worca-policy', orphan: true,
      files: { '.worca-policy/policy.json': serializePolicyDoc(normalizePolicyDoc({ schema: 1, fields: totalCap(1) }).doc) } });
    return { projectDir: dir };
  };
  const target = await unread('later');
  assert.deepEqual([(await checkTeamTotal(target, { discover: false })).blocked], [false], 'told not to look');
  assert.equal((await checkTeamTotal(target, {})).blocked, true, 'not told: it looks');
  assert.equal((await checkTeamTotal(await unread('typed'), { discover: 'if-missing' })).blocked, true);
});

test('the guardrail set: a known one passes, an unknown one is named', async () => {
  const mine = await writeGuardrailSet({ name: 'Mine', settings: {} });
  for (const id of ['permissive', 'normal', 'secure', mine.id]) assert.deepEqual(await checkGuardrailSet(id), { ok: true }, id);
  for (const id of ['gs_gone', 'gp:gone', '../x', '']) assert.deepEqual(await checkGuardrailSet(id), { ok: false, id }, id);
});

test('the tags: refused, filled in or left alone, for every kind of start', async () => {
  const CC = { key: 'cc', label: 'Cost centre', values: [], required: true };
  const TEAM = { key: 'team', label: 'Team', values: ['web', 'api'], required: true };
  const mine = (await seedPipeline(proj, { title: 'mine', status: 'done', startedBy: 'ana@acme.test' })).id;
  getDb().prepare('UPDATE pipelines SET started_by = ? WHERE id = ?').run('ana@acme.test', mine);
  insertRunTags(mine, ['cc:4410', 'team:web']);
  const bare = (await seedPipeline(proj, { title: 'bare', status: 'done' })).id;
  const waiting = createTicket({ projectDir: proj, runAtMs: Date.now() + 9e6, request: { tags: ['cc:7', 'team:api'] } }).id;
  writeProjectDefaultTags(projectKey(proj), ['team:web']);
  await setUserTagDimensions([CC, TEAM]);

  const off = await checkStartTags({ projectDir: proj, tags: ['x:1'] });
  assert.deepEqual(off, { error: null, inherits: false, tags: null }, 'no rule: the caller keeps its own list');
  await setUserEnforceTags(true);

  const run = { kind: 'pipeline', id: mine };
  const rows = [   // [what the caller hands in, error, inherits, tags to store]
    [{ projectDir: proj, tags: ['cc:1', 'team:api'], person: 'ana@acme.test' }, null, false, ['cc:1', 'team:api']],
    [{ projectDir: proj, tags: undefined, person: 'ana@acme.test' }, null, false, ['cc:4410', 'team:web']],   // what this person used last
    [{ projectDir: proj, tags: null, person: 'ana@acme.test' }, null, false, ['cc:4410', 'team:web']],
    [{ projectDir: proj, tags: 'cc:1', person: 'ana@acme.test' }, null, false, ['cc:4410', 'team:web']],     // not a list
    [{ projectDir: proj, tags: ['cc:1'], person: null }, null, false, ['cc:1', 'team:web']],                 // the CLI: only the project's defaults
    [{ projectDir: proj, tags: undefined }, 'Add Cost centre to start', false, null],
    [{ projectDir: null, tags: ['cc:1'] }, 'Add Team to start', false, null],                                // a run without a project
    [{ workspaceId: ws, tags: ['cc:1', 'team:api'], person: 'ana@acme.test' }, null, false, ['cc:1', 'team:api']],
    [{ workspaceId: ws, tags: undefined, person: 'ana@acme.test' }, 'Add Cost centre and Team to start', false, null],
    // A run after another one that names no tags takes that run's when it starts: checked now, never stored.
    [{ projectDir: proj, tags: undefined, after: run }, null, true, null],
    [{ projectDir: proj, tags: undefined, after: { kind: 'ticket', id: waiting } }, null, true, null],
    [{ projectDir: proj, tags: undefined, after: { kind: 'pipeline', id: bare } }, 'Add Cost centre to start', true, null],
    [{ projectDir: proj, tags: [], after: run }, 'Add Cost centre to start', false, null],                    // an empty list opts out of that
    [{ projectDir: proj, tags: ['cc:9'], after: run }, null, false, ['cc:9', 'team:web']],
  ];
  for (const [args, error, inherits, tags] of rows) {
    assert.deepEqual(await checkStartTags(args), { error, inherits, tags }, JSON.stringify(args));
  }
  assert.match((await checkStartTags({ projectDir: proj, tags: ['cc:1', 'team:ops'] })).error, /Team/, 'a value the list does not hold');

  await setUserTagDimensions(null);
  await setUserEnforceTags(false);
  cachePolicy(proj, { 'runs.tagDimensions': { kind: 'soft', value: [CC] }, 'runs.enforceTags': { kind: 'soft', value: true } });
  assert.deepEqual(await checkStartTags({ workspaceId: ws, tags: [] }), { error: 'Add Cost centre to start', inherits: false, tags: null }, 'the rule comes from the team of the workspace');
  assert.deepEqual(await checkStartTags({ projectDir: other, tags: [] }), { error: null, inherits: false, tags: null }, 'a project of no team has none');
});
