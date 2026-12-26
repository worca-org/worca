import { lookupPipelineRow, findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { readPipelineStateById } from '../../src/core/runs/run-lookup.mjs';
import { stampSentRunId } from '../../src/core/diff-comments.mjs';
import {
  appendMessage as askAppendMessage, findCard as askFindCard, updateCardBlock as askUpdateCardBlock, linkRun as askLinkRun,
  updateRunLink as askUpdateRunLink, listRunLinks as askListRunLinks, getRunLink as askGetRunLink, findPullRequestCards as askFindPullRequestCards,
  findFixRunCards as askFindFixRunCards,
} from '../../src/core/ask/store.mjs';
import { attachRunFollower } from '../../src/core/ask/follow.mjs';
import { cardFailsWithRun } from '../../src/core/ask/schedule-card.mjs';
import { widgetRunKnown } from '../../src/core/chat-widgets/holds.mjs';
import { roundOrigin, setRoundOutcome } from '../../src/core/run-rounds.mjs';
import { projectKey, isNoProjectKey } from '../../src/core/store.mjs';
import { NO_PROJECT_NAME } from '../../src/shared/no-project.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createAskFollowers(ctx) {
function attachAskFollower(orch, { threadId, runId, cardId, quiet = false }) {
  const origin = askGetRunLink(threadId, runId)?.origin || 'track';
  const link = { threadId, runId, cardId, origin, ...(quiet ? { quiet } : {}) };
  const follower = attachRunFollower(orch, {
    threadId,
    runId,
    cardId,
    onEvent: (ev) => ctx.runEvents.runFollowerEvent(link, ev, orch),
    post: quiet ? () => {} : ({ kind, text, href }) => {
      if (kind === 'question' && ctx.runEvents.carded(link)) return;
      try {
        const m = askAppendMessage(threadId, {
          role: 'system', text, blocks: [{ kind: 'notice', text, href }],
        });
        ctx.broadcast({ type: 'ask-message', threadId, message: m });
      } catch {}
    },
    updateStatus: (patch) => {
      try {
        const linkPatch = {};
        if (patch.pipelineId) linkPatch.pipelineId = patch.pipelineId;
        if (patch.status) linkPatch.status = patch.status;
        if (patch.phase !== undefined) linkPatch.phase = patch.phase;
        const row = Object.keys(linkPatch).length
          ? askUpdateRunLink(threadId, runId, linkPatch) : null;
        if (linkPatch.pipelineId && row && row.commentIds.length) {
          try { stampSentRunId(row.commentIds, linkPatch.pipelineId); } catch {}
        }
        if (linkPatch.pipelineId && row && row.cardId) { const w = widgetRunKnown(threadId, row.cardId, linkPatch.pipelineId); if (w.changed) ctx.broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); }
        if (patch.cardFailed && cardId && cardFailsWithRun(askFindCard(threadId, cardId)?.block, runId)) {
          ctx.flipCard(threadId, cardId, { state: 'failed', error: patch.cardFailed });
        }
        ctx.broadcast({
          type: 'ask-run-status', threadId, runId,
          pipelineId: (row && row.pipelineId) || patch.pipelineId || null,
          cardId, origin,
          status: patch.status || (row && row.status) || null,
          phase: patch.phase !== undefined ? patch.phase : ((row && row.phase) || null),
        });
      } catch {}
    },
    onDetached: () => {
      const set = askFollowers.get(threadId);
      if (set) {
        set.delete(follower);
        if (!set.size) askFollowers.delete(threadId);
      }
    },
  });
  let set = askFollowers.get(threadId);
  if (!set) {
    set = new Set();
    askFollowers.set(threadId, set);
  }
  set.add(follower);
  ctx.runEvents.postOpenQuestion(link, orch);
}

function askFollowerAttached(threadId, runId) {
  const set = askFollowers.get(threadId);
  return !!set && [...set].some((f) => f.runId === runId && !f.detached);
}

