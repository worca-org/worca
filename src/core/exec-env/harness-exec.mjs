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
import { lockdownFor, lockedNodeKey, writesOutputsNodeKey } from '../graph/agent-lockdown.mjs';

export function execBackend(host) { return host.execEnvKind === 'local' ? null : getExecBackend(host.execEnvKind); }

export function execLog(host, level, msg) { host._log(host.execEnvKind, level, msg); }

export function noteRunEngines(host) {
  const { engines } = host._harnessPlan();
  if (engines.length > 1) host.state.runEngines = engines;
  else delete host.state.runEngines;
}

export function execEnvElsewhere(host) {
  const dflt = host.claude.engine || 'claude';
  const plan = host._harnessPlan();
  return Object.entries(plan.steps).filter(([e]) => e !== dflt).flatMap(([engine, steps]) => steps.map((step) => ({ step, engine })));
}

export function execEnvDefaultFallback(host) {
  const b = host._execBackend;
  if (!b || !host._execEnvDefault || host.resumeOpts) return;
  // Why: A locked-down step's guards cannot run inside a sandbox, so the run steps aside to the host.
  const nodes = host._checkNodes();
  const locked = lockedNodeKey(nodes);
  const outputsOnly = writesOutputsNodeKey(nodes);
  if (!locked && !outputsOnly && !host._execEnvElsewhere().length) return;
  host.execEnvKind = 'local';
  delete host.state.execEnv;
  const why = !locked && outputsOnly
    ? `a workflow with a step that writes only its own outputs ("${outputsOnly}")`
    : locked
      ? `a workflow with a locked-down step ("${locked}")`
      : 'a run whose steps use more than one harness';
  host.opts.execEnvFallback = `the saved ${b.title} default does not apply to ${why}; it runs locally`;
}

export function execEnvStartRefusal(host) {
  const b = host._execBackend;
  if (!b) return null;
  const { errors } = host._execEnvPreflight();
  return errors.length ? `${b.title} execution cannot start: ${errors.join(' ')}` : null;
}

export function execEnvPreflight(host) {
  const b = host._execBackend;
  const ctx = { engine: host.claude.engine, isWorkspace: host.isWorkspace, workMode: host.workMode,
    mock: mockEnabled({ mock: host.claude.mock }), brokerOn: brokerEnabled(),
    runRootMode: host.runRootMode || runRootMode(),
    needsSignIn: host._codexSignIn };
  const own = b.preflight(ctx);
  const harness = host._execEnvDefault ? null : remoteHarnessRefusal(b.title, host.claude.engine || 'claude', host._execEnvElsewhere());
  const key = lockedNodeKey(host._checkNodes());
  const lockdown = key ? `the step "${key}" runs locked down (${lockdownFor(key).why}), and its guards cannot run inside the sandbox. Pick Local for this workflow.` : null;
  const outKey = writesOutputsNodeKey(host._checkNodes());
  const outputsOnly = outKey ? `the step "${outKey}" writes only its own outputs, and its guard cannot run inside the sandbox. Pick Local for this workflow.` : null;
  return { errors: [...new Set([...remotePreflight({ title: b.title, ...ctx }), ...own.errors, ...(harness ? [harness] : []), ...(lockdown ? [lockdown] : []), ...(outputsOnly ? [outputsOnly] : [])])], warnings: own.warnings };
}

export function sandboxLimit(host, which) { return host._execBackend ? execEnvLimit(host._execBackend, which) : 0; }

export function execEnvMaxWaitMs(host) { return host._execEnvLimit('maxWaitMin') * 60_000; }

export function openExecClient(host) { return host._execBackend.open({ mock: mockEnabled({ mock: host.claude.mock }) }); }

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

export function execEnvOpts(host, client, target) {
  const m = host.members[0];
  const paths = artifactPaths(host.projectDir, host.workspaceKey);
  const entries = host.injectedPaths?.[m.projectKey] || [];
  return { backend: host._execBackend, client, environment: target?.name ?? null, environmentBuild: target?.buildId ?? null,
    rebuildHint: target?.rebuild,
    worktreeDir: host.workDirs.get(m.projectKey), pipelineDir: host.pipeline.dir,
    storeRoots: [paths.plans, paths.reviews], mcpConfigPath: host.mcpConfigPath,
    injected: entries.filter((e) => e.kind !== 'engineConfig').map((e) => e.path).filter(Boolean),
    refreshPaths: entries.filter((e) => e.kind === MEMORY_INJECTED_ENTRY.kind).map((e) => e.path),
    syncExcludes: entries.filter((e) => e?.path && e.kind !== 'claudeMdSection' && e.kind !== 'engineConfig').map((e) => e.path),
    supportFiles: [...SCRIPT_SUPPORT_FILES, ...(host.runRoot ? [join(host.runRoot, 'CLAUDE.md')] : [])],
    metadata: { worca: '1', worcaInstance: instanceTag(worcaHome()), worcaRunId: host.pipeline.id, worcaProject: m.projectKey },
    secretPaths: secretPathsFor({ secretPaths: resolveSetting('secretPaths', { projectDir: host.projectDir, projectKey: m.projectKey }).value }),
    network: target?.network ?? null,
    scratchDir: host._execEnvScratchDir(),
    mcpjsonProjectDir: host.isWorkspace ? null : host.projectDir,
    log: (level, msg) => host._execLog(level, msg),
    onReview: (items) => {
      const have = Array.isArray(host.state.execEnvReview) ? host.state.execEnvReview : [];
      const add = items.filter((i) => !have.some((h) => h.path === i.path)).map(({ path, why }) => ({ path, why }));
      if (!add.length) return;
      host.state.execEnvReview = [...have, ...add];
      host._emit('state', host.getState());
    },
    onMaxWait: () => host._execEnvMaxWaitReached(),
    onPhase: (phase) => {
      if (phase) host.state.execEnvPreparing = phase;
      else if (!Object.hasOwn(host.state, 'execEnvPreparing')) return;
      else delete host.state.execEnvPreparing;
      host._emit('state', host.getState());
    },
    onPark: (until) => {
      if (until) host.state.execEnvWaitUntil = new Date(until).toISOString();
      else if (!Object.hasOwn(host.state, 'execEnvWaitUntil')) return;
      else delete host.state.execEnvWaitUntil;
      host._emit('state', host.getState());
    } };
}

