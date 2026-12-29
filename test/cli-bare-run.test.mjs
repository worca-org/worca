import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { addProject } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { setTotalCostLimitUsd, setUserTagDimensions, setUserEnforceTags } from '../src/core/settings.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { listTickets, listSchedules } from '../src/core/scheduler.mjs';
import { bareRun } from '../src/cli/bare-run.mjs';

useTempHome(after);
const saved = {};
const realFstat = fs.fstatSync;
let proj; let spentRun;

async function worca(t, argv) {
  const got = { code: null, refused: null, out: [], err: '' };
  const real = process.stdout.write.bind(process.stdout);
  const mocks = [
    t.mock.method(process.stdout, 'write', (s, ...rest) => (typeof s === 'string' ? got.out.push(s) > 0 : real(s, ...rest))),
    t.mock.method(process.stderr, 'write', (s) => { got.err += s; return true; }),
  ];
  const io = {
    out: (s) => got.out.push(s), c: (_k, s) => s,
    fail: (m) => { throw Object.assign(new Error(m), { code: 'CLI_FAIL' }); },
  };
  try { got.code = await bareRun(argv, io); } catch (e) {
    if (e.code !== 'CLI_FAIL') throw e;
    got.refused = e.message;
  } finally { for (const m of mocks) m.mock.restore(); }
  return got;
}
const written = () => ({
  runs: getDb().prepare('SELECT count(*) AS n FROM pipelines').get().n, tickets: listTickets({ all: true }).length, series: listSchedules().length,
});

const spend = (amountUsd) => {
  getDb().exec('DELETE FROM cost_ledger');
  if (amountUsd) recordCostDelta({ pipelineId: spentRun, amountUsd, tsMs: Date.now() });
};
const teamCap = (value, extra = {}) => writeTeamPolicyPrefs(projectKey(proj), {
  present: true, hasOrigin: true, docKnown: true, slug: 'acme/gateway', headSha: 'abc1234def', delegateTo: null, unknownSchema: false, warnings: [],
  checkedAt: new Date().toISOString(), acks: {},
  doc: { schema: 1, fields: value ? { 'cost.totalLimitUsd': { kind: 'soft', value, onBreach: 'pause', ...extra } } : {}, workspaceRuns: {}, catalogs: { guardrailSets: [], models: [] } },
});

function makeStdinDevNullSoNoRunWaitsForAnAnswer() {
  fs.fstatSync = (fd, ...rest) => (fd === 0 ? { isCharacterDevice: () => true } : realFstat(fd, ...rest));
  syncBuiltinESMExports();
}

