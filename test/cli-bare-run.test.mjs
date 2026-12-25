// test/cli-bare-run.test.mjs — what `worca "<task>"` checks before it starts anything (src/cli/bare-run.mjs), run in this
// process with a `fail` that throws: each refusal, its words, and the order they come in. The runs themselves are in the
// spawned CLI tests (cli-args, cli-plan, cli-schedule, …).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs, { existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { addProject, worcaHome, nestedInRepoMessage } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { setTotalCostLimitUsd, setUserTagDimensions, setUserEnforceTags } from '../src/core/settings.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { insertRunTags } from '../src/core/run-tags-store.mjs';
import { getTicket, listTickets, listSchedules } from '../src/core/scheduler.mjs';
import { MEMORY_DEFRAG_WORKFLOW_ID } from '../src/core/graph/builtin-workflows.mjs';
import { NO_PROJECT_ERRORS } from '../src/shared/no-project.mjs';
import { RUN_PLAN_ERRORS } from '../src/shared/plan-input.mjs';
import { PLAN_FLAGS_BOTH } from '../src/cli/run-plan-flags.mjs';
import { HELP } from '../src/cli/commands.mjs';
import { bareRun } from '../src/cli/bare-run.mjs';

useTempHome(after);
const saved = {};
const realFstat = fs.fstatSync;
let proj; let folder; let gone; let spentRun;

