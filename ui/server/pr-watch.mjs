// ui/server/pr-watch.mjs — Watch PR: the watcher's own reads and starts (src/core/pr-watch.mjs owns the decisions).
import { persistPrState, readPrState, onPrRecorded, appendAuditById } from '../../src/core/runs/run-record.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { runEngineOfRow } from '../../src/core/runs/run-state.mjs';
import { resolveSetting } from '../../src/core/settings-cascade.mjs';
import { membersOfRow, freeBranchCheckout } from '../../src/core/checkout.mjs';
import { getDb } from '../../src/core/db.mjs';
import { realOnDisk } from '../../src/core/fs-scope.mjs';
import { fetchRemote, syncStatus, fastForward, INTERACTIVE_TTL_MS, checkBaseMerge, mergeBaseInto, prBaseRemote } from '../../src/core/git-sync.mjs';
import { effectiveSyncSettings } from '../../src/core/project-sync.mjs';
import {
  pushBranch, prWatchSnapshot, prWatchJobLog, prWatchReply, prWatchComment, commitSubjects, checkConflictMerge, refHoldsCommit,
} from '../../src/core/git-info.mjs';
import { getWatch, createPrWatcher, watchActive } from '../../src/core/pr-watch.mjs';
import { readRunTags } from '../../src/core/run-tags-store.mjs';
import { readRunLabels } from '../../src/core/run-labels-store.mjs';
import { triagePrComment } from '../../src/core/pr-comment-triage.mjs';
import { LIVE } from '../../src/shared/run-status.mjs';

