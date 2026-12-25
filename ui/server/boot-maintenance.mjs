// ui/server/boot-maintenance.mjs — what the server cleans up and hands back once at start, after a stop, a crash or an update.
import path from 'node:path';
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
/**
 * Boot maintenance, in the PINNED order (§8.12):
 *   1. reconcileStaleRunning — stamps every stale `running` row -> `interrupted`,
 *   2. finishCutShortArchives, then sweepRunRoots — reclaims <worcaHome>/runs/* of finished/crashed runs,
 *   3. sweepLegacyWorktrees — over every REGISTERED project, prunes the
 *      <projectDir>/.worca-cc/worktrees/* the flip to detached run roots left behind.
 *
 * The order is load-bearing, not cosmetic: `interrupted` is a KEEP status for BOTH
 * sweeps, so reconciling first is what stops the very boot that made a crashed run
 * resumable from deleting the checkout it would resume. Reversed, a stale `running`
 * row is still `running` — also KEEP — and the sweeps are merely no-ops: safe but useless.
 *
 * Both sweeps' DB lookups (`runRootSweepLookups` / `legacySweepLookups`, runs/run-lookup.mjs)
 * THROW on a DB failure rather than reporting "no row", and each sweep turns that into
 * a SKIPPED candidate in `failed`. An unopenable sqlite file can therefore never be
 * read as "every run was deleted, reclaim them all".
 *
 * Returns its dispositions, so the order and the legacy sweep's registry fan-out are
 * testable without spawning a server. Fire-and-forget at boot:
 * everything up to the first `await` — including the reconcile — runs before
 * `server.listen`.
 *
 * @param {{log?: (scope:'run-root'|'workflow-tests'|'legacy'|'ask-worktrees'|'repo-look', level:string, msg:string) => void}} [args]
 *        optional sink for the per-candidate lines both sweeps emit; omitted, each
 *        sweep keeps its own console default.
 */
