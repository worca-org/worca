// ui/server/ask-events.mjs — a turn no message asked for: a card was pressed, a job or a terminal command ended. The chat
// says what happened, at once or after the reply it is writing.
import { readPrState } from '../../src/core/runs/run-record.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { flagEnabled } from '../../src/core/flags.mjs';
import {
  getThread as askGetThread, listMessages as askListMessages, findCard as askFindCard, updateCardBlock as askUpdateCardBlock,
  getAttachment as askGetAttachment, attachmentPath as askAttachmentPath, listRunLinks as askListRunLinks,
} from '../../src/core/ask/store.mjs';
import { scriptEventPrompt, scriptNoticeText } from '../../src/core/ask/script-approval.mjs';
import { deepStrings } from '../../src/core/ask/mask-guard.mjs';
import { redactAskText } from '../../src/core/ask/redact.mjs';
import { terminalEventPrompt, terminalNoticeText } from '../../src/core/ask/commands.mjs';
import { metricsEventPrompt, metricsNoticeText } from '../../src/core/ask/metrics-proposal.mjs';
import { awayEventPrompt, awayNoticeText } from '../../src/core/ask/away-proposal.mjs';
import { policyEventPrompt, policyNoticeText } from '../../src/core/ask/policy-proposal.mjs';
import { scheduleEventPrompt, scheduleNoticeText } from '../../src/core/ask/schedule-spec.mjs';
import { modelEventPrompt, modelNoticeText } from '../../src/core/ask/model-proposal.mjs';
import { cloneEventPrompt, cloneNoticeText } from '../../src/core/ask/clone-proposal.mjs';
import { projectEventPrompt, projectNoticeText } from '../../src/core/ask/project-proposal.mjs';
import { workspaceEventPrompt, workspaceNoticeText } from '../../src/core/ask/workspace-proposal.mjs';
import { actionsEventPrompt, actionsNoticeText } from '../../src/core/ask/actions-proposal.mjs';
import { mcpEventPrompt, mcpNoticeText } from '../../src/core/ask/mcp-proposal.mjs';
import { webEventPrompt, webNoticeText } from '../../src/core/ask/web-proposal.mjs';
import { widgetCardFlipped } from '../../src/core/chat-widgets/holds.mjs';
import { chatScopeOf, sameScope } from '../../src/core/ask/scope.mjs';
import { runChangesCheck } from '../../src/core/run-changes.mjs';
import { readRunTags } from '../../src/core/run-tags-store.mjs';
import { readRunLabels } from '../../src/core/run-labels-store.mjs';
import { createAutoStarter, cardRequirements } from '../../src/core/ask/auto-start.mjs';
import { proxyEventPrompt, proxyNoticeText } from '../../src/core/ask/proxy-proposal.mjs';
import { envEventPrompt, envNoticeText } from '../../src/core/ask/env-proposal.mjs';
import { errorResponse } from '../routes/http.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createAskEvents(ctx) {
// ---- Shaper s5: Ask for changes and the Route card (D5, D6); the tools' parent half ----
const factDeps = { readPrState, findPipelineRowById, readRunTags, readRunLabels };
/** propose_changes on a plain run (plan 08, D18), applied in the parent: re-checked NOW against the thread's run links;
 *  a refusal is a notice in the reply. */
function askChangesAction(req, threadId) {
  if (!threadId) return { ok: false, notice: 'Not applied: no chat to post to' };
  let r;
  try { r = runChangesCheck(req, askListRunLinks(threadId), factDeps); }
  catch (err) { return { ok: false, notice: `Could not do that: ${err && err.message ? err.message : err}` }; }
  return r.ok ? { ok: true, block: { state: 'proposed', card: r.card } } : { ok: false, notice: `Not applied: ${r.error}` };
}

/** R-B dual update. Flip in the STORE and, when the owning thread's turn is
 *  still streaming, in the LIVE reducer (updateBlock re-emits the stamped
 *  ask-card job frame) — otherwise finishMessage at turn end reverts the flip
 *  with the reducer's stale copy. When no live reducer held the card (turn
 *  over, or the card sits on an earlier message), re-broadcast the whole
 *  message so tabs upsert the flipped block by message.id (§6.6 out-of-turn). */