export function createPrWatch(ctx) {
// ---------------------------------------------------------------------------
// Watch PR (#619): one background loop batches newly failed checks and trusted review feedback on a
// watched github.com PR into a bounded fix run on that PR's own branch (src/core/pr-watch.mjs owns the
// state machine; this block supplies its IO). Home/config stay lazy: nothing here runs at import.
// ---------------------------------------------------------------------------
const PR_WATCH_BUSY = new Set([...LIVE, 'paused']);
/** A live, paused or finishing run on exactly this canonical project + branch (the matching member only). */
function liveRunOnBranch({ projectDir, branch }) {
  const dir = realOnDisk(projectDir);
  // The branch first: the folder of another project's run can be on a disk that does not answer.
  const holds = (row) => !!row && membersOfRow(row).some((m) => m.br?.feature === branch && m.projectDir && realOnDisk(m.projectDir) === dir);
  for (const r of ctx.runs.values()) {
    if (r.kind === 'action' || r.kind === 'scriptbench' || !r.orch) continue;
    if (!PR_WATCH_BUSY.has(String(r.status || '')) && !(r.pipelineId && ctx.isFinishingRun(r.pipelineId))) continue;
    // Not created yet: its branch is unknown, so any run starting in this project (or a workspace) defers.
    if (!r.pipelineId) { if (r.workspaceId || (r.projectDir && realOnDisk(r.projectDir) === dir)) return true; continue; }
    if (holds(findPipelineRowById(r.pipelineId))) return true;
  }
  // Only what membersOfRow reads: this runs on every watcher tick.
  return getDb().prepare("SELECT target, project_key, branch, workspace_meta FROM pipelines WHERE status = 'paused' AND archived_at IS NULL")
    .all().some(holds);
}
/** A Resolve in a terminal (#620) still open on exactly this project + branch: the run member is marked
 *  (br.baseResolve via terminal) and the shell it opened is running. A closed terminal no longer holds the
 *  branch, so a mark left behind never blocks the watcher for good. */
function terminalResolveOnBranch({ projectDir, branch }) {
  const dir = realOnDisk(projectDir);
  return ctx.terminals.live().some(({ snap }) => {
    if (!snap.runId || snap.branch !== branch) return false;
    const row = findPipelineRowById(snap.runId);
    return !!row && membersOfRow(row).some((m) => m.projectKey === snap.member && m.projectDir && realOnDisk(m.projectDir) === dir
      && m.br?.feature === branch && m.br?.baseResolve?.via === 'terminal');
  });
}
/** Merge-first with no agent (#620's Update branch merge): only a clean merge onto the exact preflight head. */
async function prWatchMergeBase({ projectDir, branch, base, remote, headSha }) {
  const c = await checkBaseMerge(projectDir, { base, feature: branch, remote, maxAgeMs: INTERACTIVE_TTL_MS });
  // checkBaseMerge falls back to the LOCAL base when <remote>/<base> is gone: never merged for a PR.
  if (c.status !== 'clean' || c.headSha !== headSha || c.remote !== remote) return { ok: true, merged: false, status: c.status };
  const r = await mergeBaseInto(projectDir, { feature: branch, baseSha: c.baseSha, headSha, baseRef: c.baseRef, tree: c.tree, remote: c.remote });
  return r.ok ? { ok: true, merged: true, to: r.to, baseSha: c.baseSha } : { ok: false, kind: r.kind, error: r.error };
}
/** The watched PR's origin run: its member project and branch, plus what its fix runs keep (guardrails, the
 *  engine it ran on, a mock run's flag, which only its resume point persists), or null when gone. `baseRemote` is the
 *  project's sync remote, used when no git remote matches the PR's repository. */
function prWatchOrigin(w) {
  const row = findPipelineRowById(w.pipelineId);
  if (!row || row.archived_at) return null;
  const m = ctx.memberFor(row, w.memberKey || null);
  if (!m?.projectDir || !m.br?.feature) return null;
  let rp = null; try { rp = JSON.parse(row.resume_point || 'null'); } catch { /* unreadable point: not mock */ }
  return { pipelineId: row.id, projectKey: m.projectKey, projectDir: m.projectDir, branch: m.br.feature,
    sourceBranch: m.br.source || null, baseRemote: effectiveSyncSettings(m.projectKey).remote || null,
    guardrailsId: row.guardrails_id || null, engine: runEngineOfRow(row),
    mock: rp?.mock === true, tags: readRunTags(row.id), labels: readRunLabels(row.id) };
}
/** The pr-watch-changed frame: the run's STORE key (a workspace run's is `workspaces/<wk>`, the key its
 *  History detail carries), its id and the member, so only the matching open detail / member row refreshes. */
function prWatchFrame(pipelineId, memberKey) {
  const row = findPipelineRowById(pipelineId);
  const projectKey = !row ? null : (row.target === 'workspace' || row.workspace_key) ? `workspaces/${row.workspace_key}` : row.project_key;
  const prUrl = row ? readPrState(row.id)?.url : null;
  // `fixing` (D31) only when true, so test/pr-watch-api.test.mjs's deepEquals (no live fix run) hold unchanged.
  return { type: 'pr-watch-changed', projectKey, pipelineId: row?.id || pipelineId, memberKey: memberKey || null,
    ...(prUrl && !memberKey && watchActive(getWatch(prUrl)) ? { fixing: true } : {}) };
}
const prWatcherDeps = {
  originOf: prWatchOrigin,
  // Watch.trustedReviewers: extra reviewer logins (usually review bots) whose feedback on a watched PR may
  // start a fix run, as if they were collaborators. Read here, once per tick, from the origin project's settings.
  trustedLogins: (origin) => {
    try { const v = resolveSetting('watch.trustedReviewers', { projectKey: origin?.projectKey }).value; return Array.isArray(v) ? v : []; }
    catch { return []; }
  },
  // Before a listed reviewer's PR-level comment starts a fix run, a short helper-model call asks whether it wants
  // code changes (bots also post notices and placeholders). A mock run never calls a model: every comment counts.
  triageComment: ({ origin, comment }) => origin?.mock ? true : triagePrComment({ body: comment.body, author: comment.author?.login || null,
    projectKey: origin.projectKey, engine: origin.engine, pipelineId: origin.pipelineId }),
  host: { snapshot: prWatchSnapshot, jobLog: prWatchJobLog, reply: prWatchReply, comment: prWatchComment },
  git: {
    fetch: ({ projectDir, remote }) => fetchRemote(projectDir, { remote, maxAgeMs: 0 }),
    status: ({ projectDir, branch, remote }) => syncStatus(projectDir, { base: branch, remote }),
    fastForward: ({ projectDir, branch, remote }) => fastForward(projectDir, { base: branch, remote }),
    push: ({ projectDir, branch, remote }) => pushBranch(projectDir, branch, remote),
    subjects: ({ projectDir, from, to }) => commitSubjects(projectDir, from, to),
    checkMerge: ({ projectDir, ...range }) => checkConflictMerge(projectDir, range),
    mergeBase: prWatchMergeBase,
    baseRemote: ({ projectDir, prUrl, prefer }) => prBaseRemote(projectDir, prUrl, { prefer }),
    baseContains: ({ projectDir, remote, base, sha }) => refHoldsCommit(projectDir, { ref: `refs/remotes/${remote}/${base}`, sha }),
  },
  // A person resolving in a terminal holds the branch like a live run: the watcher waits for them.
  liveOnBranch: (where) => liveRunOnBranch(where) || terminalResolveOnBranch(where),
  freeCheckout: ({ projectDir, branch }) => freeBranchCheckout({ projectDir, branch, stopServices: ctx.stopCheckoutServices, by: 'pr-watch',
    busy: ctx.busyActionRunIds([...ctx.liveRunIds(), ...[...ctx.runs.values()].map((r) => r.pipelineId).filter((id) => id && ctx.isFinishingRun(id))]) }),
  startRun: (body, { roundOf = null, ...opts } = {}) => ctx.invokeStartRun(body, null, { ...opts, roundOf: ctx.prFixRoundOf(roundOf) }),
  // By pipeline once one exists: every resume (manual, after a drain or restart, after a cost pause) runs
  // under a fresh run id, so the start-time id only finds the run until its pipeline row exists.
  liveRun: ({ runId, pipelineId }) => {
    if (pipelineId) {
      const e = ctx.liveRunEntry(pipelineId); const finishing = ctx.isFinishingRun(pipelineId);
      return e || finishing ? { status: String(e?.status || ''), finishing } : null;
    }
    const e = ctx.runs.get(runId);
    return e ? { status: String(e.status || ''), finishing: e.pipelineId ? ctx.isFinishingRun(e.pipelineId) : !e.settled } : null;
  },
  pipelineStatus: (id) => findPipelineRowById(id)?.status || null,
  // A merged or closed PR's fix run: its live entry (stopRun settles a paused one from its row), else its paused row (throws when not paused).
  stopFix: async ({ pipelineId: p, runId }) => { const e = ctx.liveRunEntry(p || runId), k = e && [...ctx.runs.keys()].find((id) => ctx.runs.get(id) === e); return k ? ctx.stopRun(k, 'pr-watch') : ctx.stopPausedPipeline(p, 'pr-watch'); },
  // Strict: the fix row must carry the PR, read back, before anything is published for it.
  attachPr: (pipelineId, pr) => {
    persistPrState(pipelineId, pr);
    if (readPrState(pipelineId)?.url !== pr.url) throw new Error('the fix run did not record its pull request');
  },
  notify: (event) => ctx.chatNotifier.notifyPrWatch(event),
  // Ask: the chats that opened this PR get each fix run's card, then its outcome (askPrFixRun).
  onFixRun: (event) => { ctx.askPrFixRun(event); },
  audit: (pipelineId, text) => appendAuditById(pipelineId, text, { actor: 'pr-watch' }),
  onChange: (w) => ctx.broadcast(prWatchFrame(w.pipelineId, w.memberKey)),
  log: (m) => console.warn(`[worca-ui] ${m}`),
};
const prWatcher = createPrWatcher(prWatcherDeps);
onPrRecorded((pipelineId, memberKey) => ctx.broadcast({ type: 'run-pr-changed', pipelineId, memberKey }));   // a chat's Overview refetches
/** Nudge the loop after a toggle; a no-op unless it started (listen) and WORCA_PR_WATCH is on. */
const kickPrWatch = () => { void prWatcher.runner.kick(); };

return { liveRunOnBranch, terminalResolveOnBranch, prWatchMergeBase, prWatchOrigin, prWatchFrame, prWatcherDeps, prWatcher, kickPrWatch };
}
