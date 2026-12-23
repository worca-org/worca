// src/core/exec-env/harness-exec.mjs — the execution environment of a live run (plans/e2b-execution-design.md §17–§18).
// Local is the ABSENCE of all of this: `host.execEnv` stays null, and every function below returns at once on a local run,
// so a local run's options, state, outcome and resume point gain no key. A remote run asks the registry for its backend;
// nothing here names a provider.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { artifactPaths } from '../runs/run-create.mjs';
import { appendAudit } from '../runs/run-record.mjs';
import { worcaHome } from '../projects.mjs';
import { runRootMode, execEnvLimit } from '../settings.mjs';
import { resolveSetting } from '../settings-cascade.mjs';
import { secretPathsFor } from '../secret-paths.mjs';
import { MEMORY_INJECTED_ENTRY } from '../memory-sync.mjs';
import { brokerEnabled } from '../broker-client.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { getExecBackend, ExecEnvLostError, ExecEnvSyncError, LOST_HINT } from './index.mjs';
import { remoteHarnessRefusal, remotePreflight, withArticle, instanceTag } from './policy.mjs';
import { RemoteExecEnv, SCRIPT_SUPPORT_FILES } from './remote-env.mjs';
import { acquireSandboxSlot } from './slots.mjs';
import { resolveRunEnvironment } from './project-env.mjs';
import { markTerminal, REASON } from '../failure-policy.mjs';
import { effectiveNightConfig } from '../night/effective.mjs';
import { firstLine } from '../run-text.mjs';

/** The backend of a remote run; null on local runs. */
export function execBackend(host) { return host.execEnvKind === 'local' ? null : getExecBackend(host.execEnvKind); }

export function execLog(host, level, msg) { host._log(host.execEnvKind, level, msg); }

/** The run's state names every harness its steps use (`runEngines`, U sorted) when there is more than one; a
 *  one-harness run's state has no such key (and a resume that moved every step to one harness drops it). */
export function noteRunEngines(host) {
  const { engines } = host._harnessPlan();
  if (engines.length > 1) host.state.runEngines = engines;
  else delete host.state.runEngines;
}

/** The steps on a harness other than the default one, as [{ step, engine }] (_harnessPlan over the nodes the latest
 *  gate judged): a remote run runs every step on one harness. */
export function execEnvElsewhere(host) {
  const dflt = host.claude.engine || 'claude';
  const plan = host._harnessPlan();
  return Object.entries(plan.steps).filter(([e]) => e !== dflt).flatMap(([engine, steps]) => steps.map((step) => ({ step, engine })));
}

/** A remote environment that is only the saved default does not apply to a run whose steps use more than one
 *  harness: the run runs locally, and its log says why (opts.execEnvFallback). Idempotent; a resume keeps its run's. */
export function execEnvDefaultFallback(host) {
  const b = host._execBackend;
  if (!b || !host._execEnvDefault || host.resumeOpts) return;
  if (!host._execEnvElsewhere().length) return;
  // _execBackend is a getter over execEnvKind: setting the kind alone makes it null.
  host.execEnvKind = 'local';
  delete host.state.execEnv;
  host.opts.execEnvFallback = `the saved ${b.title} default does not apply to a run whose steps use more than one harness; it runs locally`;
}

/** Sync: the server's 409 path and the run-start gate. null on local runs. */
export function execEnvStartRefusal(host) {
  const b = host._execBackend;
  if (!b) return null;
  const { errors } = host._execEnvPreflight();
  return errors.length ? `${b.title} execution cannot start: ${errors.join(' ')}` : null;
}

/** The generic remote-run checks (policy.mjs) + the backend's own, de-duplicated in order: for e2b, whose
 *  preflight also runs remotePreflight, the result is exactly today's list. */