/** `worca <argv>` up to its first refusal: `{ code, refused, out, err }`. `refused` is what `fail` got (exit 2). */
async function worca(t, argv) {
  const got = { code: null, refused: null, out: [], err: '' };
  // The test runner reports over the same stdout, in Buffers: only text is ours.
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
/** The rows of a table: [name, argv, what `fail` is given]. A string is compared whole. */
const refusals = (t, rows) => checkRows(rows.map(([name, argv, want]) => ({ name, run: async () => {
  const got = await worca(t, argv);
  if (want instanceof RegExp) assert.match(String(got.refused), want); else assert.equal(got.refused, want);
  assert.equal(got.err, '');
} })));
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

before(async () => {
  // A stdin that is /dev/null: a run that passes every check ends at the last one, before it asks or writes anything.
  fs.fstatSync = (fd, ...rest) => (fd === 0 ? { isCharacterDevice: () => true } : realFstat(fd, ...rest));
  syncBuiltinESMExports();
  const home = tmpDir('worca-bare-run-home-');
  // A run that a broken check lets through is a mock run: it never starts the real Claude Code.
  const env = { HOME: home, USERPROFILE: home, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_MOCK: '1' };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  proj = gitDir('bare-run');
  mkdirSync(join(proj, 'plans'));
  writeFileSync(join(proj, 'plans', 'billing.md'), '# Billing page\n');
  await addProject({ name: 'gateway', path: proj });
  folder = tmpDir('worca-bare-run-folder-');
  await addProject({ name: 'notes', path: folder });
  gone = tmpDir('worca-bare-run-gone-');
  await addProject({ name: 'moved', path: gone });
  getDb().prepare("UPDATE projects SET vcs = 'none' WHERE name IN ('notes', 'moved')").run();
  rmSync(gone, { recursive: true });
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

test('everything wrong at once, put right one thing at a time: the checks come in this order, and none writes anything', async (t) => {
  await setTotalCostLimitUsd(5);
  spend(7);
  teamCap(2);
  await setUserTagDimensions([{ key: 'cc', label: 'Cost centre', values: [], required: true }]);
  await setUserEnforceTags(true);
  const nested = join(proj, 'plans');
  const args = {
    unknown: ['--nope'], tag: ['--tag', 'plain'], force: ['--force'], mode: ['--permission-mode', 'dontAsk', '--mock'], project: ['--project', nested],
    file: ['--file', 'task.md'], plan: ['--plan', join(proj, 'plans', 'gone.md'), '--plan-run', 'r1:plan.md'], extras: ['--extras', join(proj, 'gone.txt')],
    wait: ['--wait'], after: ['--after-any'], workflow: ['--workflow', 'wf_gone'], guardrails: ['--guardrails', 'gs_gone'], memory: ['--memory-scope', 'project'],
  };
  const start = written();
  const steps = [   // [the refusal, exit code when it is no `fail`, what puts it right]
    ['Unknown flag: --nope', () => { delete args.unknown; }],
    ['--tag: "plain": a tag is key:value, for example client:acme', () => { args.tag = ['--tag', 'team:web']; }],
    ['--force only applies to --install <targetDir>.', () => { delete args.force; }],
    ['--permission-mode dontAsk cannot be combined with --mock: the mock runner reserves it for the Chat assistant.', () => { args.mode = ['--mock']; }],
    [nestedInRepoMessage(nested, { repoRoot: realpathSync(proj), partOf: 'gateway' }), () => { args.project = ['--project', proj]; }],
    [/task\.md/, () => { args.file = ['--prompt', 'add tests']; }],
    [PLAN_FLAGS_BOTH, () => { args.plan.length = 2; }],
    [/gone\.txt/, () => { delete args.extras; }],
    ['--wait needs --at "<when>"', () => { delete args.wait; }],
    ['--source-from-previous / --after-any need --after', () => { delete args.after; }],
    [/^worca: total cost limit reached: \$7\.00 of \$5\.00 spent this month; resets .*\. Raise it: worca config set totalCostLimitUsd <usd>\n$/, async () => { await setTotalCostLimitUsd(''); }, 1],
    ['worca: team total cap reached ($7.00 >= $2.00 this month, acme/gateway). Continue: add --past-team-cap [--reason "<why>"]; the team sees it in Team metrics.\n', () => { teamCap(null); }, 1],
    [/wf_gone/, () => { delete args.workflow; }],
    [RUN_PLAN_ERRORS.workflowPlans('Default'), () => { args.workflow = ['--workflow', 'auto']; }],
    ['unknown guardrail set "gs_gone" (see the Guardrails view for the ids)', () => { delete args.guardrails; }],
    [/^memoryScope is only valid with the Memory defragment workflow/, () => { delete args.memory; }],
    ['Add Cost centre to start', () => { args.tag.push('--tag', 'cc:1'); }],
    [RUN_PLAN_ERRORS.fileNotThere('plans/gone.md'), () => { delete args.plan; }],
    ['stdin cannot answer prompts (it is /dev/null or closed); pass --yes for a non-interactive run.', () => {}],
  ];
  for (const [i, [want, repair, code = null]] of steps.entries()) {
    const got = await worca(t, Object.values(args).flat());
    const said = code === null ? got.refused : got.err;
    const at = `step ${i + 1}: ${JSON.stringify(got)}`;
    assert.equal(got.code, code, at);
    if (want instanceof RegExp) assert.match(String(said), want, at); else assert.equal(said, want, at);
    await repair();
  }
  assert.deepEqual(written(), start, 'no run, ticket or schedule');
});

test('the command line: values, words and pairs that do not go together', async (t) => {
  const on = ['--project', proj];
  await refusals(t, [
    ['a flag without its value', ['--prompt'], 'Flag --prompt requires a value.'],
    ['a permission mode', ['--permission-mode', 'yolo'], /^--permission-mode must be one of default, .*, got: yolo$/],
    ['a memory scope', ['--memory-scope=team'], '--memory-scope must be one of global, project, got: team'],
    ['a branch beside --on-source-branch', ['--on-source-branch', '--branch', 'x'], '--on-source-branch and --branch cannot both be given'],
    ['one name for both branches', ['--branch', 'x', '--source-branch', 'x'],
      '--branch and --source-branch are both "x": add --on-source-branch (without --branch) to commit onto it, or pick another --branch'],
    ['no task', on, 'Provide a task with --prompt "<text>" or --file <markdown>. See --help.'],
    ['a mistyped command', [...on, 'reusme'], 'unknown subcommand "reusme"; did you mean "resume"? (to run a prompt, use --prompt "…")'],
    ['the start of a command', [...on, 'plug', 'x'], 'unknown subcommand "plug"; did you mean "plugin"? (to run a prompt, use --prompt "…")'],
    ['a mistyped help', [...on, 'hlep'], 'unknown subcommand "hlep"; did you mean "help"? (to run a prompt, use --prompt "…")'],
    ['a command after the flags', [...on, 'resume', 'x1'],
      '"resume" is a subcommand and must come first: worca resume [args] (to run a prompt with that word, use --prompt "…")'],
    ['a group word', [...on, 'projects', 'add', 'x'],
      'unknown subcommand "projects add x"; did you mean "add"? The project commands are top-level: worca add | list | remove (to run a prompt, use --prompt "…")'],
  ]);
  // The same words as a task: these get as far as the next check.
  const asTask = [...on, '--wait'];
  await refusals(t, [
    ['a sentence that starts with a group word', [...asTask, 'project', 'add', 'caching', 'please'], '--wait needs --at "<when>"'],
    ['a command inside one quoted task', [...asTask, 'resume the import'], '--wait needs --at "<when>"'],
    ['--prompt with a command word', [...asTask, '--prompt', 'reusme'], '--wait needs --at "<when>"'],
    ['a memory scope is a task of its own', [...asTask, '--memory-scope', 'global'], '--wait needs --at "<when>"'],
    ['a plan alone is a task', [...asTask, '--plan-run', 'abcd1234:plan.md'], '--wait needs --at "<when>"'],
  ]);
  assert.deepEqual(await worca(t, ['x', '--help']), { code: 0, refused: null, out: [HELP], err: '' });
});

test('--permission-mode dontAsk is refused only beside the mock runner', async (t) => {
  const argv = ['--project', proj, '--permission-mode', 'dontAsk', '--prompt', 'x', '--wait'];
  assert.match((await worca(t, argv)).refused, /^--permission-mode dontAsk cannot be combined with --mock/, 'WORCA_MOCK counts as --mock');
  delete process.env.WORCA_MOCK;
  assert.equal((await worca(t, argv)).refused, '--wait needs --at "<when>"');
});

test('the folder it runs in: a run\'s own work folder, a folder that is gone, one too big to copy', async (t) => {
  const work = join(worcaHome(), 'runs', 'abcd1234', 'work');
  mkdirSync(work, { recursive: true });
  const task = ['--prompt', 'x'];
  writeFileSync(join(folder, 'a file.txt'), 'text');
  t.after(() => rmSync(join(folder, 'a file.txt')));
  await refusals(t, [
    ['the work folder of a run without a project', ['--project', work, ...task], NO_PROJECT_ERRORS.register],
    ['a Folder project whose folder is gone', ['--project', gone, ...task], `The folder is missing: ${gone}`],
    ['a path no project has, with nothing there', ['--project', join(gone, 'typo'), ...task], `The folder is missing: ${join(gone, 'typo')}`],
    ['a file', ['--project', join(folder, 'a file.txt'), ...task], `The folder is missing: ${join(folder, 'a file.txt')}`],
    ['a Folder project after another run\'s branch', ['--project', folder, ...task, '--source-from-previous', '--after', 'x'],
      "a Folder project run cannot start from the previous run's branch"],
    ['a Folder project that passes', ['--project', folder, ...task, '--wait'], '--wait needs --at "<when>"'],
  ]);
  assert.equal(existsSync(gone), false, 'the missing folder is not made');
  for (const name of ['a.txt', 'b.txt']) writeFileSync(join(folder, name), name);
  process.env.WORCA_FOLDER_MAX_FILES = '1';
  t.after(() => { delete process.env.WORCA_FOLDER_MAX_FILES; });
  assert.match((await worca(t, ['--project', folder, ...task, '--wait'])).refused, /notes/, 'over the copy limits');
});

test('the budget and the team total stop a run, and only warn a schedule', async (t) => {
  const on = ['--project', proj, '--prompt', 'x'];
  await setTotalCostLimitUsd(5);
  spend(7);
  const later = await worca(t, [...on, '--at', 'tomorrow 02:00']);
  assert.deepEqual([later.code, later.refused, later.err], [0, null, '']);
  assert.match(later.out[0], /^Note: the total cost limit is reached right now \(\$7\.00 of \$5\.00 spent this month; .*\)\. The run only starts if the budget allows it then\.$/);
  assert.equal(written().tickets, 1);

  await setTotalCostLimitUsd('');
  teamCap(2, { requireReason: true });
  const past = await worca(t, [...on, '--past-team-cap', '--workflow', 'wf_gone']);
  assert.equal(past.code, 1);
  assert.equal(past.err, 'worca: the team policy on acme/gateway requires a reason to continue past its total cap. Add --reason "<why>" with --past-team-cap.\n');
  // Nobody can answer under --yes, and a reason is an answer: both go on to the next check.
  for (const more of [['--yes'], ['--past-team-cap', '--reason', 'hotfix']]) {
    assert.match((await worca(t, [...on, ...more, '--workflow', 'wf_gone'])).refused, /wf_gone/, more[0]);
  }
});

test('from a project\'s folder in another spelling than the registered one: the next run belongs with the earlier runs from there', RESPELLED, async (t) => {
  const { disk, typed } = respelledTmpDir('worca-bare-run-typed-');
  const shop = join(disk, 'Shop');
  renameSync(gitDir('bare-run-typed'), shop);
  await addProject({ name: 'typed', path: join(typed[0].path, 'Shop') });
  const { id } = await seedPipeline(shop, { title: 'earlier', status: 'done' });
  const got = await worca(t, ['--project', shop, '--prompt', 'x', '--after', id]);
  assert.deepEqual([got.code, got.refused], [0, null]);
  assert.deepEqual(listTickets({ projectDir: shop }).map((x) => x.projectDir), [shop]);
});

test('the workflow, its plan, the guardrail set and the memory flags', async (t) => {
  const on = ['--project', proj];
  // An untagged run is refused after all of these, so a flag that passes shows as that refusal.
  await setUserTagDimensions([{ key: 'cc', label: 'Cost centre', values: [], required: true }]);
  await setUserEnforceTags(true);
  const untagged = 'Add Cost centre to start';
  const defrag = ['--workflow', MEMORY_DEFRAG_WORKFLOW_ID];
  await refusals(t, [
    ['Auto takes a plan', [...on, '--workflow', 'auto', '--plan', join(proj, 'plans', 'billing.md')], untagged],
    ['a guardrail set that is there', [...on, '--prompt', 'x', '--guardrails', 'secure'], untagged],
    ['a defragment run without a scope', [...on, ...defrag, '--prompt', 'x'], /^the Memory defragment workflow needs memoryScope/],
    ['a defragment run', [...on, ...defrag, '--memory-scope', 'project'], untagged],
    ['a defragment run without memory', [...on, ...defrag, '--memory-scope', 'project', '--no-memory'], '--no-memory cannot be set on a Memory defragment run'],
    ['--no-memory on another run', [...on, '--prompt', 'x', '--no-memory'], untagged],
  ]);
  const note = '--no-human only affects the Auto workflow (--workflow auto); ignored for this run.';
  assert.deepEqual((await worca(t, [...on, '--prompt', 'x', '--no-human'])).out, [note]);
  assert.deepEqual((await worca(t, [...on, '--prompt', 'x', '--no-human', '--workflow', 'auto'])).out, []);
});

test('the tags: a run after another one answers for the tags it will take over', async (t) => {
  await setUserTagDimensions([{ key: 'cc', label: 'Cost centre', values: [], required: true }]);
  await setUserEnforceTags(true);
  const seeded = async (title, tags) => {
    const { id } = await seedPipeline(proj, { title, status: 'done' });
    if (tags) insertRunTags(id, tags);
    return id;
  };
  const tagged = await seeded('tagged', ['cc:4410']);
  const bare = await seeded('bare');
  const on = ['--project', proj, '--prompt', 'x'];
  await refusals(t, [
    ['the earlier run has none', [...on, '--after', bare], 'Add Cost centre to start'],
    ['its own tags count, not the earlier run\'s', [...on, '--after', tagged, '--tag', 'team:web'], 'Add Cost centre to start'],
  ]);
  const before = new Set(listTickets({ all: true }).map((x) => x.id));
  const newest = () => {
    const id = listTickets({ all: true }).map((x) => x.id).find((x) => !before.has(x));
    before.add(id);
    return getTicket(id, { withRequest: true }).request.tags ?? null;
  };
  assert.equal((await worca(t, [...on, '--after', tagged])).code, 0);
  assert.equal(newest(), null, 'taken over when it starts, so nothing is stored now');
  assert.equal((await worca(t, [...on, '--after', tagged, '--tag', 'cc:7'])).code, 0);
  assert.deepEqual(newest(), ['cc:7']);
});

// `resume` lives in the entry file, which runs `main` when it loads, so this one is spawned. The total limit has its row
// in cli-budget-gates.
test('worca resume asks for the team total too, in its own words', async () => {
  const { id } = await seedPipeline(proj, { title: 'paused', status: 'paused', branch: { source: 'main', feature: 'f', worktreeDir: join(proj, 'gone-wt') },
    resumePoint: { version: 2, kind: 'boundary', stepIndex: 0, workflowId: 'wf_default', nodes: [], pipelineDir: proj } });
  const cli = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));
  const resume = (...more) => new Promise((res) => {
    const child = execFile(process.execPath, [cli, 'resume', id, '--mock', ...more], { timeout: 60_000 }, (e, _out, stderr) => res([e ? e.code : 0, stderr]));
    child.stdin.end();
  });
  spend(7);
  teamCap(2, { requireReason: true });
  assert.deepEqual(await resume(), [1, `worca: team total cap reached ($7.00 >= $2.00 this month, acme/gateway). Continue: worca resume ${id} --past-team-cap [--reason "<why>"]\n`]);
  assert.deepEqual(await resume('--past-team-cap'), [1, 'worca: the team policy on acme/gateway requires a reason to continue past its total cap. Add --reason "<why>".\n']);
  assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status, 'paused');
});
