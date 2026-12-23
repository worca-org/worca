// ui/server/ask-threads.mjs — a chat as the server holds it: its running reply and what waits for it, its scope, its
// checkouts, and its deletion.
import { listProjects } from '../../src/core/projects.mjs';
import {
  ASK_ID_RE, getThread as askGetThread, updateThread as askUpdateThread, deleteThread as askDeleteThread, appendMessage as askAppendMessage,
  listMessages as askListMessages,
} from '../../src/core/ask/store.mjs';
import { isSurfaceMode } from '../../src/core/ask/thread-modes.mjs';
import { chatBusyReason } from '../../src/shared/chat-busy.mjs';
import { listAskWorktrees as askListWorktrees, removeThreadWorktrees as askRemoveThreadWorktrees } from '../../src/core/ask/worktrees.mjs';
import { redactAskText } from '../../src/core/ask/redact.mjs';
import { cancelSuggestion } from '../../src/core/ask/suggest.mjs';
import { tabScope } from '../../src/core/tool-tabs-mirror.mjs';
import { chatScopeOf, withChatScope } from '../../src/core/ask/scope.mjs';
import { ghItemSummaries } from '../../src/core/git-info.mjs';
import { prSummary, workItemSummaries } from '../../src/core/pr/azure.mjs';
import { createRefResolver } from '../../src/core/ask/refs.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createAskThreads(ctx) {
// Threads whose DELETE is past its first await (worktree removal spawns git):
// POST /messages refuses them so no turn can start against rows that are
// about to cascade (review of PR #376 — a turn started in that window outlived
// the delete as a live job holding a global slot).
const askDeleting = new Set();
const ASK_JOB_MAX_BUFFER = 5000; // same arithmetic as MAX_BUFFER: deltas dominate; eviction ⇒ client seq-gap re-sync
const askDeferred = new Map();  // threadId → Array<() => Promise>: workflow-card event turns that arrived while a turn was running (PD5/PD26), FIFO
// Freeform chat receipts: what a question answer's QUEUED follow-up became, by card id — {assistantMessageId} or
// {error} — taken once by the chat bridge (deps.ask.takeDeferredReply). Bounded: a browser answer is never taken.
const askDeferredReplies = new Map();

/** A `role:'system'` notice row + its broadcast — the shape attachAskFollower posts. A later turn replays it to the model. */
function postAskSystemNotice(threadId, said) {
  try {
    const text = redactAskText(said);
    const m = askAppendMessage(threadId, { role: 'system', text, blocks: [{ kind: 'notice', text }] });
    ctx.broadcast({ type: 'ask-message', threadId, message: m });
  } catch { /* thread deleted */ }
}

const ASK_SCOPE_BUSY = 'wait for this reply to finish before changing the chat scope';
/** The name a chat scope shows as: the project's or workspace's name (its key when the row is gone), or "No project". */
async function askScopeLabel(scope) {
  if (!scope.pinned) return 'No project';
  try {
    if (scope.projectKey) return (await listProjects()).find((p) => p.key === scope.projectKey)?.name || scope.projectKey;
    return (await readWorkspace(scope.workspaceId))?.name || scope.workspaceId;
  } catch { return scope.projectKey || scope.workspaceId; }
}

/**
 * P4 (CONTRACT §4): change a chat's scope — the stored context (page fields kept, target keys replaced), a
 * "Switched to <name>" divider row when `divider`, and the ask-scope frame every open tab applies to its pill.
 * Refused (TURN_IN_FLIGHT) while a reply runs: that turn froze its scope at start. Card routes defer through
 * startScopeEventTurn instead. Its only awaits read synchronous stores, so no turn can start between it and a caller's
 * startAskTurn.
 */
async function switchThreadScope(threadId, scope, { divider = true } = {}) {
  const sv = ctx.askValidateScope(scope);
  if (!sv.ok) throw Object.assign(new Error(sv.error), { code: 'BAD_SCOPE' });
  const label = await askScopeLabel(sv.scope);
  if (askInFlight(threadId)) throw Object.assign(new Error(ASK_SCOPE_BUSY), { code: 'TURN_IN_FLIGHT' });
  const cur = askGetThread(threadId);
  if (!cur) throw Object.assign(new Error('thread not found'), { code: 'NOT_FOUND' });
  askUpdateThread(threadId, { context: withChatScope(cur.context, chatScopeOf(sv.scope)) });
  if (sv.scope.pinned) {
    // SEAMS S17 / D6: a chat with a scope asks nothing — its open switch cards close (they render as a receipt).
    for (const m of askListMessages(threadId)) {
      for (const b of Array.isArray(m.blocks) ? m.blocks : []) {
        if (b && b.kind === 'card' && b.state === 'proposed' && b.card && b.card.type === 'scope-switch') ctx.flipCard(threadId, b.id, { state: 'closed' });
      }
    }
  }
  if (divider) {
    const text = `Switched to ${label}`;
    const m = askAppendMessage(threadId, { role: 'system', text, blocks: [{ kind: 'divider', text, scope: sv.scope }] });
    ctx.broadcast({ type: 'ask-message', threadId, message: m });
  }
  ctx.broadcast({ type: 'ask-scope', threadId, scope: sv.scope, label });
  return { scope: sv.scope, label };
}

