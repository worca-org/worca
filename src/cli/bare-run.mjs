// src/cli/bare-run.mjs
// The command without a subcommand: `worca "<task>"`, `--prompt`, `--file`, `--install`. It parses the run's flags,
// refuses what cannot start before anything exists, and runs the pipeline in this terminal or writes a schedule.
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { selectExecEnv } from '../core/exec-env/index.mjs';
import { gitState } from '../core/git-available.mjs';
import { isMockEnv } from '../core/model-env.mjs';
import { workModeForStart } from '../core/project-kind.mjs';
import { isDir } from '../core/project-registry.mjs';
import { enclosingRepoOf, getProjectByPath, nestedInRepoMessage } from '../core/projects.mjs';
import { resolveRunEngine, resolveRunExecEnv } from '../core/settings-cascade.mjs';
import { isNoProjectWorkDir, projectKey } from '../core/store.mjs';
import { NO_PROJECT_ERRORS } from '../shared/no-project.mjs';
import { normaliseTags } from '../shared/run-tags.mjs';
import { AUTO_WORKFLOW_ID, DEFAULT_WORKFLOW_ID, capabilitiesOf } from '../shared/workflow-capabilities.mjs';
import { HELP, SUBCOMMANDS } from './commands.mjs';
import { planFromFlags } from './run-plan-flags.mjs';
import { SCHEDULE_VALUE_FLAGS, wantsSchedule, readScheduleFlags, createFromFlags, waitAndRun, resolveAfterId, assertExtrasReadable } from './schedule.mjs';
import { attachAndDrive, budgetRefusalDetail, drainTeamPushes } from './shared.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ── arg parsing ────────────────────────────────────────────────────────────────

/**
 * The permission modes a pipeline run may be launched with. Deliberately NOT the
 * full set claude accepts: `dontAsk` belongs to the Ask Worca runner alone
 * (core/ask/spawn.mjs), which owns its own spawn options and never comes through
 * here.
 */
const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk'];

/**
 * Parse argv into a flags object. Supports "--flag value" and "--flag=value", plus the
 * boolean flags --mock, --yes/--non-interactive, --ui, -h/--help. (-v/-V/--version
 * never reach here: worca-cc.mjs answers them first, before the Node preflight.)
 */
