import path from 'node:path';
import { collectFixes, fixersAmong, notFixedText } from '../../src/core/memory/fixes.mjs';
import { parseJsonOr } from '../../src/core/json-file.mjs';
import { appendRunLog } from '../../src/core/run-log.mjs';
import { addFixedLines, listInterruptedRuns, pipelineRowStamp } from '../../src/core/runs/run-record.mjs';
import { runDirForRow } from '../../src/core/runs/run-rows.mjs';
import { listRunSteps } from '../../src/core/runs/run-state.mjs';
import { reapAgentGroupsAtBoot } from '../../src/core/engines/index.mjs';
import { reconcileStaleRunning } from '../../src/core/runs/run-ownership.mjs';
import { runRootSweepLookups, legacySweepLookups } from '../../src/core/runs/run-lookup.mjs';
import { listProjects, worcaHome } from '../../src/core/projects.mjs';
import { projectDirForKey } from '../../src/core/run-resume.mjs';
import { runRootMode, actionsSettings } from '../../src/core/settings.mjs';
import { sweepAllBackends } from '../../src/core/exec-env/sweep.mjs';
import {
  sweepEmptyThreads, sweepStreamingMessages, sweepCloningCards, sweepDesignRoundCards, sweepRunQuestionCards, sweepStartingCards,
} from '../../src/core/ask/store.mjs';
import { sweepAskWorktrees } from '../../src/core/ask/worktrees.mjs';
import { reconcileMcpStore } from '../../src/core/mcp/catalog.mjs';
import { reapOrphans } from '../../src/core/actions/registry.mjs';
import { markInterruptedSessions } from '../../src/core/terminal/store.mjs';
import { sweepBranchWorktrees } from '../../src/core/terminal/worktrees.mjs';
import { pidAlive, terminalReapOptions } from '../../src/core/terminal/pty.mjs';
import { markInterruptedSetups, enforceCheckoutCap, releaseKeptCheckouts, withRunLock } from '../../src/core/checkout.mjs';
import { finishCutShortArchives } from '../../src/core/run-retention.mjs';
import { widgetCardFlipped } from '../../src/core/chat-widgets/holds.mjs';
import { sweepV1Runs } from '../../src/core/db.mjs';
import { recoverTestsAtBoot, sweepTestCopiesAtBoot } from '../../src/core/workflow-tests/start.mjs';
import { recoverInterrupted as recoverRequirements } from '../../src/core/requirements/interview.mjs';
import { recoverBriefs } from '../../src/core/requirements/brief-job.mjs';
import { recoverAttachmentReads, sweepReadFolders, sweepTempBodies } from '../../src/core/requirements/attachment-job.mjs';
import { recoverDesignBuilds } from '../../src/core/design/recover.mjs';
import { getBuild } from '../../src/core/design/store.mjs';
import { ROUND_STATE_OF } from '../../src/core/design/round-receipts.mjs';
import { sweepRunRoots, sweepLegacyWorktreesAll } from '../../src/core/worktree.mjs';
import { sweepBenchDirs, benchRoot } from '../../src/core/script-bench.mjs';
import { sweepRepoLooks } from '../../src/core/auto/repo-look.mjs';
import { runBootStep } from '../../src/core/boot-steps.mjs';