/**
 * Start the oldest queued workflow-card event turn (PD26). A starter resolves {ok:false,status,error}
 * — it never throws — when the reservation fails at START time (403: the turn the user waited on spent
 * the last of the total cost window, `_complete` writes the ledger BEFORE `_emit('done')`; 429: the
 * global cap; 409: a typed message won the race). A failed starter posts a system notice and the NEXT
 * one is tried; a started turn's own settleJob drains the rest. The queue is re-read per iteration: a
 * starter pushed while `await next()` ran lives in a fresh array (the queue is re-created after the
 * delete below).
 */
async function drainAskDeferred(threadId) {
  for (;;) {
    const queue = askDeferred.get(threadId);
    if (!queue || !queue.length) return;
    const next = queue.shift();
    if (!queue.length) askDeferred.delete(threadId);
    let r = null;
    try { r = await next(); } catch (e) { r = { ok: false, error: errText(e) }; }
    if (r && r.ok) return;                                        // its settleJob continues the chain
    if (r && r.skipped) continue;                                 // #574: the model already saw that end
    postAskSystemNotice(threadId, `Chat could not reply to an event: ${(r && r.error) || 'unknown error'}`);
  }
}

function askInFlight(threadId) {
  const job = ctx.askJobs.get(threadId);
  return job && job.status === 'running' ? job : null;
}

/** How many live runs this thread still follows: undetached followers (askFollowers is the truth, the way
 *  askInFlight reads askJobs — ask_run_links.status is written BY the follower and stays `running` across a
 *  restart that dropped every follower) whose runs-Map entry exists and has not settled. */
function askTrackingCount(threadId) {
  const set = ctx.askFollowers.get(threadId);
  if (!set) return 0;
  let n = 0;
  for (const f of set) {
    if (f.detached) continue;
    const entry = ctx.liveRunEntry(f.runId);
    if (entry && !ctx.SETTLED_RUN.has(String(entry.status || ''))) n += 1;
  }
  return n;
}

/** #948 s2: why this chat cannot be archived now (chat-busy.mjs), or null. */
function askBusyReason(threadId) {
  return chatBusyReason({ inFlight: !!askInFlight(threadId), commands: ctx.askCommands.running(threadId), tracking: askTrackingCount(threadId) });
}

function askRunningCount() {
  let n = 0;
  for (const job of ctx.askJobs.values()) if (job.status === 'running') n += 1;
  return n;
}

/** hello payload: running turns only (§8.2). A job whose slot was just
 *  reserved (messageId still null — the message route's atomic reservation,
 *  Task 6) is skipped: it becomes visible once its assistant row exists. */
function askHello(ws = null) {
  const out = [];
  for (const [threadId, job] of ctx.askJobs.entries()) {
    if (job.status === 'running' && job.messageId && (!ws || askSocketSees(ws, threadId))) out.push({ threadId, messageId: job.messageId });
  }
  return out;
}

/** Whether this socket may receive thread `threadId`'s frames (its owner, or not a shared viewer). */
function askSocketSees(ws, threadId) {
  if (ws?.worcaExtension) { try { if (isSurfaceMode(askGetThread(threadId)?.mode)) return false; } catch { return false; } }
  if (!ws || !ws.worcaViewer) return true;
  let owner = null;
  try { owner = askGetThread(threadId)?.createdBy || null; } catch { return true; }
  return !owner || owner === ws.worcaViewer;
}

/** Replay a job's stamped ring buffer to one socket. No state snapshot — the
 *  REST thread GET is the snapshot; the client dedupes by seq (§6.6). */
function replayAskJob(ws, job) {
  for (const ev of job.events) ctx.send(ws, ev);
}

/** The stamping closure (§17: reducer frames are BARE; the server stamps).
 *  Shared by the turn's own ask-start/ask-done/ask-error and every reducer
 *  frame, so ALL job frames are buffered, replayed and seq-ordered alike. */
function stampAskFrames(threadId, job) {
  return (bare) => {
    const frame = { ...bare, threadId, messageId: job.messageId, seq: ++job.seq };
    job.events.push(frame);
    if (job.events.length > ASK_JOB_MAX_BUFFER) job.events.splice(0, job.events.length - ASK_JOB_MAX_BUFFER);
    ctx.broadcast(frame);
  };
}

/** The narrow worktree envelope the snapshot GET and the `ask-worktrees` frame
 *  share (P4 §10): never the full row — threadId/projectDir/updatedAt stay
 *  server-side. Mirrors the list_worktrees MCP tool (src/core/ask/git-tools.mjs). */