function parseArgs(argv, fail) {
  const out = {
    project: process.cwd(),
    prompt: null,
    file: null,
    title: null,
    extras: [],
    tags: [],
    ui: false,
    model: undefined,
    permissionMode: undefined,
    workflow: undefined,
    mock: false,
    auto: false,
    nightMode: false,       // --night: this run opts into night mode (src/core/night/*)
    pastTeamCap: false,     // team policy (design §12): start with the total-cap acknowledgement recorded
    reason: undefined,      // …and the reason the team sees for it
    install: null,
    force: false,           // --force: with --install, overwrite files that already exist
    sourceBranch: undefined,
    featureBranch: undefined,
    onSourceBranch: false,
    memoryScope: undefined,
    noMemory: false,        // --no-memory (#943): the run loads no memory notes and writes none
    after: undefined,
    afterAny: false,
    sourceFromPrevious: false,
    help: false,
    _: [],
  };
  const takesValue = new Set([
    '--project',
    '--prompt',
    '--file',
    '--title',
    '--extras',
    '--tag',
    '--model',
    '--engine',
    '--guardrails',
    '--exec-env',
    '--permission-mode',
    '--workflow',
    '--install',
    '--source-branch',
    '--branch',
    '--memory-scope',
    '--reason',
    '--plan',
    '--plan-run',
    ...Object.keys(SCHEDULE_VALUE_FLAGS),
  ]);
  const map = {
    ...SCHEDULE_VALUE_FLAGS,
    '--project': 'project',
    '--prompt': 'prompt',
    '--file': 'file',
    '--title': 'title',
    '--extras': 'extras',
    '--tag': 'tags',
    '--model': 'model',
    '--engine': 'engine',
    '--guardrails': 'guardrailsId',
    '--exec-env': 'execEnv',
    '--permission-mode': 'permissionMode',
    '--workflow': 'workflow',
    '--install': 'install',
    '--source-branch': 'sourceBranch',
    '--branch': 'featureBranch',
    '--memory-scope': 'memoryScope',
    '--reason': 'reason',
    '--plan': 'plan',          // plan 03 C12: one of the two at most (planFromFlags)
    '--plan-run': 'planRun',
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      out.help = true;
      continue;
    }
    if (arg === '--mock') {
      out.mock = true;
      continue;
    }
    if (arg === '--yes' || arg === '--non-interactive') {
      out.auto = true;
      continue;
    }
    if (arg === '--night') {
      out.nightMode = true;
      continue;
    }
    if (arg === '--no-human') {
      out.humanInLoop = false;
      continue;
    }
    if (arg === '--past-team-cap') {
      out.pastTeamCap = true;
      continue;
    }
    if (arg === '--allow-unguarded-engine') {
      out.allowUnguardedEngine = true;
      continue;
    }
    if (arg === '--ui') {
      out.ui = true;
      continue;
    }
    if (arg === '--wait') {
      out.wait = true;
      continue;
    }
    if (arg === '--after-any') { out.afterAny = true; continue; }
    if (arg === '--source-from-previous') { out.sourceFromPrevious = true; continue; }
    if (arg === '--on-source-branch') { out.onSourceBranch = true; continue; }
    if (arg === '--no-memory') { out.noMemory = true; continue; }
    if (arg === '--force') { out.force = true; continue; }

    let inlineValue;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq !== -1) {
      inlineValue = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    if (takesValue.has(arg)) {
      const key = map[arg];
      const value = inlineValue !== undefined ? inlineValue : argv[++i];
      if (value === undefined) {
        fail(`Flag ${arg} requires a value.`);
      }
      if (key === 'extras') {
        // Comma-separated and/or repeatable; accumulate non-empty paths.
        for (const part of String(value).split(',')) {
          const p = part.trim();
          if (p) out.extras.push(p);
        }
      } else if (key === 'tags') {
        // Repeatable, never comma-split: a value may hold commas ("client:müller & söhne, gmbh").
        out.tags.push(String(value));
      } else if (key === 'permissionMode' && !PERMISSION_MODES.includes(String(value))) {
        // A pipeline run's mode reaches claude-runner as-is. `dontAsk` is a legitimate
        // headless mode for a REAL run (allowedTools decide what runs); only the
        // MOCK runner treats it as the Ask Worca recipe — that pair is refused below,
        // after --mock/WORCA_MOCK are known (review of PR #376).
        fail(`--permission-mode must be one of ${PERMISSION_MODES.join(', ')}, got: ${value}`);
      } else if (key === 'memoryScope' && !['global', 'project'].includes(String(value))) {
        fail(`--memory-scope must be one of global, project, got: ${value}`);
      } else {
        out[key] = value;
      }
      continue;
    }

    if (arg.startsWith('-')) {
      fail(`Unknown flag: ${arg}`);
    }
    out._.push(arg);
  }
  if (out.onSourceBranch && out.featureBranch) fail('--on-source-branch and --branch cannot both be given');
  if (!out.onSourceBranch && out.featureBranch && out.sourceBranch && out.featureBranch === out.sourceBranch) {
    fail(`--branch and --source-branch are both "${out.sourceBranch}": add --on-source-branch (without --branch) to commit onto it, or pick another --branch`);
  }
  return out;
}

/** Delegate to tools/install.mjs, forwarding the target dir and any passthrough args. */
function runInstall(targetDir, passthrough) {
  const script = join(REPO_ROOT, 'tools', 'install.mjs');
  const args = [script, targetDir, ...passthrough];
  const child = spawn(process.execPath, args, { stdio: 'inherit' });
  return new Promise((res) => {
    child.on('exit', (code) => res(code ?? 0));
    child.on('error', (err) => {
      process.stderr.write(`Failed to run install: ${err.message}\n`);
      res(1);
    });
  });
}