export function execEnvPreflight(host) {
  const b = host._execBackend;
  const ctx = { engine: host.claude.engine, isWorkspace: host.isWorkspace, workMode: host.workMode,
    mock: mockEnabled({ mock: host.claude.mock }), brokerOn: brokerEnabled(),
    // host.runRootMode is set only at _setupRunRoot, after the gate; until then the setting decides.
    runRootMode: host.runRootMode || runRootMode(),
    // Set by the gate's async half (_engineChecks), which every start and resume path runs first; until then
    // (undefined) the backend asks for the sign-in.
    needsSignIn: host._codexSignIn };
  const own = b.preflight(ctx);
  // An explicit remote pick on a run whose steps use more than one harness (a saved default steps aside instead).
  const harness = host._execEnvDefault ? null : remoteHarnessRefusal(b.title, host.claude.engine || 'claude', host._execEnvElsewhere());
  return { errors: [...new Set([...remotePreflight({ title: b.title, ...ctx }), ...own.errors, ...(harness ? [harness] : [])])], warnings: own.warnings };
}

/** maxConcurrent | maxWaitMin: the backend's user setting, else its capability default. 0 on a local run. */
export function sandboxLimit(host, which) { return host._execBackend ? execEnvLimit(host._execBackend, which) : 0; }

export function execEnvMaxWaitMs(host) { return host._execEnvLimit('maxWaitMin') * 60_000; }

export function openExecClient(host) { return host._execBackend.open({ mock: mockEnabled({ mock: host.claude.mock }) }); }

/** After setup (worktree, context, memory, engine config): one sandbox for this run. */
export async function startExecEnv(host) {
  const b = host._execBackend;
  if (!b) return;
  for (const w of host._execEnvPreflight().warnings) host._execLog('warn', w);
  const maxWait = host._execEnvLimit('maxWaitMin');
  const grace = effectiveNightConfig(host.projectDir)?.config?.graceMinutes;
  if (Number.isFinite(grace) && grace >= maxWait) {
    host._execLog('warn', `Away mode answers after ${grace} min, but ${withArticle(b.label)} waits at most ${maxWait} min for an answer; lower the Away grace or raise "Max wait for an answer".`);
  }
  const client = await host._openExecClient();
  // Which environment (template) the sandbox starts from, and whether its build is stale: never blocks.
  const target = resolveRunEnvironment(b, host.members[0].projectKey);
  for (const n of target.notes) host._execLog(n.level, n.text);
  const signal = AbortSignal.any([host.abort.signal, host.pauseAbort.signal]);
  try {
    host._execEnvRelease = await acquireSandboxSlot({
      pool: b.name, cap: host._execEnvLimit('maxConcurrent'), signal,
      countRunning: client.countRunning ? () => client.countRunning() : null,
      onWait: ({ cap }) => {
        host.state.execEnvWaiting = true;
        host._execLog('info', `waiting for ${withArticle(b.label)} slot (${cap} of ${cap} in use)`);
        host._emit('state', host.getState());
      },
    });
  } finally {
    // Also on a stop/pause while queued: a stopped or paused run must not keep showing "waiting".
    if (host.state.execEnvWaiting) { delete host.state.execEnvWaiting; host._emit('state', host.getState()); }
  }
  const env = new RemoteExecEnv(host._execEnvOpts(client, target));
  try { await env.start(); }
  catch (err) {
    await env.close('start failed').catch(() => {});
    host._releaseExecEnvSlot();
    throw markTerminal(err instanceof ExecEnvLostError ? err : new Error(`${b.label} setup failed: ${err?.message || err}`, { cause: err }));
  }
  host.execEnv = env;
  host.state.execEnvSandbox = env.sandboxId;
  host._execLog('info', `agents and scripts run in ${b.label} ${env.sandboxId} (${b.environmentNoun} ${target.name} from ${target.from}${client.describe ? `, ${client.describe()}` : ''})`);
  await host._buildSandboxGraph();
  await host._persist(); host._emit('state', host.getState());
}