function askWorktreesEnvelope(threadId) {
  return askListWorktrees(threadId).map((w) => ({
    worktreeId: w.worktreeId, projectKey: w.projectKey, ref: w.ref,
    commit: w.commit, path: w.path, createdAt: w.createdAt,
  }));
}

/** Broadcast the thread's CURRENT worktrees as an out-of-turn frame (seq-less,
 *  threadId-tagged, like ask-title). Fed by the turn's onWorktreeMutation hook —
 *  the MCP child opened/removed/navigated a checkout this process never saw —
 *  and by the manual DELETE route, so every tab's count and popover follow
 *  without a snapshot GET. Best effort; false when the thread is gone. */
function emitAskWorktrees(threadId) {
  try {
    if (!askGetThread(threadId)) return false;
    ctx.broadcast({ type: 'ask-worktrees', threadId, worktrees: askWorktreesEnvelope(threadId) });
    return true;
  } catch { return false; }   // a poke is best effort
}

/** 400 on shape (spec §8.1 — a DELIBERATE divergence from the house 404-on-
 *  malformed-param style), null-return contract like badRequest. */
function askIdParam(res, value, kind) {
  if (typeof value !== 'string' || !ASK_ID_RE.test(value)) {
    res.status(400).json({ error: `invalid ${kind} id` });
    return null;
  }
  return value;
}

// Chat answer chips (src/core/ask/refs.mjs): one batch of ref keys -> a title and a status per ref. Read-only. Someone
// else's chat answers exactly like an unknown one (askThreadVisible), a Workflows composer thread is no chat, and the
// GitHub / Azure DevOps lookups run on worca's own credentials, so a caller that may be an agent gets none of them.
const askRefResolver = createRefResolver({
  github: (repo, numbers) => ghItemSummaries({ repo, numbers }),
  azurePr: (ref) => prSummary(ref),
  workItems: (org, ids) => workItemSummaries({ org, ids }),
});

// §7.5 order: abort the in-flight turn -> detach followers -> remove the chat's
// worktrees git-properly -> delete the row (tx + cascades) + rm -rf inside
// deleteThread -> drop the job entry. Shared by the per-thread DELETE and the
// bulk DELETE; askDeleting brackets the whole thing per id (POST /messages
// refuses the thread while its delete is past the first await).
// Returns { deleted, worktrees } — worktrees = rows removeThreadWorktrees removed.
async function deleteAskThreadFully(id) {
  askDeleting.add(id);
  // Outside the `if (job)` block below: a thread deleted while it had a queued
  // event turn but no live job entry would otherwise keep its queue forever.
  askDeferred.delete(id);
  await ctx.closeChatTerminals(id, 'chat deleted');        // #574: its Ask terminal sessions
  // Issue 1064 slice 3: its mirrored tool panel tabs. Best-effort: a throw here must not leave the id in askDeleting.
  try { ctx.toolTabs.dropScope(tabScope('chat', id)); } catch { /* the rows stay; no chat reaches them once it is gone */ }
  try {
    const stopJob = () => {
      const job = ctx.askJobs.get(id);
      if (job && job.turn && typeof job.turn.stop === 'function') {
        try { job.turn.stop(); } catch { /* best-effort */ }
      }
      return job;
    };
    stopJob();
    const followers = ctx.askFollowers.get(id);
    if (followers) {
      for (const f of [...followers]) {
        try { f.detach(); } catch { /* best-effort */ }
      }
      ctx.askFollowers.delete(id);
    }
    // P4 §5: git-proper removal of every worktree BEFORE the row cascade — the
    // rmSync inside askDeleteThread alone would leave stale `git worktree`
    // registrations in the source repos. Never throws (best-effort per row).
    const { removed } = await askRemoveThreadWorktrees(id);
    // Re-read the job AFTER the await: askDeleting blocks new turns, but a turn
    // that was already mid-start is stopped here rather than left running.
    const job = stopJob();
    const deleted = askDeleteThread(id);
    cancelSuggestion(id);                                     // no next-prompt call outlives a deleted chat
    ctx.askBus.removeAllListeners(id); ctx.chatWatched.delete(id);    // nor the chat bridge's watch of it
    if (job) {
      if (job.graceTimer) clearTimeout(job.graceTimer);
      ctx.askJobs.delete(id);
    }
    return { deleted, worktrees: removed };
  } finally {
    askDeleting.delete(id);
  }
}

return {
  askDeleting, askDeferred, askDeferredReplies, postAskSystemNotice, ASK_SCOPE_BUSY, askScopeLabel, switchThreadScope,
  drainAskDeferred, askInFlight, askTrackingCount, askBusyReason, askRunningCount, askHello, askSocketSees, replayAskJob, stampAskFrames,
  askWorktreesEnvelope, emitAskWorktrees, askIdParam, askRefResolver, deleteAskThreadFully,
};
}