function flipCard(threadId, cardId, asked) {
  // A failure's text can quote a tool's output, and the event turn hands it to the chat model: redacted for every card.
  const patch = asked && asked.state === 'failed' ? deepStrings(asked, redactAskText) : asked;
  const block = askUpdateCardBlock(threadId, cardId, patch);
  if (!block) return null;
  if (block.from) { const w = widgetCardFlipped(threadId, block); if (w.changed) ctx.broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); }
  const job = ctx.askInFlight(threadId);
  // The store SHALLOW-merges `patch.card` on a workflow card; the reducer's
  // updateBlock replaces `card` wholesale — hand it the MERGED one (PD23),
  // else the live frame loses every key this patch did not name.
  const livePatch = patch && patch.card ? { ...patch, card: block.card } : patch;
  const live = job && job.turn && job.turn.reducer ? job.turn.reducer.updateBlock(cardId, livePatch) : null;
  if (!live) {
    const found = askFindCard(threadId, cardId);
    if (found) ctx.broadcast({ type: 'ask-message', threadId, message: found.message });
  }
  return block;
}
/** Chat flow C5: Worca presses Start on a stored card, through the doors a click uses (the attachments and requirements a click adds). */
const autoStarter = createAutoStarter({ startRun: ({ body, viewer, extrasFiles }) => ctx.invokeStartRun(body, null, { extrasFiles, viewer }),
  startSequence: (a) => ctx.runSequences.startSequenceFromCard(a), patchCard: (t, c, p) => flipCard(t, c, p), findCard: askFindCard,
  attachmentFiles: (t, ids) => { const out = []; for (const aid of ids) { const a = askGetAttachment(t, aid); const path = a && askAttachmentPath(t, aid); if (!path) return null; out.push({ id: aid, name: a.name, path }); } return out; },
  requirementsOf: (t, c) => (flagEnabled('requirements') ? cardRequirements(askListMessages(t), c) : []) });

/**
 * The IMMEDIATE twin of drainAskDeferred's failure arm (PD29). The route answers the
 * flip and `turn:{error,status}` in one 200, but by then the flip frame has already
 * rebuilt the card element in every tab, so the panel's inline "Ask Worca could not
 * reply" lands on a detached node and the human sees a saved card and no reply at all.
 * The system notice row is the only channel that survives the rebuild; the response
 * keeps `turn.error` for API clients.
 */
function failedEventTurn(threadId, turn) {
  ctx.postAskSystemNotice(threadId, `Chat could not reply to an event: ${turn.error || 'unknown error'}`);
  return turn;
}

/** Start an event's turn now, or queue it while a reply runs (PD5/PD26: settleJob drains the queue as that turn ends, and a
 *  starter that then cannot reserve a slot posts a system notice). `whenDrained`: what the queue runs in its place. */
async function startOrDefer(threadId, start, whenDrained = start) {
  if (ctx.askInFlight(threadId)) {
    if (!ctx.askDeferred.has(threadId)) ctx.askDeferred.set(threadId, []);
    ctx.askDeferred.get(threadId).push(whenDrained);
    return { deferred: true };
  }
  const r = await start();
  if (r.ok) return { assistantMessageId: r.assistantMessageId };
  if (r.skipped) return { skipped: true };
  return failedEventTurn(threadId, { error: r.error, status: r.status, ...(r.budget ? { budget: r.budget } : {}) });
}

/** An event the assistant answers: `text` is the "[worca event] …" prompt its turn reads, `notice` the line the person
 *  sees in the chat. `seen`: asked as the turn starts, whether the model knows it by then (the turn is skipped). */
async function startEventTurn(threadId, { text, notice, seen = null }) {
  const thread = askGetThread(threadId);
  if (!thread) return null;
  const mv = await ctx.askEventPick(threadId, thread);
  if (!mv) return failedEventTurn(threadId, { error: 'no model available', status: 503 });
  return startOrDefer(threadId, async () => {
    if (seen?.()) return { ok: false, skipped: true };
    // The context is read when the turn starts, never when the event was queued: a scope switch queued ahead of it
    // must not be undone (P4, C Note 5).
    const t = askGetThread(threadId) || thread;
    return ctx.startAskTurn({ threadId, thread: t, ctx: t.context || {}, model: mv.model, effort: mv.effort, text, synthetic: { notice } });
  });
}

/** A command Ask ran ended (#574): "[worca event] terminal block <id> exited <code>" — queued while a turn runs,
 *  skipped at start time when a wait_for/read_output already showed the model the end. */
async function startTerminalEventTurn(threadId, block) {
  const said = deepStrings(block, redactAskText);
  return startEventTurn(threadId, { text: terminalEventPrompt(said), notice: terminalNoticeText(said), seen: () => ctx.askCommands.seen(`${block.sessionId}:${block.seq}`) });
}