/** `target`: resolveRunEnvironment's { name, buildId, rebuild }; a reconnect starts nothing, so it has no name or build. */
export function execEnvOpts(host, client, target) {
  const m = host.members[0];
  const paths = artifactPaths(host.projectDir, host.workspaceKey);
  const entries = host.injectedPaths?.[m.projectKey] || [];
  return { backend: host._execBackend, client, environment: target?.name ?? null, environmentBuild: target?.buildId ?? null,
    rebuildHint: target?.rebuild,
    worktreeDir: host.workDirs.get(m.projectKey), pipelineDir: host.pipeline.dir,
    storeRoots: [paths.plans, paths.reviews], mcpConfigPath: host.mcpConfigPath,
    // §8.8 injected paths (memory mount, skills); the code graph is built in the sandbox instead. Engine config files
    // (Cursor's .cursor/*.json) are not overlaid at start: the adapter mirrors them per spawn (syncEngineFiles), which
    // also removes the ones it no longer writes and hides them from the sandbox clone's git.
    injected: entries.filter((e) => e.kind !== 'engineConfig').map((e) => e.path).filter(Boolean),
    // Re-uploaded when the host changes them mid-run: the memory rules mount (refreshMount), self-ignoring.
    refreshPaths: entries.filter((e) => e.kind === MEMORY_INJECTED_ENTRY.kind).map((e) => e.path),
    // Kept out of the sync tree: the same entries _excludePathspecs keeps out of the host's staging. Not Cursor's
    // engine files: syncEngineFiles' info/exclude line keeps worca's own out of the patch, and a .cursor file the
    // project tracks (registered on every Cursor run) must still bring the agent's edits home.
    syncExcludes: entries.filter((e) => e?.path && e.kind !== 'claudeMdSection' && e.kind !== 'engineConfig').map((e) => e.path),
    // The run-root CLAUDE.md sits above the worktree; Claude Code loads it from a parent dir.
    supportFiles: [...SCRIPT_SUPPORT_FILES, ...(host.runRoot ? [join(host.runRoot, 'CLAUDE.md')] : [])],
    metadata: { worca: '1', worcaInstance: instanceTag(worcaHome()), worcaRunId: host.pipeline.id, worcaProject: m.projectKey },
    // Untracked and changed files matching these stay on this machine (secret-paths.mjs); the project adds its own.
    secretPaths: secretPathsFor({ secretPaths: resolveSetting('secretPaths', { projectDir: host.projectDir, projectKey: m.projectKey }).value }),
    // The sandbox's outbound network: null (open) unless the project's E2B egress setting is `allow`.
    network: target?.network ?? null,
    scratchDir: host._execEnvScratchDir(),
    // The `.mcp.json` approvals a Claude spawn applies (orchestrator mcpjsonProjectDir); a workspace uses the worktree.
    mcpjsonProjectDir: host.isWorkspace ? null : host.projectDir,
    log: (level, msg) => host._execLog(level, msg),
    // Files from the sandbox that only a person runs later (npm scripts, VS Code tasks): the run page lists them.
    onReview: (items) => {
      const have = Array.isArray(host.state.execEnvReview) ? host.state.execEnvReview : [];
      const add = items.filter((i) => !have.some((h) => h.path === i.path)).map(({ path, why }) => ({ path, why }));
      if (!add.length) return;
      host.state.execEnvReview = [...have, ...add];
      host._emit('state', host.getState());
    },
    onMaxWait: () => host._execEnvMaxWaitReached(),
    // A first-use image build while the sandbox starts (backends/docker.mjs): the run page's "building the sandbox image".
    onPhase: (phase) => {
      if (phase) host.state.execEnvPreparing = phase;
      else if (!Object.hasOwn(host.state, 'execEnvPreparing')) return;
      else delete host.state.execEnvPreparing;
      host._emit('state', host.getState());
    },
    // The run page's "answer by" line: when the parked sandbox is released if the question stays open.
    onPark: (until) => {
      if (until) host.state.execEnvWaitUntil = new Date(until).toISOString();
      else if (!Object.hasOwn(host.state, 'execEnvWaitUntil')) return;
      else delete host.state.execEnvWaitUntil;
      host._emit('state', host.getState());
    } };
}