async function bootMaintenance({ log, onReconciled } = {}) {
  const summary = { reconciled: 0, sweptV1: 0, recoveredBriefs: 0, recoveredAttachmentReads: 0, attachmentReadFolders: null, attachmentTempBodies: null, runRoots: null, testCopies: null, legacy: null, ask: null, askWorktrees: null, repoLooks: null, requirementsRepoLooks: null, bench: null, e2b: null };
  const sink = (scope) => (typeof log === 'function' ? (level, msg) => log(scope, level, msg) : undefined);

  // Runs left 'running' by a previous process that died before writing a terminal
  // status (crash/kill/restart). At boot this process owns no live runs.
  try {
    const { reconciled, ids } = reconcileStaleRunning({ liveIds: [] });
    summary.reconciled = reconciled;
    summary.reconciledIds = ids || [];
    if (reconciled) console.log(`[worca-ui] reconciled ${reconciled} stale running record(s) -> interrupted`);
  } catch (err) {
    console.error(`[worca-ui] stale-run reconcile failed: ${err && err.message ? err.message : err}`);
  }
  if (typeof onReconciled === 'function') try { onReconciled(summary.reconciledIds || []); } catch (err) { console.error(`[worca-ui] boot resume marks failed: ${err?.message || err}`); }   // slice 5 (D6): before the first await
  // Ask (§6.2), before the first await: no turn, clone or run question of this process is open yet, so the old ones are
  // orphans. A turn, a clone or a run started meanwhile (a person, the scheduler's first tick) keeps its row and cards.
  let askEarly = null;
  try { askEarly = { interrupted: sweepStreamingMessages(), clones: sweepCloningCards() }; sweepRunQuestionCards(); const starting = [];
    sweepStartingCards({ swept: starting });   // chat flow C4: a widget button held for a swept card waits with it
    for (const { threadId, block } of starting) if (block.from) { const w = widgetCardFlipped(threadId, block); if (w.changed) ctx.broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); } }
  catch (err) { console.error(`[worca-ui] ask sweep failed: ${err?.message || err}`); }

  // A DB stamped past 24 by a divergent ladder can still hold v1 resume points
  // (crash-reconciled runs keep theirs). One idempotent sweep per boot.
  // The steps up to the run-root sweep answer synchronously, so they run before the first await: never await them.
  runBootStep(summary, { key: 'sweptV1', label: 'v1-run sweep', run: () => sweepV1Runs(), report: (swept) => {
    if (swept.length) console.log(`[worca-ui] retired ${swept.length} run(s) paused on the v1 engine`);
    return swept.length;
  } });
  // Requirements: a round cut short by this restart goes back to the product owner (design §4).
  runBootStep(summary, { label: 'requirements sweep', run: () => recoverRequirements(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted round(s) handed back`);
  } });
  recoverTestsAtBoot(); ctx.runEvents.startRunEventListeners();   // workflow tests (D27, 3b M2): interrupted tests and stale Claude staging folders; a sequence's stop and end wake its chat (06-4, once per process); synchronous, never throw
  // Requirements A7 (D15): a product brief left `making` by this restart gets INTERRUPTED. This runs before the
  // first await, but boot maintenance is not awaited before listen, so recoverBriefs skips a brief whose job runs.
  runBootStep(summary, { key: 'recoveredBriefs', label: 'product brief sweep', run: () => recoverBriefs(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted product brief(s) marked`);
  } });
  runBootStep(summary, { key: 'recoveredDesignBuilds', label: 'design sweep', run: () => recoverDesignBuilds({ isLive: (id) => !!ctx.designBuilds.get(id) }) });
  // Requirements A8 (D5): a file left `reading` by this restart fails with INTERRUPTED; Try again reads it again.
  runBootStep(summary, { key: 'recoveredAttachmentReads', label: 'requirements file-read sweep', run: () => recoverAttachmentReads(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted file read(s) marked`);
  } });

  await runBootStep(summary, { key: 'runRoots', label: 'run-root sweep', run: () => finishCutShortArchives({ log: sink('run-root') }).then(() => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), lock: withRunLock, log: sink('run-root') })), report: (r) => {
    if (r.removed.length || r.quarantined.length) {
      console.log(`[worca-ui] run-root sweep: kept ${r.keep.length}, removed ${r.removed.length}, quarantined ${r.quarantined.length}`);
    }
    if (r.failed.length) {
      console.error(`[worca-ui] run-root sweep: ${r.failed.length} run root(s) SKIPPED; run-root lookup failed; nothing was removed`);
      for (const w of r.warnings) console.error(`[worca-ui]   ${w}`);
    }
  } });
  summary.testCopies = await sweepTestCopiesAtBoot(sink('workflow-tests'));   // workflow tests (D61): after the run-root sweep; never rejects

  // Orphan sandboxes of this instance, per backend (docs/e2b.md, sweep.mjs sweepAllBackends): before autoResumeOnBoot.
  summary.execEnvs = await sweepAllBackends();
  summary.e2b = summary.execEnvs.e2b ?? null;

  // The one-time legacy sweep (§6 Phase 7). A TOTAL no-op while the effective mode is
  // `legacy` — under legacy those paths hold every live and every paused run, so
  // sweeping them would make the documented §10 rollback self-destroying. The mode is
  // read ONCE, here, so the legacy default costs not even a DB read.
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

  // Terminal (#573): kill shells a crashed server left (and the jobs under them), mark their rows
  // interrupted, and sweep the branch worktrees under the keep policy and cap. Before Actions: its keep
  // policy and checkout cap read the terminal pid file, which must not still hold the last server's rows.
  await runBootStep(summary, { key: 'terminal', label: 'terminal boot maintenance', fallback: { orphans: 0, interrupted: 0, removed: 0, evicted: 0 }, run: async () => {
    const termPidFile = ctx.terminalPidFileNow();
    // Windows checks each pid is still its recorded shell; the rows are read before reapOrphans rewrites the file.
    const orphans = await reapOrphans({ pidFile: termPidFile, ...terminalReapOptions(termPidFile) });
    // reapOrphans keeps rows stamped with this pid; a restarted container reuses the old server's pid, so
    // such rows would keep their runs "busy" for ever. Nothing is live here yet: rewrite the file.
    ctx.terminals.writePidFile();
    const interrupted = markInterruptedSessions({ isAlive: pidAlive, liveIds: new Set(ctx.terminals.live().map((t) => t.snap.id)) });
    const { keep, maxCheckouts } = actionsSettings();
    const swept = await sweepBranchWorktrees({ keep, maxCheckouts, busyDirs: () => ctx.terminals.busyDirs(), projectDirOf: projectDirForKey });
    return { orphans, interrupted, ...swept };
  }, report: (t) => { if (t.orphans) console.log(`[worca-ui] terminal: stopped ${t.orphans} orphaned shell(s) from a previous server`); } });
  summary.agentGroups = await reapAgentGroupsAtBoot({ home: worcaHome });   // #1144: agents a SIGKILLed server/CLI left running

  // Actions (issue #529): reap orphaned action processes, mark interrupted setups, release
  // until-pr checkouts whose PR closed (D11) and apply the checkout cap (D12).
  await runBootStep(summary, { key: 'actions', label: 'actions boot maintenance', fallback: { orphans: 0, interrupted: 0, released: 0, evicted: 0 }, run: async () => {
    const orphans = await reapOrphans({ pidFile: ctx.actionsPidFileNow() });
    if (orphans) console.log(`[worca-ui] actions: stopped ${orphans} orphaned process(es) from a previous server`);
    const interrupted = markInterruptedSetups();
    const { released } = await releaseKeptCheckouts({ busy: ctx.busyActionRunIds(), stopServices: ctx.stopCheckoutServices });
    void ctx.releasesPass();     // Shaper s4: a ship PR that merged while the server was down gets its draft release
    const { maxCheckouts } = actionsSettings();
    const { evicted } = maxCheckouts
      ? await enforceCheckoutCap({ max: maxCheckouts, busy: ctx.busyActionRunIds(), stopServices: ctx.stopCheckoutServices })
      : { evicted: [] };
    return { orphans, interrupted, released: released.length, evicted: evicted.length };
  } });

  // Ask Worca (§6.2): mark turns orphaned by a restart, sweep stale empty threads.
  await runBootStep(summary, { key: 'ask', label: 'ask sweep', fallback: { interrupted: 0, emptyThreads: 0 }, run: () => {
    const interrupted = askEarly ? askEarly.interrupted : 0;   // swept in the head (above)
    const emptyThreads = sweepEmptyThreads();
    // A clone job lives in this process: a clone card still `cloning` from the last one can never finish.
    const clones = askEarly ? askEarly.clones : 0;
    if (clones) console.log(`[worca-ui] ask sweep: ${clones} clone card(s) interrupted by the restart`);
    // After recoverDesignBuilds: each open receipt takes its build row's state (a build started meanwhile maps to running).
    sweepDesignRoundCards((bid) => { const row = getBuild(bid); return row ? ROUND_STATE_OF[row.status] ?? 'interrupted' : 'interrupted'; });
    return { interrupted, emptyThreads };
  }, report: ({ interrupted, emptyThreads }) => {
    if (interrupted || emptyThreads) console.log(`[worca-ui] ask sweep: ${interrupted} interrupted turn(s), ${emptyThreads} empty thread(s)`);
  } });

  // Ask worktrees (P4 §5): reconcile ask_worktrees rows vs on-disk checkouts
  // both ways. Three-state inside the sweep: a DB failure aborts with nothing
  // removed. `sink('ask-worktrees')` is undefined on a log-less boot, which is
  // exactly the sweep's own default — never call sink(...) directly.
  await runBootStep(summary, { key: 'askWorktrees', label: 'ask-worktree sweep', run: () => sweepAskWorktrees({ log: sink('ask-worktrees') }), report: (r) => {
    if (r.removedDirs || r.prunedRows) console.log(`[worca-ui] ask-worktree sweep: removed ${r.removedDirs} orphan dir(s), dropped ${r.prunedRows} stale row(s)`);
    if (r.failed) console.error(`[worca-ui] ask-worktree sweep: ${r.failed} candidate(s) skipped`);
  } });

  // Removed and failed lines of the folder sweeps below, which all answer { removed: [], failed: [] }.
  const tally = (what, removedNoun, failedNoun = removedNoun) => (r) => {
    if (r.removed.length) console.log(`[worca-ui] ${what}: removed ${r.removed.length} ${removedNoun}`);
    if (r.failed.length) console.error(`[worca-ui] ${what}: ${r.failed.length} ${failedNoun} could not be removed`);
  };
  // Chat repo looks (auto-look-*) a crashed MCP child left under <worcaHome>/tmp/ask.
  await runBootStep(summary, { key: 'repoLooks', label: 'repo-look sweep', run: () => sweepRepoLooks(path.join(worcaHome(), 'tmp', 'ask'), { log: sink('repo-look') }), report: tally('repo-look sweep', 'stale look dir(s)', 'dir(s)') });
  // Requirements code looks (plans/requirements-design.md D7) a restart cut short, under <worcaHome>/tmp/requirements.
  await runBootStep(summary, { key: 'requirementsRepoLooks', label: 'requirements repo-look sweep', run: () => sweepRepoLooks(path.join(worcaHome(), 'tmp', 'requirements'), { log: sink('repo-look') }), report: tally('requirements repo-look sweep', 'stale look dir(s)', 'dir(s)') });
  // Requirements A8 (D5, D9): read folders (att-read-*) a restart left under <worcaHome>/tmp/requirements, and temp bodies
  // a crash left between a replace's write and its rename, each older than an hour.
  await runBootStep(summary, { key: 'attachmentReadFolders', label: 'requirements read-folder sweep', run: () => sweepReadFolders(path.join(worcaHome(), 'tmp', 'requirements')), report: tally('requirements read-folder sweep', 'folder(s)') });
  await runBootStep(summary, { key: 'attachmentTempBodies', label: 'requirements temp-body sweep', run: () => sweepTempBodies(), report: tally('requirements temp-body sweep', 'file(s)') });

  // Script bench folders (workbench W11): the newest folder per script key
  // outlives its run so the output tabs can still read it; 24 h later it is
  // junk. os.tmpdir() would have been cleaned under us on macOS, hence
  // <worcaHome>/bench and this sweep.
  await runBootStep(summary, { key: 'bench', label: 'bench sweep', fallback: { removed: 0 }, run: () => sweepBenchDirs(benchRoot()), report: (removed) => {
    if (removed.length) console.log(`[worca-ui] bench sweep: removed ${removed.length} folder(s)`);
    return { removed: removed.length };
  } });

  // MCP registry (§4.4): a plugin can become honoured with no install event (a
  // host API bump, a linked plugin's edit), so persist the bases it still lacks.
  await runBootStep(summary, { label: 'MCP registry reconcile', run: () => reconcileMcpStore() });
  return summary;
}

return { bootMaintenance };
}
