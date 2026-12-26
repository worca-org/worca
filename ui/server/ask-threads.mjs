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
// Why: A turn started while its chat is being deleted would outlive the chat and hold a turn slot.
const askDeleting = new Set();
const ASK_JOB_MAX_BUFFER = 5000;
const askDeferred = new Map();
const askDeferredReplies = new Map();

function postAskSystemNotice(threadId, said) {
  try {
    const text = redactAskText(said);
    const m = askAppendMessage(threadId, { role: 'system', text, blocks: [{ kind: 'notice', text }] });
    ctx.broadcast({ type: 'ask-message', threadId, message: m });
  } catch {}
}

const ASK_SCOPE_BUSY = 'wait for this reply to finish before changing the chat scope';
async function askScopeLabel(scope) {
  if (!scope.pinned) return 'No project';
  try {
    if (scope.projectKey) return (await listProjects()).find((p) => p.key === scope.projectKey)?.name || scope.projectKey;
    return (await readWorkspace(scope.workspaceId))?.name || scope.workspaceId;
  } catch { return scope.projectKey || scope.workspaceId; }
}

async function switchThreadScope(threadId, scope, { divider = true } = {}) {
  const sv = ctx.askValidateScope(scope);
  if (!sv.ok) throw Object.assign(new Error(sv.error), { code: 'BAD_SCOPE' });
  const label = await askScopeLabel(sv.scope);
  if (askInFlight(threadId)) throw Object.assign(new Error(ASK_SCOPE_BUSY), { code: 'TURN_IN_FLIGHT' });
  const cur = askGetThread(threadId);
  if (!cur) throw Object.assign(new Error('thread not found'), { code: 'NOT_FOUND' });
  askUpdateThread(threadId, { context: withChatScope(cur.context, chatScopeOf(sv.scope)) });
  if (sv.scope.pinned) {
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

async function drainAskDeferred(threadId) {
  for (;;) {
    // Why: Read again each round: an event that came during `next()` is in a new array and would be missed.
    const queue = askDeferred.get(threadId);
    if (!queue || !queue.length) return;
    const next = queue.shift();
    if (!queue.length) askDeferred.delete(threadId);
    let r = null;
    try { r = await next(); } catch (e) { r = { ok: false, error: errText(e) }; }
    // Why: The end of that turn drains the rest: starting the next one now is refused and its event is lost.
    if (r && r.ok) return;
    if (r && r.skipped) continue;
    postAskSystemNotice(threadId, `Chat could not reply to an event: ${(r && r.error) || 'unknown error'}`);
  }
}

function askInFlight(threadId) {
  const job = ctx.askJobs.get(threadId);
  return job && job.status === 'running' ? job : null;
}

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

function askBusyReason(threadId) {
  return chatBusyReason({ inFlight: !!askInFlight(threadId), commands: ctx.askCommands.running(threadId), tracking: askTrackingCount(threadId) });
}

function askRunningCount() {
  let n = 0;
  for (const job of ctx.askJobs.values()) if (job.status === 'running') n += 1;
  return n;
}

function askHello(ws = null) {
  const out = [];
  for (const [threadId, job] of ctx.askJobs.entries()) {
    if (job.status === 'running' && job.messageId && (!ws || askSocketSees(ws, threadId))) out.push({ threadId, messageId: job.messageId });
  }
  return out;
}

function askSocketSees(ws, threadId) {
  if (ws?.worcaExtension) { try { if (isSurfaceMode(askGetThread(threadId)?.mode)) return false; } catch { return false; } }
  if (!ws || !ws.worcaViewer) return true;
  let owner = null;
  try { owner = askGetThread(threadId)?.createdBy || null; } catch { return true; }
  return !owner || owner === ws.worcaViewer;
}

function replayAskJob(ws, job) {
  for (const ev of job.events) ctx.send(ws, ev);
}

function stampAskFrames(threadId, job) {
  return (bare) => {
    const frame = { ...bare, threadId, messageId: job.messageId, seq: ++job.seq };
    job.events.push(frame);
    if (job.events.length > ASK_JOB_MAX_BUFFER) job.events.splice(0, job.events.length - ASK_JOB_MAX_BUFFER);
    ctx.broadcast(frame);
  };
}

function askWorktreesEnvelope(threadId) {
  return askListWorktrees(threadId).map((w) => ({
    worktreeId: w.worktreeId, projectKey: w.projectKey, ref: w.ref,
    commit: w.commit, path: w.path, createdAt: w.createdAt,
  }));
}

function emitAskWorktrees(threadId) {
  try {
    if (!askGetThread(threadId)) return false;
    ctx.broadcast({ type: 'ask-worktrees', threadId, worktrees: askWorktreesEnvelope(threadId) });
    return true;
  } catch { return false; }
}

function askIdParam(res, value, kind) {
  if (typeof value !== 'string' || !ASK_ID_RE.test(value)) {
    res.status(400).json({ error: `invalid ${kind} id` });
    return null;
  }
  return value;
}

const askRefResolver = createRefResolver({
  github: (repo, numbers) => ghItemSummaries({ repo, numbers }),
  azurePr: (ref) => prSummary(ref),
  workItems: (org, ids) => workItemSummaries({ org, ids }),
});

async function deleteAskThreadFully(id) {
  askDeleting.add(id);
  askDeferred.delete(id);
  await ctx.closeChatTerminals(id, 'chat deleted');
  // Why: A throw here, before the `try` below, leaves the chat marked as deleting: it refuses every message.
  try { ctx.toolTabs.dropScope(tabScope('chat', id)); } catch {}
  try {
    const stopJob = () => {
      const job = ctx.askJobs.get(id);
      if (job && job.turn && typeof job.turn.stop === 'function') {
        try { job.turn.stop(); } catch {}
      }
      return job;
    };
    stopJob();
    const followers = ctx.askFollowers.get(id);
    if (followers) {
      for (const f of [...followers]) {
        try { f.detach(); } catch {}
      }
      ctx.askFollowers.delete(id);
    }
    const { removed } = await askRemoveThreadWorktrees(id);
    // Why: Stop again: a turn still starting at the first stop would run on for a deleted chat, unstoppable.
    const job = stopJob();
    const deleted = askDeleteThread(id);
    cancelSuggestion(id);
    ctx.askBus.removeAllListeners(id); ctx.chatWatched.delete(id);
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
