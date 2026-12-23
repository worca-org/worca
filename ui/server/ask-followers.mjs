// ui/server/ask-followers.mjs — a chat follows a run: the follower itself, the runs a chat starts or tracks, and the fix runs
// of a pull request a chat watches.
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
// Wire an Ask Worca follower for a card-linked run: the orchestrator's
// state/question/error/done events become thread notices, ask_run_links patches
// and ask-run-status frames. Used by POST /api/run at launch AND by resumeRun
// (a resumed pipeline is a NEW orchestrator; the paused lineage's follower
// detached on done{paused}, so the link must be re-followed — review of PR #376).
function attachAskFollower(orch, { threadId, runId, cardId, quiet = false }) {
  const origin = askGetRunLink(threadId, runId)?.origin || 'track';   // read once (S20): card and sequence links also wake the chat
  const link = { threadId, runId, cardId, origin, ...(quiet ? { quiet } : {}) };   // quiet: no question card either (D16)
  const follower = attachRunFollower(orch, {
    threadId,
    runId,
    cardId,
    onEvent: (ev) => ctx.runEvents.runFollowerEvent(link, ev, orch),
    // Quiet (a PR fix-run card): the link and the ask-run-status frames, never a notice — the card
    // shows the run, and the watcher's outcome lands on it.
    post: quiet ? () => {} : ({ kind, text, href }) => {
      if (kind === 'question' && ctx.runEvents.carded(link)) return;   // plan 06 (C4), chat flow D16: its own card says it, for every origin
      try {
        const m = askAppendMessage(threadId, {
          role: 'system', text, blocks: [{ kind: 'notice', text, href }],
        });
        ctx.broadcast({ type: 'ask-message', threadId, message: m });
      } catch { /* thread deleted mid-run */ }
    },
    updateStatus: (patch) => {
      try {
        const linkPatch = {};
        if (patch.pipelineId) linkPatch.pipelineId = patch.pipelineId;
        if (patch.status) linkPatch.status = patch.status;
        if (patch.phase !== undefined) linkPatch.phase = patch.phase;
        const row = Object.keys(linkPatch).length
          ? askUpdateRunLink(threadId, runId, linkPatch) : null;
        // The 8-hex History id lands on the FIRST state event (follow.mjs guards
        // "first truthy sight only"), which is the first moment a
        // "sent to #<runId>" marker could point anywhere real. Never the
        // runs-Map UUID, never at launch, and never a resolve.
        if (linkPatch.pipelineId && row && row.commentIds.length) {
          try { stampSentRunId(row.commentIds, linkPatch.pipelineId); } catch { /* best effort */ }
        }
        if (linkPatch.pipelineId && row && row.cardId) { const w = widgetRunKnown(threadId, row.cardId, linkPatch.pipelineId); if (w.changed) ctx.broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); }
        // Only a card that is still this run's fails with it: never a series card (#1567), a Changes card (`applied`, #1949),
        // one handed back, or one another run started since. Decided from the card NOW, not at launch: resumeRun re-attaches with the link row alone.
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
      } catch { /* thread deleted mid-run */ }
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
  ctx.runEvents.postOpenQuestion(link, orch);   // chat flow D16: a question already open gets its card now
}

/** An undetached follower for this (thread, runId) already exists — the proposal launch attached it, or an earlier track_run. */
function askFollowerAttached(threadId, runId) {
  const set = askFollowers.get(threadId);
  return !!set && [...set].some((f) => f.runId === runId && !f.detached);
}

/**
 * track_run's parent-side half (the MCP child only resolves — src/core/ask/tools.mjs is write-free by contract):
 * resolve the run (live entry by UUID or 8-hex, else the pipelines table — the user-pinned scope first, like
 * resolveRow), link it to the thread ONCE per pipeline (D5: a run with no live UUID keys the row by its pipeline
 * id until a live run takes it over; the dedupe is application-level — the PK is (thread, run_id) and linkRun
 * throws on a collision), attach a follower to a live run ONCE per runId (D6), and hand back the progress card's
 * identity. Never throws; a failure is a model-readable {ok:false, error}.
 */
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
    // The row lookups canonicalise (lower case, the `…-<8hex>` dir-name form); the runs-Map scan compares verbatim.
    // Re-ask with the canonical id so an uppercase or dir-name id still finds the live lineage.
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
    : isNoProjectKey(projKey) ? NO_PROJECT_NAME   // P3: every run without a project's folder is `work`
    : String((entry && entry.projectDir) || state.projectDir || '').split(/[\\/]/).filter(Boolean).pop() || (projKey || '');
  const title = (entry && entry.title) || state.title || pipelineId;
  const status = (entry && entry.status) || state.status || null;
  const liveRunId = entry ? entry.id : null;
  // ONE row per (thread, pipeline): by the live UUID first (a proposal launch whose block threw after askLinkRun leaves a
  // uuid row with pipeline_id NULL that no follower fills — adopt it), then by pipeline id. UUID-first also means the
  // patch below never moves a run_id onto a key that already exists (the (thread_id, run_id) PK would throw).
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
  // Only a run that still drives its pipeline gets a follower: attachRunFollower subscribes unconditionally
  // and a settled orchestrator never emits again, so it would sit in askFollowers for the life
  // of the thread — and pin a paused lineage's dead orchestrator once resumeRun evicts the entry.
  if (entry && !ctx.SETTLED_RUN.has(String(entry.status || '')) && !askFollowerAttached(threadId, entry.id)) {
    attachAskFollower(entry.orch, { threadId, runId: entry.id, cardId: null });
  }
  return { ok: true, card: { type: 'progress', pipelineId, runId: liveRunId, projectKey: projKey, workspaceId, title, label, status } };
}

/** A run link that belongs to a PR fix-run card follows its run quietly: no Run resumed / finished
 *  rows — the card shows the run, and its outcome. */
function askLinkIsPrFix(link) {
  if (!link || !link.cardId) return false;
  try { return !!askFindCard(link.threadId, link.cardId)?.block?.card?.fix; } catch { return false; }
}

/**
 * PR watch → Ask (pr-watch.mjs onFixRun), with no model turn: `started` posts ONE fix-run card (track_run's progress
 * card plus `fix`) into every chat holding an applied pull-request card for the PR; `ended` writes the outcome onto
 * those cards. Best effort: a chat write never reaches back into the watch. → [{ threadId, cardId }] touched
 */
function askPrFixRun(event) {
  if (!event || typeof event.runId !== 'string' || !event.runId || !event.watch || typeof event.watch.prUrl !== 'string') return [];
  if (event.phase === 'ended') {
    try { if (event.pipelineId) setRoundOutcome(event.pipelineId, event.outcome); }
    catch (err) { console.error(`[worca-ui] fix round outcome for ${event.runId} failed: ${err && err.message ? err.message : err}`); }
  }
  // Shaper s5 (D22): a fix run is a round of the PR's run: it reports into that run's card.
  askPrFixRound(event);
  return event.phase === 'ended' ? askSettlePrFixCards(event) : [];
}

/** Shaper s5 (D22): a fix run reports into the run card already in each chat holding the PR — no card, row or link. */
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
    if (block.card.fix.outcome) continue;                                 // written once
    try {
      askUpdateCardBlock(threadId, block.id, { card: { pipelineId: block.card.pipelineId || pipelineId || null, fix: { ...block.card.fix, outcome: out } } });
      // A system row is never held by a turn's reducer: the whole message goes out, as flipCard sends an out-of-turn flip.
      const found = askFindCard(threadId, block.id);
      if (found) ctx.broadcast({ type: 'ask-message', threadId, message: found.message, unread: true });
      settled.push({ threadId, cardId: block.id });
    } catch (err) {
      console.error(`[worca-ui] PR fix-run outcome for ${runId} failed: ${err && err.message ? err.message : err}`);
    }
  }
  return settled;
}
const askFollowers = new Map(); // threadId -> Set<{detach}>

return { attachAskFollower, askTrackRun, askLinkIsPrFix, askPrFixRun, askFollowers };
}