export function execEnvScratchDir(host) { return join(worcaHome(), 'tmp', host.execEnvKind, host.pipeline.id); }

export function releaseExecEnvSlot(host) { const r = host._execEnvRelease; host._execEnvRelease = null; r?.(); }

/** done / stopped / error, from the finally: free the sandbox and the slot (the files and code
 *  came home after every spawn and in _buildResults). */
export async function finishExecEnv(host) {
  const ee = host.execEnv;
  // A resumed run that ended before (or while) reconnecting still owns its parked sandbox.
  if (!ee) { await host._dropSavedSandbox(); host._releaseExecEnvSlot(); return; }
  try { if (!ee.lost && !ee.syncFailure) await ee.syncBack(); }
  catch (err) { host._execLog('error', `final sync failed: ${err?.message || err}`); }
  finally { await ee.close('run ended').catch(() => {}); host._releaseExecEnvSlot(); }
}

/** The parked sandbox of a resume point this run never reconnected to (stop from paused, a resume
 *  that failed): killed, and its host scratch dir removed. */
export async function dropSavedSandbox(host) {
  const id = host._savedExecEnv?.sandboxId;
  if (!id || host.execEnv) return;
  // The saved record names its own backend.
  let b = null; try { b = getExecBackend(host._savedExecEnv.kind || host.execEnvKind); } catch { return; }
  const client = await Promise.resolve().then(() => b.open({ mock: mockEnabled({ mock: host.claude.mock }) })).catch(() => null);
  await client?.remove(id).catch(() => {});
  if (host.pipeline?.id) await rm(host._execEnvScratchDir(), { recursive: true, force: true }).catch(() => {});
}

/** paused / drain: sync, then let the provider keep it for the backend's max wait (clarify: long-wait-policy). */
export async function parkExecEnv(host) {
  const ee = host.execEnv;
  if (!ee || ee.lost) { host._releaseExecEnvSlot(); return; }
  if (host._execEnvReleaseOnPark) {
    // The max wait ran out (_execEnvMaxWaitReached): bring the last files home, release the sandbox, and leave a
    // resume point without a sandbox id, so the resume starts a fresh one.
    host._execEnvReleaseOnPark = false;
    try { await ee.syncBack(); }
    catch (err) { host._execLog('warn', `syncing the sandbox before releasing it failed: ${err?.message || err}`); }
    await ee.close('max wait reached').catch(() => {});
    if (host.state.resumePoint) host.state.resumePoint.execEnv = { kind: host.execEnvKind };
    host._releaseExecEnvSlot();
    return;
  }
  // Park whatever the sync did: an unparked sandbox's heartbeat would renew it for as long as the
  // server runs. A patch that did not apply is kept in the pipeline dir; the resume fails on it.
  try { await ee.syncBack(); }
  catch (err) { host._execLog('error', `syncing the sandbox before the pause failed: ${err?.message || err}`); }
  try { await ee.park(host._execEnvMaxWaitMs()); }
  catch (err) { host._execLog('warn', `parking the sandbox failed: ${err?.message || err}`); }
  if (host.state.resumePoint) host.state.resumePoint.execEnv = ee.resumeRecord();   // syncedTree moved
  host._releaseExecEnvSlot();        // the in-process count; the provider's running count still sees it
}

/** Resume: reconnect to the parked sandbox, or fail cleanly (clarify: sandbox-loss). The
 *  preflight refusal already ran before the row was claimed. */