/** What the chat reads after a settings card is answered, by the card's type: [the event's prompt, the chat's line]. */
const CARD_EVENT_TEXTS = Object.freeze({
  metrics: [metricsEventPrompt, metricsNoticeText], policy: [policyEventPrompt, policyNoticeText], away: [awayEventPrompt, awayNoticeText],
  schedule: [scheduleEventPrompt, scheduleNoticeText], model: [modelEventPrompt, modelNoticeText], web: [webEventPrompt, webNoticeText],
  clone: [cloneEventPrompt, cloneNoticeText], project: [projectEventPrompt, projectNoticeText], workspace: [workspaceEventPrompt, workspaceNoticeText],
  actions: [actionsEventPrompt, actionsNoticeText], mcp: [mcpEventPrompt, mcpNoticeText], proxy: [proxyEventPrompt, proxyNoticeText],
  environment: [envEventPrompt, envNoticeText], 'script-approval': [scriptEventPrompt, scriptNoticeText],
});
/** The two texts of a card type. One without them throws: worded as another kind, the chat would tell the model of a
 *  change nobody made. The cards route asks before it flips a card, so a card never settles with nothing said. */
function cardEventTexts(type) {
  if (!Object.hasOwn(CARD_EVENT_TEXTS, String(type))) throw new Error(`a "${type}" card has no chat event`);
  return CARD_EVENT_TEXTS[type];
}
/** A settings card was applied, failed or declined: the chat hears of it. */
async function startCardEventTurn(threadId, block) {
  const [prompt, notice] = cardEventTexts(block.card?.type);
  const card = deepStrings(block.card, redactAskText);   // the event's text goes to the model: read as a tool's answer is
  const said = { cardId: block.id, state: block.state === 'declined' || block.state === 'failed' ? block.state : 'applied', card, result: card.result || null };
  return startEventTurn(threadId, { text: prompt(said), notice: notice(said) });
}

/** P4 (CONTRACT §4): switch the chat (when `scope` is given) and start the event turn that continues the user's message —
 *  or queue both while a reply runs (PD5/PD26). The switch, `beforeStart` (run as the turn starts) and the reservation have no I/O between them.
 *  `turnOrigin`: who the turn counts as started by (chat flow C2); nothing given reads as an event. Only the scope card
 *  passes it, with the origin of the reply that posted the card (scope.mjs scopeCardTurnOrigin). */
async function startScopeEventTurn(threadId, { scope = null, text, notice, onDeferredStart = null, beforeStart = null, turnOrigin = null }) {
  const thread = askGetThread(threadId);
  if (!thread) return null;
  const mv = await ctx.askEventPick(threadId, thread);
  const start = async () => {
    if (scope) {
      const cur = askGetThread(threadId);
      try { await ctx.switchThreadScope(threadId, scope, { divider: !sameScope(chatScopeOf(cur?.context), chatScopeOf(scope)) }); }
      catch (err) { return { ok: false, status: err.code === 'TURN_IN_FLIGHT' ? 409 : 500, error: errorResponse(err).body.error }; }
    }
    // CONTRACT §4 / U7: the pick switches the chat even when no model can continue the message.
    if (!mv) return { ok: false, status: 503, error: 'no model available' };
    beforeStart?.();
    const t = askGetThread(threadId) || thread;
    return ctx.startAskTurn({ threadId, thread: t, ctx: t.context || {}, model: mv.model, effort: mv.effort, text, synthetic: { notice, quiet: true },
      ...(turnOrigin ? { turnOrigin } : {}) });
  };
  // A caller that must know what its queued turn became (a chat answer's receipt) hears it when the drain runs it.
  return startOrDefer(threadId, start, onDeferredStart ? async () => {
    let r;
    try { r = await start(); } catch (e) { r = { ok: false, error: errText(e) }; }
    try { onDeferredStart(r); } catch { /* an observer never stops the drain */ }
    return r;
  } : start);
}

/** Follow a clone card's job to its end: flip the card to applied | failed and start the event turn.
 *  Reads the job object startCloneJob returned (it is updated in place when the clone ends). */
function followCloneCard(threadId, cardId, job, { everyMs = 500 } = {}) {
  const timer = setInterval(async () => {
    if (!job || job.state === 'running') return;
    clearInterval(timer);
    const result = job.state === 'done'
      ? { ok: true, jobId: job.id, project: job.project ? { name: job.project.name, path: job.project.path } : null }
      : { ok: false, jobId: job.id, code: job.code || 'failed', error: job.error || 'the clone failed' };
    const block = flipCard(threadId, cardId, result.ok ? { state: 'applied', card: { result } } : { state: 'failed', error: result.error, card: { result } });
    if (!block) return;
    try { await startCardEventTurn(threadId, block); }
    catch (err) { console.error(`[worca-ui] clone card event turn failed: ${err && err.message ? err.message : err}`); }
  }, everyMs);
  timer.unref?.();
}

return {
  factDeps, askChangesAction, flipCard, autoStarter, startEventTurn, startTerminalEventTurn, cardEventTexts, startCardEventTurn, startScopeEventTurn,
  followCloneCard,
};
}
