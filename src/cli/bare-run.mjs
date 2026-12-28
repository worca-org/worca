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
import { attachAndDrive, awaitBackgroundChecks, signalExitCode, budgetRefusalDetail, drainTeamPushes } from './shared.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk'];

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
    nightMode: false,

    pastTeamCap: false,
    reason: undefined,
    install: null,
    force: false,

    sourceBranch: undefined,
    featureBranch: undefined,
    onSourceBranch: false,
    memoryScope: undefined,
    noMemory: false,
    noCheckoutSettings: false,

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
    '--plan': 'plan',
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
    if (arg === '--no-checkout-settings') { out.noCheckoutSettings = true; continue; }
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
        for (const part of String(value).split(',')) {
          const p = part.trim();
          if (p) out.extras.push(p);
        }
      } else if (key === 'tags') {
        out.tags.push(String(value));
      } else if (key === 'permissionMode' && !PERMISSION_MODES.includes(String(value))) {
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

async function cliWorkMode(projectDir, fail) {
  const gitOn = (await gitState()).available;
  const row = getProjectByPath(projectDir);
  const workMode = workModeForStart({ projectDir }, { getProjectByPath: () => row, gitAvailable: gitOn });
  if (!isDir(projectDir)) fail(`The folder is missing: ${projectDir}`);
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

function nearestSubcommand(token) {
  if (!token || /\s/.test(token)) return null;
  for (const name of [...SUBCOMMANDS, 'help', 'version']) {
    if (token.length >= 3 && name.length > token.length && name.startsWith(token)) return name;
  }
  let best = null;
  let bestD = 3;
  for (const name of [...SUBCOMMANDS, 'help', 'version']) {
    const d = editDistance(token, name);
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}

const SUBCOMMAND_GROUPS = new Map([
  ['project', ['add', 'list', 'remove']],
  ['projects', ['add', 'list', 'remove']],
]);

function mistypedCommand(tokens) {
  const [first, second] = tokens;
  const meant = nearestSubcommand(first);
  if (meant) {
    if (meant === first) return `"${meant}" is a subcommand and must come first: worca ${meant} [args] (to run a prompt with that word, use --prompt "\u2026")`;
    return `unknown subcommand "${first}"; did you mean "${meant}"? (to run a prompt, use --prompt "\u2026")`;
  }
  const verbs = SUBCOMMAND_GROUPS.get(first);
  if (!verbs) return null;
  if (tokens.length > 3 || (tokens.length === 3 && !verbs.includes(second))) return null;
  const pick = verbs.includes(second) ? second : 'list';
  return `unknown subcommand "${tokens.join(' ')}"; did you mean "${pick}"? `
    + `The ${first.replace(/s$/, '')} commands are top-level: worca ${verbs.join(' | ')} (to run a prompt, use --prompt "\u2026")`;
}

export async function bareRun(argv, { out, c, fail, warnCli }) {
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
  if (flags.permissionMode === 'dontAsk' && isMockEnv()) {
    fail('--permission-mode dontAsk cannot be combined with --mock: the mock runner reserves it for the Chat assistant.');
  }

  if (flags.memoryScope && !flags.prompt && !flags.file && !flags._.length) {
    flags.prompt = flags.memoryScope === 'global' ? 'Defragment global memory.' : 'Defragment the memory of this project.';
  }
  const givesPlan = flags.plan !== undefined || flags.planRun !== undefined;
  if (!flags.prompt && !flags.file) {
    if (flags._.length) {
      const mistyped = mistypedCommand(flags._);
      if (mistyped) fail(mistyped);
      flags.prompt = flags._.join(' ');
    } else if (!givesPlan) {
      fail('Provide a task with --prompt "<text>" or --file <markdown>. See --help.');
    }
  }

  const projectDir = resolve(flags.project);
  if (isNoProjectWorkDir(projectDir)) fail(NO_PROJECT_ERRORS.register);
  const cliMode = await cliWorkMode(projectDir, fail);
  if (cliMode.workMode === 'folder' && flags.sourceFromPrevious) fail("a Folder project run cannot start from the previous run's branch");
  if (flags.file) {
    const { readPromptFile } = await import('../core/runs/run-create.mjs');
    try {
      await readPromptFile(projectDir, flags.file);
    } catch (err) {
      fail(err && err.message ? err.message : String(err));
    }
  }

  const planIn = planFromFlags(flags, { projectDir, cwd: process.cwd() });
  if (planIn.error) fail(planIn.error);
  const planKey = cliMode.projectKey ?? projectKey(projectDir);
  const extras = (flags.extras || []).map((p) => resolve(process.cwd(), p));
  assertExtrasReadable(extras, fail);

  const { checkBudget, checkTeamTotal, checkGuardrailSet, checkStartTags } = await import('../core/run-start-checks.mjs');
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

  {
    const { teamRunDiscover } = await import('../core/git-free/team-repo.mjs');
    const gate = await checkTeamTotal({ projectDir }, { pastTeamCap: flags.pastTeamCap, reason: flags.reason, unattended: flags.auto, discover: teamRunDiscover(cliMode.workMode, projectDir) });
    if (gate.blocked) {
      process.stderr.write(`worca: ${gate.error}. `
        + (gate.code === 'reason_required' ? 'Add --reason "<why>" with --past-team-cap.\n' : 'Continue: add --past-team-cap [--reason "<why>"]; the team sees it in Team metrics.\n'));
      return 1;
    }
  }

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

  if (flags.guardrailsId) {
    if (!(await checkGuardrailSet(flags.guardrailsId)).ok) fail(`unknown guardrail set "${flags.guardrailsId}" (see the Guardrails view for the ids)`);
  }
  {
    const { validateMemoryScope } = await import('../core/memory-sync.mjs');
    const reason = validateMemoryScope({ workflowId: flags.workflow || DEFAULT_WORKFLOW_ID, memoryScope: flags.memoryScope, isWorkspace: false });
    if (reason) fail(reason);
    if (flags.noMemory && flags.memoryScope) fail('--no-memory cannot be set on a Memory defragment run');
  }
  const inherits = !!flags.after && !flags.tags.length;
  const tagGate = await checkStartTags({ projectDir, tags: inherits ? undefined : flags.tags, after: inherits ? resolveAfterId(flags.after, fail) : null, person: null });
  if (tagGate.error) fail(tagGate.error);
  if (tagGate.tags) flags.tags = tagGate.tags;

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
  let planRun = null;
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
      planRun = { dir, extras: [...extras, ...filePaths, planPath], ref: planRefOf(read), title: planTitle(read.text, read.name) };
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      fail(err && err.message ? err.message : String(err));
    }
  }
  if (flags.noCheckoutSettings && !(await import('../core/flags.mjs')).flagEnabled('prReview')) {
    fail('--no-checkout-settings needs the PR review Labs flag (WORCA_FLAGS=prReview)');
  }
  const runEngine = resolveRunEngine({ explicit: flags.engine || null, projectDir }).engine;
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
    ...(plan ? { planRef: plan.ref, titleLocked: true } : {}),
    workflowId: flags.workflow || undefined,
    memoryScope: flags.memoryScope || undefined,
    ...(flags.noMemory ? { noMemory: true } : {}),
    ...(flags.noCheckoutSettings ? { noCheckoutSettings: true } : {}),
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
    ...(execResolved.fallback ? { execEnvFallback: execResolved.fallback } : {}),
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
        const exit = await attachAndDrive(o, flags, () => o.run(), { out, c, fail, ...(warnCli ? { warnCli } : {}) });
        const interrupted = await awaitBackgroundChecks(o);
        const st = o.state || {};
        return { code: signalExitCode(interrupted, exit), status: st.status || (exit === 0 ? 'done' : 'error'), pipelineId: st.id || null, reason: st.status === 'paused' ? (st.pauseReason || 'paused') : null, limitEngine: st.status === 'paused' ? (st.limitEngine || null) : null };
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

    code = await attachAndDrive(orch, flags, () => orch.run(), { out, c, fail, ...(warnCli ? { warnCli } : {}) });
    code = signalExitCode(await awaitBackgroundChecks(orch), code);
  } finally {
    if (planRun) await (await import('node:fs/promises')).rm(planRun.dir, { recursive: true, force: true }).catch(() => {});
  }
  await drainTeamPushes();
  return code;
}