export async function resumeExecEnv(host) {
  const b = host._execBackend;
  if (!b) return;
  const record = host._savedExecEnv;
  if (!record?.sandboxId) { await host._startExecEnv(); return; }   // paused before the sandbox existed
  const client = await host._openExecClient();
  host._execEnvRelease = await acquireSandboxSlot({ pool: b.name, cap: host._execEnvLimit('maxConcurrent'), force: true });
  const { rebuild } = resolveRunEnvironment(b, host.members[0].projectKey);
  try { host.execEnv = await RemoteExecEnv.reconnect(record, host._execEnvOpts(client, { name: null, rebuild })); }
  catch (err) {
    host._releaseExecEnvSlot();
    if (err?.sandboxGone) {
      // The parked sandbox ended (its max wait, a provider restart): every finished step is already home, so
      // continue in a fresh one. A step whose agent session lived in the old sandbox re-runs fresh.
      host._execLog('warn', `sandbox ${record.sandboxId} is gone (${firstLine(err.message)}); starting a fresh ${b.label} from the work so far`);
      await appendAudit(host.pipeline.dir, `Resume: the ${b.label} ${record.sandboxId} was gone; continued in a fresh one.`);
      await host._startExecEnv();
      return;
    }
    throw markTerminal(err instanceof ExecEnvLostError || err instanceof ExecEnvSyncError ? err
      : new ExecEnvLostError(`The run's ${b.label} could not be resumed (${err?.message || err}); it may have outlived the ${host._execEnvLimit('maxWaitMin')}-minute wait. ${LOST_HINT}`, { cause: err }));
  }
  // The project's environment was built or changed while the run was paused: the reconnect brought the work
  // home, so continue in a fresh sandbox from the new one. A record without `environment` predates this check.
  const target = record.environment ? resolveRunEnvironment(b, host.members[0].projectKey) : null;
  const was = (name, build) => `${name}${build ? ` (build ${build})` : ''}`;
  if (target && (target.name !== record.environment || (target.buildId || null) !== (record.environmentBuild || null))) {
    const change = `${was(record.environment, record.environmentBuild)} → ${was(target.name, target.buildId)}`;
    host._execLog('info', `the run's ${b.environmentNoun} changed while it was paused (${change}); replacing sandbox ${record.sandboxId} with a fresh ${b.label}`);
    await appendAudit(host.pipeline.dir, `Resume: the ${b.environmentNoun} changed (${change}); continued in a fresh ${b.label}.`);
    const old = host.execEnv; host.execEnv = null;
    await old.close('environment changed').catch(() => {});
    host._releaseExecEnvSlot();
    await host._startExecEnv();
    return;
  }
  host.state.execEnvSandbox = host.execEnv.sandboxId;
}

/** The ask outlived the backend's max wait while the sandbox was parked (the provider ends it at the same time).
 *  The run PAUSES instead of failing: a parked sandbox runs nothing, every finished step is already home, and a
 *  resume starts a fresh sandbox from that work (a step whose agent session was in the old sandbox re-runs fresh).
 *  The sandbox is released by _parkExecEnv once the pause has unwound, so no in-flight catch sees it lost. */
export function execEnvMaxWaitReached(host) {
  const ee = host.execEnv; const pq = host.pendingQuestion;
  const ms = host._execEnvMaxWaitMs();
  const label = host._execBackend.label;
  if (!pq) {
    // Nothing waits any more (answered as the timer fired): release it the old way.
    if (ee && !ee.lost) ee.lost = new ExecEnvLostError(`No answer within ${Math.round(ms / 60_000)} min: the run's ${label} was released. ${LOST_HINT}`);
    ee?.close('max wait reached').catch(() => {});
    return;
  }
  const detail = `No answer within ${Math.round(ms / 60_000)} min: the run's ${label} was released to free its slot. Resume continues in a fresh ${label} from the work so far.`;
  host._execEnvReleaseOnPark = true;
  host._pauseFor(REASON.ERROR, new Error(detail), { detail });
  host.pause();
}