before(async () => {
  makeStdinDevNullSoNoRunWaitsForAnAnswer();
  const home = tmpDir('worca-bare-run-home-');
  // Why: Without WORCA_MOCK, a run that a broken check lets through starts the real Claude Code.
  const env = { HOME: home, USERPROFILE: home, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_MOCK: '1' };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  proj = gitDir('bare-run');
  mkdirSync(join(proj, 'plans'));
  writeFileSync(join(proj, 'plans', 'billing.md'), '# Billing page\n');
  await addProject({ name: 'gateway', path: proj });
  spentRun = (await seedPipeline(proj, { title: 'spent', status: 'done' })).id;
});
beforeEach(async () => {
  process.env.WORCA_MOCK = '1';
  spend(0);
  teamCap(null);
  await setTotalCostLimitUsd('');
  await setUserTagDimensions(null);
  await setUserEnforceTags(false);
});
after(() => {
  fs.fstatSync = realFstat;
  syncBuiltinESMExports();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

test('a command line with one thing wrong is refused, names it, and starts nothing', async (t) => {
  const on = ['--project', proj];
  const task = [...on, '--prompt', 'add tests', '--mock'];
  const good = [...task, '--yes'];
  const nested = join(proj, 'plans');
  const missingPlan = ['--workflow', 'auto', '--plan', join(proj, 'plans', 'gone.md')];
  const rows = [
    ['an unknown flag', [...good, '--nope'], '--nope'],
    ['a flag without its value', ['--prompt'], '--prompt'],
    ['a tag that is no key:value', [...good, '--tag', 'plain'], 'plain'],
    ['--force without --install', [...good, '--force'], '--force'],
    ['an unknown permission mode', [...good, '--permission-mode', 'yolo'], 'yolo'],
    ['a permission mode the mock runner keeps', [...good, '--permission-mode', 'dontAsk'], 'dontAsk'],
    ['a number of runs to scan that is not offered', [...good, '--workflow', 'wf_hindsight', '--scan-runs=30'], 'Pick 10, 20, 50 or 100 runs.'],
    ['a memory scope', [...good, '--memory-scope', 'project'], 'Memory defragment is gone'],
    ['a branch beside --on-source-branch', [...good, '--on-source-branch', '--branch', 'x'], '--on-source-branch'],
    ['one name for both branches', [...good, '--branch', 'x', '--source-branch', 'x'], '--source-branch'],
    ['a folder inside another project', ['--project', nested, '--prompt', 'x', '--mock', '--yes'], 'gateway'],
    ['a task file that is not there', [...on, '--file', 'task.md', '--mock', '--yes'], 'task.md'],
    ['a plan that is not there', [...good, ...missingPlan], 'gone.md'],
    ['two plans', [...good, '--plan', 'plans/billing.md', '--plan-run', 'r1:plan.md'], '--plan-run'],
    ['a plan for a workflow that takes none', [...good, '--plan', join(nested, 'billing.md')], 'Default'],
    ['an extra file that is not there', [...good, '--extras', join(proj, 'gone.txt')], 'gone.txt'],
    ['--wait without a time', [...good, '--wait'], '--wait'],
    ['--after-any without a run before it', [...good, '--after-any'], '--after-any'],
    ['an unknown workflow', [...good, '--workflow', 'wf_gone'], 'wf_gone'],
    ['an unknown guardrail set', [...good, '--guardrails', 'gs_gone'], 'gs_gone'],
    ['nobody there to answer', task, '--yes'],
    ['no task', [...on, '--mock', '--yes'], '--prompt'],
    ['a mistyped command', [...on, '--mock', '--yes', 'reusme'], 'resume'],
    ['the start of a command', [...on, '--mock', '--yes', 'plug', 'x'], 'plugin'],
    ['a command after the flags', [...on, '--mock', '--yes', 'resume', 'x1'], 'resume'],
    ['a group word', [...on, '--mock', '--yes', 'projects', 'add', 'x'], 'add'],
  ];
  const start = written();
  const refused = async (argv, named) => {
    const got = await worca(t, argv);
    assert.ok(String(got.refused).includes(named), JSON.stringify(got));
    assert.deepEqual(written(), start);
  };
  await checkRows(rows.map(([name, argv, named]) => ({ name, run: () => refused(argv, named) })));
  await setUserTagDimensions([{ key: 'cc', label: 'Cost centre', values: [], required: true }]);
  await setUserEnforceTags(true);
  await refused(good, 'Cost centre');
});

test('the budget and the team total stop a run, and only warn a schedule', async (t) => {
  const on = ['--project', proj, '--prompt', 'x', '--mock'];
  const start = written();
  await setTotalCostLimitUsd(5);
  spend(7);
  assert.equal((await worca(t, [...on, '--yes'])).code, 1);
  assert.deepEqual(written(), start);
  assert.equal((await worca(t, [...on, '--at', 'tomorrow 02:00'])).code, 0);
  assert.deepEqual(written(), { ...start, tickets: start.tickets + 1 });

  await setTotalCostLimitUsd('');
  teamCap(2, { requireReason: true });
  for (const more of [[], ['--past-team-cap']]) assert.equal((await worca(t, [...on, ...more, '--workflow', 'wf_gone'])).code, 1, more[0]);
  for (const more of [['--yes'], ['--past-team-cap', '--reason', 'hotfix']]) {
    assert.match(String((await worca(t, [...on, ...more, '--workflow', 'wf_gone'])).refused), /wf_gone/, more[0]);
  }
});