export function createBootMaintenance(ctx) {
function settleBeforeListen(summary, onReconciled) {
  try {
    const { reconciled, ids } = reconcileStaleRunning({ liveIds: [] });
    summary.reconciled = reconciled;
    summary.reconciledIds = ids || [];
    if (reconciled) console.log(`[worca-ui] reconciled ${reconciled} stale running record(s) -> interrupted`);
  } catch (err) {
    console.error(`[worca-ui] stale-run reconcile failed: ${err && err.message ? err.message : err}`);
  }
  if (typeof onReconciled === 'function') try { onReconciled(summary.reconciledIds || []); } catch (err) { console.error(`[worca-ui] boot resume marks failed: ${err?.message || err}`); }
  let askEarly = null;
  try { askEarly = { interrupted: sweepStreamingMessages(), clones: sweepCloningCards() }; sweepRunQuestionCards(); const starting = [];
    sweepStartingCards({ swept: starting });
    for (const { threadId, block } of starting) if (block.from) { const w = widgetCardFlipped(threadId, block); if (w.changed) ctx.broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); } }
  catch (err) { console.error(`[worca-ui] ask sweep failed: ${err?.message || err}`); }

  runBootStep(summary, { key: 'sweptV1', label: 'v1-run sweep', run: () => sweepV1Runs(), report: (swept) => {
    if (swept.length) console.log(`[worca-ui] retired ${swept.length} run(s) paused on the v1 engine`);
    return swept.length;
  } });
  runBootStep(summary, { label: 'requirements sweep', run: () => recoverRequirements(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted round(s) handed back`);
  } });
  recoverTestsAtBoot(); ctx.runEvents.startRunEventListeners();
  runBootStep(summary, { key: 'recoveredBriefs', label: 'product brief sweep', run: () => recoverBriefs(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted product brief(s) marked`);
  } });
  runBootStep(summary, { key: 'recoveredDesignBuilds', label: 'design sweep', run: () => recoverDesignBuilds({ isLive: (id) => !!ctx.designBuilds.get(id) }) });
  runBootStep(summary, { key: 'recoveredAttachmentReads', label: 'requirements file-read sweep', run: () => recoverAttachmentReads(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted file read(s) marked`);
  } });
  return askEarly;
}

async function collectFixesOf(row) {
  const point = parseJsonOr(row.resume_point, null, { accept: 'record' });
  if (!point || (point.execEnv?.kind ?? 'local') !== 'local' || point.noMemory) return 0;
  const steps = fixersAmong(listRunSteps(row.id), parseJsonOr(row.stepper, null));
  const pipelineDir = await runDirForRow(row);
  const projectKeys = parseJsonOr(row.workspace_meta, null)?.projectKeys ?? [row.project_key];
  const { fixed, refused } = await collectFixes({ pipelineDir, projectKeys, steps, leftOver: true });
  for (const { executionId } of fixed) addFixedLines(row.id, executionId, 1);
  for (const scope of new Set(fixed.map((one) => one.scope))) ctx.emitMemoryChanged(scope);
  for (const one of refused) await appendRunLog(pipelineDir, { source: 'memory', level: 'warn', text: notFixedText(one), ts: new Date().toISOString(), executionId: one.executionId });
  return fixed.length;
}

async function collectFixesOfInterruptedRuns() {
  let fixed = 0;
  for (const row of listInterruptedRuns()) {
    if (pipelineRowStamp(row.id)?.status !== 'interrupted') continue;
    try { fixed += await collectFixesOf(row); } catch (err) { console.error(`[worca-ui] memory: the fixes of run ${row.id} could not be collected: ${err?.message || err}`); }
  }
  return fixed;
}

async function bootMaintenance({ log, onReconciled } = {}) {
  const summary = { reconciled: 0, sweptV1: 0, recoveredBriefs: 0, recoveredAttachmentReads: 0, attachmentReadFolders: null, attachmentTempBodies: null, runRoots: null, testCopies: null, legacy: null, ask: null, askWorktrees: null, repoLooks: null, requirementsRepoLooks: null, bench: null, e2b: null, memoryFixes: null };
  const sink = (scope) => (typeof log === 'function' ? (level, msg) => log(scope, level, msg) : undefined);

  const askEarly = settleBeforeListen(summary, onReconciled);

  await runBootStep(summary, { key: 'runRoots', label: 'run-root sweep', run: () => finishCutShortArchives({ log: sink('run-root') }).then(() => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), lock: withRunLock, log: sink('run-root') })), report: (r) => {
    if (r.removed.length || r.quarantined.length) {
      console.log(`[worca-ui] run-root sweep: kept ${r.keep.length}, removed ${r.removed.length}, quarantined ${r.quarantined.length}`);
    }
    if (r.failed.length) {
      console.error(`[worca-ui] run-root sweep: ${r.failed.length} run root(s) SKIPPED; run-root lookup failed; nothing was removed`);
      for (const w of r.warnings) console.error(`[worca-ui]   ${w}`);
    }
  } });
  summary.testCopies = await sweepTestCopiesAtBoot(sink('workflow-tests'));

  summary.execEnvs = await sweepAllBackends();
  summary.e2b = summary.execEnvs.e2b ?? null;

  try {
    const mode = runRootMode();
    if (mode !== 'detached') {
      summary.legacy = { skipped: true, projects: 0, keep: [], removed: [], quarantined: [], failed: [], warnings: [] };
    } else {
      const projects = await listProjects();
      const r = await sweepLegacyWorktreesAll(projects.map((p) => p.path), {
        mode, ...legacySweepLookups(), log: sink('legacy'),
      });
      summary.legacy = r;
      if (r.removed.length || r.quarantined.length) {
        console.log(`[worca-ui] legacy worktree sweep: kept ${r.keep.length}, removed ${r.removed.length}, quarantined ${r.quarantined.length} across ${r.projects} project(s)`);
      }
      if (r.failed.length) {
        console.error(`[worca-ui] legacy worktree sweep: ${r.failed.length} worktree(s) SKIPPED; pipelines-row lookup failed; nothing was removed`);
      }
      for (const w of r.warnings) console.warn(`[worca-ui]   ${w}`);
    }
  } catch (err) {
    console.error(`[worca-ui] legacy worktree sweep failed: ${err && err.message ? err.message : err}; nothing was removed`);
  }

  await runBootStep(summary, { key: 'terminal', label: 'terminal boot maintenance', fallback: { orphans: 0, interrupted: 0, removed: 0, evicted: 0 }, run: async () => {
    const termPidFile = ctx.terminalPidFileNow();
    const orphans = await reapOrphans({ pidFile: termPidFile, ...terminalReapOptions(termPidFile) });
    ctx.terminals.writePidFile();
    const interrupted = markInterruptedSessions({ isAlive: pidAlive, liveIds: new Set(ctx.terminals.live().map((t) => t.snap.id)) });
    const { keep, maxCheckouts } = actionsSettings();
    const swept = await sweepBranchWorktrees({ keep, maxCheckouts, busyDirs: () => ctx.terminals.busyDirs(), projectDirOf: projectDirForKey });
    return { orphans, interrupted, ...swept };
  }, report: (t) => { if (t.orphans) console.log(`[worca-ui] terminal: stopped ${t.orphans} orphaned shell(s) from a previous server`); } });
  summary.agentGroups = await reapAgentGroupsAtBoot({ home: worcaHome });

  await runBootStep(summary, { key: 'memoryFixes', label: 'memory fixes', fallback: 0, run: collectFixesOfInterruptedRuns, report: (n) => {
    if (n) console.log(`[worca-ui] memory: made ${n} fix(es) that interrupted runs had left`);
  } });

  await runBootStep(summary, { key: 'actions', label: 'actions boot maintenance', fallback: { orphans: 0, interrupted: 0, released: 0, evicted: 0 }, run: async () => {
    const orphans = await reapOrphans({ pidFile: ctx.actionsPidFileNow() });
    if (orphans) console.log(`[worca-ui] actions: stopped ${orphans} orphaned process(es) from a previous server`);
    const interrupted = markInterruptedSetups();
    const { released } = await releaseKeptCheckouts({ busy: ctx.busyActionRunIds(), stopServices: ctx.stopCheckoutServices });
    void ctx.releasesPass();
    const { maxCheckouts } = actionsSettings();
    const { evicted } = maxCheckouts
      ? await enforceCheckoutCap({ max: maxCheckouts, busy: ctx.busyActionRunIds(), stopServices: ctx.stopCheckoutServices })
      : { evicted: [] };
    return { orphans, interrupted, released: released.length, evicted: evicted.length };
  } });

  await runBootStep(summary, { key: 'ask', label: 'ask sweep', fallback: { interrupted: 0, emptyThreads: 0 }, run: () => {
    const interrupted = askEarly ? askEarly.interrupted : 0;
    const emptyThreads = sweepEmptyThreads();
    const clones = askEarly ? askEarly.clones : 0;
    if (clones) console.log(`[worca-ui] ask sweep: ${clones} clone card(s) interrupted by the restart`);
    sweepDesignRoundCards((bid) => { const row = getBuild(bid); return row ? ROUND_STATE_OF[row.status] ?? 'interrupted' : 'interrupted'; });
    return { interrupted, emptyThreads };
  }, report: ({ interrupted, emptyThreads }) => {
    if (interrupted || emptyThreads) console.log(`[worca-ui] ask sweep: ${interrupted} interrupted turn(s), ${emptyThreads} empty thread(s)`);
  } });

  await runBootStep(summary, { key: 'askWorktrees', label: 'ask-worktree sweep', run: () => sweepAskWorktrees({ log: sink('ask-worktrees') }), report: (r) => {
    if (r.removedDirs || r.prunedRows) console.log(`[worca-ui] ask-worktree sweep: removed ${r.removedDirs} orphan dir(s), dropped ${r.prunedRows} stale row(s)`);
    if (r.failed) console.error(`[worca-ui] ask-worktree sweep: ${r.failed} candidate(s) skipped`);
  } });

  const tally = (what, removedNoun, failedNoun = removedNoun) => (r) => {
    if (r.removed.length) console.log(`[worca-ui] ${what}: removed ${r.removed.length} ${removedNoun}`);
    if (r.failed.length) console.error(`[worca-ui] ${what}: ${r.failed.length} ${failedNoun} could not be removed`);
  };
  await runBootStep(summary, { key: 'repoLooks', label: 'repo-look sweep', run: () => sweepRepoLooks(path.join(worcaHome(), 'tmp', 'ask'), { log: sink('repo-look') }), report: tally('repo-look sweep', 'stale look dir(s)', 'dir(s)') });
  await runBootStep(summary, { key: 'requirementsRepoLooks', label: 'requirements repo-look sweep', run: () => sweepRepoLooks(path.join(worcaHome(), 'tmp', 'requirements'), { log: sink('repo-look') }), report: tally('requirements repo-look sweep', 'stale look dir(s)', 'dir(s)') });
  await runBootStep(summary, { key: 'attachmentReadFolders', label: 'requirements read-folder sweep', run: () => sweepReadFolders(path.join(worcaHome(), 'tmp', 'requirements')), report: tally('requirements read-folder sweep', 'folder(s)') });
  await runBootStep(summary, { key: 'attachmentTempBodies', label: 'requirements temp-body sweep', run: () => sweepTempBodies(), report: tally('requirements temp-body sweep', 'file(s)') });

  await runBootStep(summary, { key: 'bench', label: 'bench sweep', fallback: { removed: 0 }, run: () => sweepBenchDirs(benchRoot()), report: (removed) => {
    if (removed.length) console.log(`[worca-ui] bench sweep: removed ${removed.length} folder(s)`);
    return { removed: removed.length };
  } });

  await runBootStep(summary, { label: 'MCP registry reconcile', run: () => reconcileMcpStore() });
  return summary;
}

return { bootMaintenance };
}