function askTrackRun(threadId, input, pin) {
  const raw = input && typeof input.id === 'string' ? input.id.trim() : '';
  if (!raw) return { ok: false, error: 'id is required' };
  let entry = ctx.liveRunEntry(raw);
  let state = null;
  if (entry) {
    if (!entry.pipelineId) return { ok: false, error: 'the run has no pipeline id yet. Try again in a moment' };
    state = readPipelineStateById(entry.pipelineId);
  } else {
    const scopeKey = typeof input.projectKey === 'string' && input.projectKey ? input.projectKey
      : typeof input.workspaceId === 'string' && input.workspaceId ? `workspaces/${input.workspaceId}`
        : pin && pin.projectKey ? pin.projectKey : pin && pin.workspaceId ? `workspaces/${pin.workspaceId}` : null;
    const row = (scopeKey ? lookupPipelineRow(scopeKey, raw) : null) || findPipelineRowById(raw);
    if (!row) return { ok: false, error: 'run not found' };
    entry = ctx.liveRunEntry(row.id) || null;
    state = readPipelineStateById(row.id);
  }
  if (!state) return { ok: false, error: 'run not found' };
  const pipelineId = state.id;
  const isWs = !!((entry && entry.workspaceId) || state.target === 'workspace');
  const workspaceId = isWs ? ((entry && entry.workspaceId) || state.workspaceId || null) : null;
  const projKey = isWs ? null : ((entry && entry.projectDir) ? projectKey(entry.projectDir) : (state.projectKey || null));
  const label = isWs
    ? (state.workspaceName || (Array.isArray(state.projects) ? state.projects.map((p) => p.projectName).filter(Boolean).join(' · ') : '') || '')
    : isNoProjectKey(projKey) ? NO_PROJECT_NAME
    : String((entry && entry.projectDir) || state.projectDir || '').split(/[\\/]/).filter(Boolean).pop() || (projKey || '');
  const title = (entry && entry.title) || state.title || pipelineId;
  const status = (entry && entry.status) || state.status || null;
  const liveRunId = entry ? entry.id : null;
  // Why: By live id first: moving run_id onto an id this chat already links throws, and tracking fails.
  const links = askListRunLinks(threadId);
  const existing = (liveRunId ? links.find((l) => l.runId === liveRunId) : null) || links.find((l) => l.pipelineId === pipelineId) || null;
  try {
    if (!existing) askLinkRun(threadId, { runId: liveRunId || pipelineId, pipelineId, status });
    else {
      const patch = { status };
      if (!existing.pipelineId) patch.pipelineId = pipelineId;
      if (liveRunId && existing.runId !== liveRunId) patch.runId = liveRunId;
      askUpdateRunLink(threadId, existing.runId, patch);
    }
  } catch (err) {
    return { ok: false, error: `could not link the run: ${errText(err)}` };
  }
  if (entry && !ctx.SETTLED_RUN.has(String(entry.status || '')) && !askFollowerAttached(threadId, entry.id)) {
    attachAskFollower(entry.orch, { threadId, runId: entry.id, cardId: null });
  }
  return { ok: true, card: { type: 'progress', pipelineId, runId: liveRunId, projectKey: projKey, workspaceId, title, label, status } };
}

function askLinkIsPrFix(link) {
  if (!link || !link.cardId) return false;
  try { return !!askFindCard(link.threadId, link.cardId)?.block?.card?.fix; } catch { return false; }
}

function askPrFixRun(event) {
  if (!event || typeof event.runId !== 'string' || !event.runId || !event.watch || typeof event.watch.prUrl !== 'string') return [];
  if (event.phase === 'ended') {
    try { if (event.pipelineId) setRoundOutcome(event.pipelineId, event.outcome); }
    catch (err) { console.error(`[worca-ui] fix round outcome for ${event.runId} failed: ${err && err.message ? err.message : err}`); }
  }
  askPrFixRound(event);
  return event.phase === 'ended' ? askSettlePrFixCards(event) : [];
}

function askPrFixRound({ watch }) {
  try {
    const origin = roundOrigin(watch.pipelineId);
    const threadIds = [...new Set(askFindPullRequestCards(watch.prUrl).map((l) => l.threadId))];
    ctx.broadcast({ type: 'round-changed', origin, threadIds });
  } catch (err) { console.error(`[worca-ui] fix round for ${watch.prUrl} failed: ${err && err.message ? err.message : err}`); }
}

function askSettlePrFixCards({ runId, pipelineId, outcome }) {
  const settled = [];
  const out = outcome && typeof outcome === 'object' ? outcome : { kind: 'failed', reason: 'unknown' };
  for (const { threadId, block } of askFindFixRunCards(runId)) {
    if (block.card.fix.outcome) continue;
    try {
      askUpdateCardBlock(threadId, block.id, { card: { pipelineId: block.card.pipelineId || pipelineId || null, fix: { ...block.card.fix, outcome: out } } });
      const found = askFindCard(threadId, block.id);
      if (found) ctx.broadcast({ type: 'ask-message', threadId, message: found.message, unread: true });
      settled.push({ threadId, cardId: block.id });
    } catch (err) {
      console.error(`[worca-ui] PR fix-run outcome for ${runId} failed: ${err && err.message ? err.message : err}`);
    }
  }
  return settled;
}
const askFollowers = new Map();

return { attachAskFollower, askTrackRun, askLinkIsPrFix, askPrFixRun, askFollowers };
}