/** P1 (CONTRACT §2, U3, L4, A-m5, R6): a headless run's work mode, decided as the server decides it. A folder
 *  that is not there, or one over the copy limits, fails here: no git and no copy can start in it, now or on a resume.
 *  `projectKey` only for a non-git mode (S52, S68). folder-copy.mjs (npm `diff`) loads lazily: a node_modules without
 *  it must not break `--version` or preflightDeps' message. */
async function cliWorkMode(projectDir, fail) {
  const gitOn = (await gitState()).available;
  const row = getProjectByPath(projectDir);
  const workMode = workModeForStart({ projectDir }, { getProjectByPath: () => row, gitAvailable: gitOn });
  if (!isDir(projectDir)) fail(`The folder is missing: ${projectDir}`);
  // #693: never a git run in a folder inside a repository it is not the top of (it would `git init` there).
  if (workMode === 'git') {
    const enc = enclosingRepoOf(projectDir, { gitOn });
    if (enc) fail(nestedInRepoMessage(projectDir, enc));
  }
  if (workMode === 'folder') {
    const { checkFolderSize } = await import('../core/folder-copy.mjs');
    const big = await checkFolderSize(projectDir, { name: row?.name });
    if (big) fail(big.error);
  }
  return { workMode, projectKey: workMode !== 'git' ? getProjectByPath(projectDir)?.key : undefined };
}

// ── a mistyped command ───────────────────────────────────────────────────────────

/** Levenshtein distance, two-row. Only ever called on short argv tokens. */
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

/**
 * The subcommand a lone positional was probably meant to be, or null.
 *
 * A bare positional is a legal prompt (`worca "do the thing"`), so only a SINGLE
 * whitespace-free token that near-misses a real subcommand counts as a typo: edit
 * distance <= 2, or a strict prefix of at least 3 characters (`plug` -> `plugin`).
 * Refusing costs one retry with --prompt; running `worca reusme run-abc123` cuts a
 * worktree + feature branch and spends real tokens on a task named "reusme".
 */