export function execEnvScratchDir(host) { return join(worcaHome(), 'tmp', host.execEnvKind, host.pipeline.id); }

export function releaseExecEnvSlot(host) { const r = host._execEnvRelease; host._execEnvRelease = null; r?.(); }

export async function finishExecEnv(host) {
  const ee = host.execEnv;
  if (!ee) { await host._dropSavedSandbox(); host._releaseExecEnvSlot(); return; }
  try { if (!ee.lost && !ee.syncFailure) await ee.syncBack(); }
  catch (err) { host._execLog('error', `final sync failed: ${err?.message || err}`); }
  finally { await ee.close('run ended').catch(() => {}); host._releaseExecEnvSlot(); }
}

export async function dropSavedSandbox(host) {
  const id = host._savedExecEnv?.sandboxId;
  if (!id || host.execEnv) return;
  let b = null; try { b = getExecBackend(host._savedExecEnv.kind || host.execEnvKind); } catch { return; }
  const client = await Promise.resolve().then(() => b.open({ mock: mockEnabled({ mock: host.claude.mock }) })).catch(() => null);
  await client?.remove(id).catch(() => {});
  if (host.pipeline?.id) await rm(host._execEnvScratchDir(), { recursive: true, force: true }).catch(() => {});
}

export async function parkExecEnv(host) {
  const ee = host.execEnv;
  if (!ee || ee.lost) { host._releaseExecEnvSlot(); return; }
  if (host._execEnvReleaseOnPark) {
    host._execEnvReleaseOnPark = false;
    try { await ee.syncBack(); }
    catch (err) { host._execLog('warn', `syncing the sandbox before releasing it failed: ${err?.message || err}`); }
    await ee.close('max wait reached').catch(() => {});
    if (host.state.resumePoint) host.state.resumePoint.execEnv = { kind: host.execEnvKind };
    host._releaseExecEnvSlot();
    return;
  }
  try { await ee.syncBack(); }
  catch (err) { host._execLog('error', `syncing the sandbox before the pause failed: ${err?.message || err}`); }
  try { await ee.park(host._execEnvMaxWaitMs()); }
  catch (err) { host._execLog('warn', `parking the sandbox failed: ${err?.message || err}`); }
  if (host.state.resumePoint) host.state.resumePoint.execEnv = ee.resumeRecord();
  host._releaseExecEnvSlot();
}

export async function resumeExecEnv(host) {
  const b = host._execBackend;
  if (!b) return;
  const record = host._savedExecEnv;
  if (!record?.sandboxId) { await host._startExecEnv(); return; }
  const client = await host._openExecClient();
  host._execEnvRelease = await acquireSandboxSlot({ pool: b.name, cap: host._execEnvLimit('maxConcurrent'), force: true });
  const { rebuild } = resolveRunEnvironment(b, host.members[0].projectKey);
  try { host.execEnv = await RemoteExecEnv.reconnect(record, host._execEnvOpts(client, { name: null, rebuild })); }
  catch (err) {
    host._releaseExecEnvSlot();
    if (err?.sandboxGone) {
      host._execLog('warn', `sandbox ${record.sandboxId} is gone (${firstLine(err.message)}); starting a fresh ${b.label} from the work so far`);
      await appendAudit(host.pipeline.dir, `Resume: the ${b.label} ${record.sandboxId} was gone; continued in a fresh one.`);
      await host._startExecEnv();
      return;
    }
    throw markTerminal(err instanceof ExecEnvLostError || err instanceof ExecEnvSyncError ? err
      : new ExecEnvLostError(`The run's ${b.label} could not be resumed (${err?.message || err}); it may have outlived the ${host._execEnvLimit('maxWaitMin')}-minute wait. ${LOST_HINT}`, { cause: err }));
  }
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

export function execEnvMaxWaitReached(host) {
  const ee = host.execEnv; const pq = host.pendingQuestion;
  const ms = host._execEnvMaxWaitMs();
  const label = host._execBackend.label;
  if (!pq) {
    if (ee && !ee.lost) ee.lost = new ExecEnvLostError(`No answer within ${Math.round(ms / 60_000)} min: the run's ${label} was released. ${LOST_HINT}`);
    ee?.close('max wait reached').catch(() => {});
    return;
  }
  const detail = `No answer within ${Math.round(ms / 60_000)} min: the run's ${label} was released to free its slot. Resume continues in a fresh ${label} from the work so far.`;
  host._execEnvReleaseOnPark = true;
  host._pauseFor(REASON.ERROR, new Error(detail), { detail });
  host.pause();
}