function nearestSubcommand(token) {
  if (!token || /\s/.test(token)) return null;
  // 'help' and 'version' are spliced into both loops: they are real CLI arms
  // (worca-cc.mjs answers both before a run) but no subcommands, so without them
  // a typo of either (`worca hlep`, `worca versoin`) is
  // distance >= 3 from everything and runs as a PROMPT.
  for (const name of [...SUBCOMMANDS, 'help', 'version']) {
    if (token.length >= 3 && name.length > token.length && name.startsWith(token)) return name;
  }
  let best = null;
  let bestD = 3;   // strictly less than 3 == distance <= 2
  for (const name of [...SUBCOMMANDS, 'help', 'version']) {
    const d = editDistance(token, name);
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}

/**
 * Words people type in front of a top-level verb that has no group of its own. The
 * README once listed add/list/remove as "projects (…)", so `worca projects list` is a
 * real thing users type — and `projects` near-misses no subcommand, so it ran as a
 * PROMPT. Exact keys only: these are ordinary English words, never fuzzy-matched.
 */
const SUBCOMMAND_GROUPS = new Map([
  ['project', ['add', 'list', 'remove']],
  ['projects', ['add', 'list', 'remove']],
]);

/**
 * The fail() message when the bare positionals are a mistyped command, else null.
 * (a) the first token near-misses a subcommand (MIN-51), or (b) the first is a group
 * word and the rest is either at most one more token (`worca projects list` means
 * `worca list`) or a real verb plus ONE argument (`projects add myproj`: `add` and
 * `remove` each take a single positional). Anything longer, or a second token that is
 * not one of the verbs (`projects need a cleanup`, `project add caching to the API`),
 * stays a prompt.
 * @param {string[]} tokens the bare positionals (flags._)
 * @returns {string|null}
 */
function mistypedCommand(tokens) {
  const [first, second] = tokens;
  const meant = nearestSubcommand(first);
  if (meant) {
    if (meant === first) return `"${meant}" is a subcommand and must come first: worca ${meant} [args] (to run a prompt with that word, use --prompt "\u2026")`;
    return `unknown subcommand "${first}"; did you mean "${meant}"? (to run a prompt, use --prompt "\u2026")`;
  }
  const verbs = SUBCOMMAND_GROUPS.get(first);
  if (!verbs) return null;
  // verb + its single argument is 3 tokens; with no verb, only the bare/2-token forms.
  if (tokens.length > 3 || (tokens.length === 3 && !verbs.includes(second))) return null;
  const pick = verbs.includes(second) ? second : 'list';
  return `unknown subcommand "${tokens.join(' ')}"; did you mean "${pick}"? `
    + `The ${first.replace(/s$/, '')} commands are top-level: worca ${verbs.join(' | ')} (to run a prompt, use --prompt "\u2026")`;
}

/** Run `argv`, the whole command line behind `worca`. Every check comes before the run, in this order. */
export async function bareRun(argv, { out, c, fail }) {
  const flags = parseArgs(argv, fail);
  const tagCheck = normaliseTags(flags.tags, { strict: true });
  if (tagCheck.errors.length) fail(`--tag: ${tagCheck.errors[0]}`);
  flags.tags = tagCheck.tags;

  if (flags.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (flags.install) {
    return runInstall(flags.install, flags.force ? ['--force'] : []);
  }
  if (flags.force) fail('--force only applies to --install <targetDir>.');

  if (flags.mock) {
    process.env.WORCA_MOCK = '1';
  }
  // The mock runner routes EVERY dontAsk spawn to the Ask Worca mock (claude-runner.mjs
  // runMock), which writes no pipeline artifact — a mock pipeline under dontAsk dies
  // at its first artifact read with no hint why. Refuse the PAIR, not the mode.
  if (flags.permissionMode === 'dontAsk' && isMockEnv()) {
    fail('--permission-mode dontAsk cannot be combined with --mock: the mock runner reserves it for the Chat assistant.');
  }

  // A defragment run needs no task text: synthesise the same brief the UI wrapper sends.
  if (flags.memoryScope && !flags.prompt && !flags.file && !flags._.length) {
    flags.prompt = flags.memoryScope === 'global' ? 'Defragment global memory.' : 'Defragment the memory of this project.';
  }
  // A plan alone is a task: the agents build it as written (plan 03 C12); with --prompt or --file, that is the request.
  const givesPlan = flags.plan !== undefined || flags.planRun !== undefined;
  if (!flags.prompt && !flags.file) {
    // Allow a bare positional prompt: `worca "do the thing"`. A lone token that
    // near-misses a subcommand, or a group word before a verb (`projects list`), is a
    // typo, not a task — refuse it here, before a pipeline row, a worktree or a
    // feature branch exists.
    if (flags._.length) {
      const mistyped = mistypedCommand(flags._);
      if (mistyped) fail(mistyped);
      flags.prompt = flags._.join(' ');
    } else if (!givesPlan) {
      fail('Provide a task with --prompt "<text>" or --file <markdown>. See --help.');
    }
  }

  const projectDir = resolve(flags.project);
  // P3-D11: a run's work folder (named by --project, or the cwd) is never a project — refused before a row or git.
  if (isNoProjectWorkDir(projectDir)) fail(NO_PROJECT_ERRORS.register);
  // P1: decided once, here — also for a schedule made without --wait (it never calls buildOrch).
  const cliMode = await cliWorkMode(projectDir, fail);
  if (cliMode.workMode === 'folder' && flags.sourceFromPrevious) fail("a Folder project run cannot start from the previous run's branch");
  // A NAMED --file must be readable BEFORE anything starts. The readers used to
  // swallow the failure and run the whole pipeline on an empty prompt with exit 0
  // — in real mode that spends tokens and cuts a worktree + feature branch for
  // nothing. Relative paths resolve against the PROJECT dir, exactly as the
  // orchestrator's own read does.
  if (flags.file) {
    const { readPromptFile } = await import('../core/runs/run-create.mjs');
    try {
      await readPromptFile(projectDir, flags.file);
    } catch (err) {
      fail(err && err.message ? err.message : String(err));
    }
  }
  // --plan / --plan-run (plan 03 C12): the shape now; the file is read below, after the workflow check.
  const planIn = planFromFlags(flags, { projectDir, cwd: process.cwd() });
  if (planIn.error) fail(planIn.error);
  const planKey = cliMode.projectKey ?? projectKey(projectDir);
  // Resolve extras against the shell cwd so relative paths are unambiguous.
  const extras = (flags.extras || []).map((p) => resolve(process.cwd(), p));
  // Each --extras path must be a readable file before anything is asked, checked or created.
  assertExtrasReadable(extras, fail);

  // Never create a run that the orchestrator would immediately pause on the total
  // budget: refuse up front (mock runs included — WORCA_MOCK is already set above).
  const { checkBudget, checkTeamTotal, checkGuardrailSet, checkStartTags } = await import('../core/run-start-checks.mjs');
  // A SCHEDULE only warns: the budget window may reset before the run starts, and the
  // start path checks it again then.
  const scheduling = wantsSchedule(flags);
  const { budget, atLimit, blocked } = checkBudget({ scheduling });
  if (!scheduling && flags.wait) fail('--wait needs --at "<when>"');
  if (!scheduling && (flags.sourceFromPrevious || flags.afterAny)) fail('--source-from-previous / --after-any need --after');
  const spec = scheduling ? readScheduleFlags(flags, { fail, projectDir }) : null;
  if (atLimit && scheduling) {
    out(c('yellow', `Note: the total cost limit is reached right now (${budgetRefusalDetail(budget)}). The run only starts if the budget allows it then.`));
  }
  if (blocked) {
    process.stderr.write(`worca: total cost limit reached: ${budgetRefusalDetail(budget)}. `
      + 'Raise it: worca config set totalCostLimitUsd <usd>\n');
    return 1;
  }

  // Team total cap (team-policy design §7, §12): soft. --past-team-cap acknowledges it once per
  // window; under --yes nobody can click, so the harness warns instead and nothing is refused here.
  {
    const { teamRunDiscover } = await import('../core/git-free/team-repo.mjs');
    const gate = await checkTeamTotal({ projectDir }, { pastTeamCap: flags.pastTeamCap, reason: flags.reason, unattended: flags.auto, discover: teamRunDiscover(cliMode.workMode, projectDir) });
    if (gate.blocked) {
      process.stderr.write(`worca: ${gate.error}. `
        + (gate.code === 'reason_required' ? 'Add --reason "<why>" with --past-team-cap.\n' : 'Continue: add --past-team-cap [--reason "<why>"]; the team sees it in Team metrics.\n'));
      return 1;
    }
  }

  // Validate --workflow before spawning anything: an unknown or archived template
  // must fail with one line, not a stack trace half-way through a run.
  // `--workflow auto` is the Auto entry (spec D15); `--no-human` means nothing elsewhere.
  if (flags.workflow === 'auto') flags.workflow = AUTO_WORKFLOW_ID;
  if (flags.humanInLoop === false && !capabilitiesOf(flags.workflow).decidesTopology) {
    out(c('yellow', '--no-human only affects the Auto workflow (--workflow auto); ignored for this run.'));
  }
  let row;
  if (flags.workflow) {
    const { assertRunnableWorkflow } = await import('../core/workflows.mjs');
    try { row = await assertRunnableWorkflow(flags.workflow); }
    catch (err) { fail(`${err && err.message ? err.message : String(err)}`); }
  }
  // A plan needs a workflow that takes one (C12, 03-6 Δ3): no --workflow means Default, which writes its own plan.
  if (planIn.plan) {
    const { workflowPlanRefusal } = await import('../shared/plan-input.mjs');
    if (!row) {
      const { assertRunnableWorkflow } = await import('../core/workflows.mjs');
      try { row = await assertRunnableWorkflow(undefined); }
      catch (err) { fail(`${err && err.message ? err.message : String(err)}`); }
    }
    const refusal = workflowPlanRefusal(row);
    if (refusal) fail(refusal);
  }
  // --guardrails: an unknown set would silently run on Permissive (_resolveGuardrails' fallback).
  if (flags.guardrailsId) {
    if (!(await checkGuardrailSet(flags.guardrailsId)).ok) fail(`unknown guardrail set "${flags.guardrailsId}" (see the Guardrails view for the ids)`);
  }
  {
    const { validateMemoryScope } = await import('../core/memory-sync.mjs');
    const reason = validateMemoryScope({ workflowId: flags.workflow || DEFAULT_WORKFLOW_ID, memoryScope: flags.memoryScope, isWorkspace: false });
    if (reason) fail(reason);
    if (flags.noMemory && flags.memoryScope) fail('--no-memory cannot be set on a Memory defragment run');
  }
  // Enforced tags (D14): project-only, no identity (no last-used source); the server's message, exit 2.
  // A Run after with no --tag checks the tags the chain will inherit and stores none (D9a, like tagGate).
  const inherits = !!flags.after && !flags.tags.length;
  const tagGate = await checkStartTags({ projectDir, tags: inherits ? undefined : flags.tags, after: inherits ? resolveAfterId(flags.after, fail) : null, person: null });
  if (tagGate.error) fail(tagGate.error);
  if (tagGate.tags) flags.tags = tagGate.tags;      // requestFromFlags and buildOrch both read flags.tags

  // Scheduled runs: write the ticket (or the repeating schedule) and exit — unless --wait
  // holds this terminal, in which case the run starts HERE, through the path below.
  let waitTicketId = null;
  if (scheduling) {
    let promptText = null;
    if (flags.file) {
      const { readPromptFile } = await import('../core/runs/run-create.mjs');
      promptText = await readPromptFile(projectDir, flags.file);
    }
    const made = await createFromFlags(flags, { projectDir, extras, promptText, spec, out, c, fail, planKey });
    if (!flags.wait) return 0;
    waitTicketId = made.ticket.id;
  }
  // A bare run's plan (C12): read once, safely, and copied into a folder of its own, removed after the run. A --wait
  // run never reads the project's file again: it runs from the copy its ticket staged (03-6 Δ2, in drive below).
  let planRun = null;   // { dir, extras, ref, title }
  if (planIn.plan && !scheduling) {
    const { readRunPlan, stageRunPlan, planRefOf } = await import('../core/run-plan.mjs');
    const { planTitle } = await import('../shared/plan-input.mjs');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    let read;
    try { read = await readRunPlan(planIn.plan, { projectDir, projectKey: planKey }); }
    catch (err) { fail(err && err.message ? err.message : String(err)); }
    const dir = await mkdtemp(join(tmpdir(), 'worca-plan-'));
    try {
      const { planPath, filePaths } = await stageRunPlan(read, dir);
      planRun = { dir, extras: [...extras, ...filePaths, planPath], ref: planRefOf(read), title: planTitle(read.text, read.name) };   // the copy last
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      fail(err && err.message ? err.message : String(err));
    }
  }
  const runEngine = resolveRunEngine({ explicit: flags.engine || null, projectDir }).engine;
  // Where agent and script steps execute (docs/e2b.md); local adds nothing to the orchestrator options.
  const execResolved = resolveRunExecEnv({ explicit: flags.execEnv || null, projectDir, engine: runEngine, workMode: cliMode.workMode });
  if (execResolved.fallback) process.stderr.write(`worca: ${execResolved.fallback}.\n`);
  const execEnv = selectExecEnv(execResolved.execEnv);
  const buildOrch = async (plan = planRun) => (await import('../core/engine-select.mjs')).createOrchestratorFor({
    projectDir,
    workMode: cliMode.workMode,
    ...(cliMode.projectKey ? { projectKey: cliMode.projectKey } : {}),
    prompt: flags.prompt || undefined,
    promptFile: flags.file || undefined,
    title: flags.title || plan?.title || undefined,
    extras: plan ? plan.extras : extras,
    ...(plan ? { planRef: plan.ref, titleLocked: true } : {}),   // D9: a plan's title is kept
    workflowId: flags.workflow || undefined,
    memoryScope: flags.memoryScope || undefined,
    ...(flags.noMemory ? { noMemory: true } : {}),
    ...(flags.guardrailsId ? { guardrailsId: flags.guardrailsId } : {}),
    branch: { source: flags.sourceBranch, feature: flags.featureBranch, ...(flags.onSourceBranch ? { sameAsSource: true } : {}) },
    claude: {
      permissionMode: flags.permissionMode,
      model: flags.model,
      mock: flags.mock,
      ...(runEngine !== 'claude' ? { engine: runEngine } : {}),
      ...(flags.allowUnguardedEngine ? { allowUnguardedEngine: true } : {}),
    },
    ...(execEnv !== 'local' ? { execEnv, ...(execResolved.source !== 'run' ? { execEnvDefault: true } : {}) } : {}),
    ...(execResolved.fallback ? { execEnvFallback: execResolved.fallback } : {}),   // the run log says why it runs locally
    auto: flags.auto,
    humanInLoop: flags.humanInLoop === false ? false : undefined,
    ...(flags.nightMode ? { nightMode: true } : {}),
    ...(flags.tags.length ? { tags: flags.tags } : {}),
  });

  if (waitTicketId) {
    const code = await waitAndRun({
      ticketId: waitTicketId, tz: spec.tz, out, c,
      retag: (tags) => { flags.tags = tags; },
      drive: async (onPipelineId) => {
        let plan = null;
        if (planIn.plan) {
          // The fired ticket's copy, as the server reads one: its own stage folder, named for its planRef (C7).
          const { getTicket } = await import('../core/scheduler.mjs');
          const { planAtStart } = await import('../core/run-plan-start.mjs');
          const t = getTicket(waitTicketId, { withRequest: true });
          const stored = (t && t.request && t.request.internal) || {};
          const got = await planAtStart(t.request, { internal: { ticket: t }, stored, runId: t.id, workflow: row,
            target: { noProject: false, projectDir, projectKey: planKey, workspaceId: null } });
          if (got.refusal) {
            process.stderr.write(`worca: ${got.refusal}\n`);
            return { code: 2, status: 'error', pipelineId: null, detail: got.refusal };
          }
          plan = { extras: [...(Array.isArray(stored.extrasPaths) ? stored.extrasPaths : []), ...got.plan.extras], ref: got.plan.ref, title: got.plan.title };
        }
        const o = await buildOrch(plan);
        o.on('state', (st) => { if (st && typeof st.id === 'string' && st.id) onPipelineId(st.id); });
        out(c('bold', `orchestrator, project: ${projectDir}`));
        if (flags.mock) out(c('yellow', 'mock mode: no claude will be spawned'));
        const exit = await attachAndDrive(o, flags, () => o.run(), { out, c, fail });
        const st = o.state || {};
        return { code: exit, status: st.status || (exit === 0 ? 'done' : 'error'), pipelineId: st.id || null, reason: st.status === 'paused' ? (st.pauseReason || 'paused') : null, limitEngine: st.status === 'paused' ? (st.limitEngine || null) : null };
      },
    });
    await drainTeamPushes();
    return code;
  }
  let code;
  try {
    const orch = await buildOrch();

    out(c('bold', `orchestrator, project: ${projectDir}`));
    if (flags.mock) out(c('yellow', 'mock mode: no claude will be spawned'));

    code = await attachAndDrive(orch, flags, () => orch.run(), { out, c, fail });
  } finally {
    // The run copied the plan into its own folder when it started; resume reads that copy, never this one.
    if (planRun) await (await import('node:fs/promises')).rm(planRun.dir, { recursive: true, force: true }).catch(() => {});
  }
  await drainTeamPushes();
  return code;
}
