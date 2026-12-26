import { readPrState } from '../../src/core/runs/run-record.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { flagEnabled } from '../../src/core/flags.mjs';
import {
  getThread as askGetThread, listMessages as askListMessages, findCard as askFindCard, updateCardBlock as askUpdateCardBlock,
  getAttachment as askGetAttachment, attachmentPath as askAttachmentPath, listRunLinks as askListRunLinks,
} from '../../src/core/ask/store.mjs';
import { deepStrings } from '../../src/core/ask/mask-guard.mjs';
import { redactAskText } from '../../src/core/ask/redact.mjs';
import { terminalEventPrompt, terminalNoticeText } from '../../src/core/ask/commands.mjs';
import { widgetCardFlipped } from '../../src/core/chat-widgets/holds.mjs';
import { chatScopeOf, sameScope } from '../../src/core/ask/scope.mjs';
import { runChangesCheck } from '../../src/core/run-changes.mjs';
import { readRunTags } from '../../src/core/run-tags-store.mjs';
import { readRunLabels } from '../../src/core/run-labels-store.mjs';
import { createAutoStarter, cardRequirements } from '../../src/core/ask/auto-start.mjs';
import { errorResponse } from '../routes/http.mjs';
import { cardEventTexts } from './card-kinds.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createAskEvents(ctx) {
const factDeps = { readPrState, findPipelineRowById, readRunTags, readRunLabels };
function askChangesAction(req, threadId) {
  if (!threadId) return { ok: false, notice: 'Not applied: no chat to post to' };
  let r;
  try { r = runChangesCheck(req, askListRunLinks(threadId), factDeps); }
  catch (err) { return { ok: false, notice: `Could not do that: ${err && err.message ? err.message : err}` }; }
  return r.ok ? { ok: true, block: { state: 'proposed', card: r.card } } : { ok: false, notice: `Not applied: ${r.error}` };
}

function flipCard(threadId, cardId, asked) {
  // Why: A failure can quote a tool's output: unredacted, a token in it is stored and reaches the chat model.
  const patch = asked && asked.state === 'failed' ? deepStrings(asked, redactAskText) : asked;
  const block = askUpdateCardBlock(threadId, cardId, patch);
  if (!block) return null;
  if (block.from) { const w = widgetCardFlipped(threadId, block); if (w.changed) ctx.broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); }
  const job = ctx.askInFlight(threadId);
  // Why: updateBlock replaces `card` whole: a partial patch would drop its other keys from the saved card.
  const livePatch = patch && patch.card ? { ...patch, card: block.card } : patch;
  const live = job && job.turn && job.turn.reducer ? job.turn.reducer.updateBlock(cardId, livePatch) : null;
  if (!live) {
    const found = askFindCard(threadId, cardId);
    if (found) ctx.broadcast({ type: 'ask-message', threadId, message: found.message });
  }
  return block;
}
const autoStarter = createAutoStarter({ startRun: ({ body, viewer, extrasFiles }) => ctx.invokeStartRun(body, null, { extrasFiles, viewer }),
  startSequence: (a) => ctx.runSequences.startSequenceFromCard(a), patchCard: (t, c, p) => flipCard(t, c, p), findCard: askFindCard,
  attachmentFiles: (t, ids) => { const out = []; for (const aid of ids) { const a = askGetAttachment(t, aid); const path = a && askAttachmentPath(t, aid); if (!path) return null; out.push({ id: aid, name: a.name, path }); } return out; },
  requirementsOf: (t, c) => (flagEnabled('requirements') ? cardRequirements(askListMessages(t), c) : []) });

function failedEventTurn(threadId, turn) {
  ctx.postAskSystemNotice(threadId, `Chat could not reply to an event: ${turn.error || 'unknown error'}`);
  return turn;
}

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

async function startEventTurn(threadId, { text, notice, seen = null }) {
  const thread = askGetThread(threadId);
  if (!thread) return null;
  const mv = await ctx.askEventPick(threadId, thread);
  if (!mv) return failedEventTurn(threadId, { error: 'no model available', status: 503 });
  return startOrDefer(threadId, async () => {
    if (seen?.()) return { ok: false, skipped: true };
    const t = askGetThread(threadId) || thread;
    return ctx.startAskTurn({ threadId, thread: t, ctx: t.context || {}, model: mv.model, effort: mv.effort, text, synthetic: { notice } });
  });
}

async function startTerminalEventTurn(threadId, block) {
  const said = deepStrings(block, redactAskText);
  return startEventTurn(threadId, { text: terminalEventPrompt(said), notice: terminalNoticeText(said), seen: () => ctx.askCommands.seen(`${block.sessionId}:${block.seq}`) });
}

async function startCardEventTurn(threadId, block) {
  const [prompt, notice] = cardEventTexts(block.card?.type);
  const card = deepStrings(block.card, redactAskText);
  const said = { cardId: block.id, state: block.state === 'declined' || block.state === 'failed' ? block.state : 'applied', card, result: card.result || null };
  return startEventTurn(threadId, { text: prompt(said), notice: notice(said) });
}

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
    if (!mv) return { ok: false, status: 503, error: 'no model available' };
    beforeStart?.();
    const t = askGetThread(threadId) || thread;
    return ctx.startAskTurn({ threadId, thread: t, ctx: t.context || {}, model: mv.model, effort: mv.effort, text, synthetic: { notice, quiet: true },
      ...(turnOrigin ? { turnOrigin } : {}) });
  };
  return startOrDefer(threadId, start, onDeferredStart ? async () => {
    let r;
    try { r = await start(); } catch (e) { r = { ok: false, error: errText(e) }; }
    try { onDeferredStart(r); } catch {}
    return r;
  } : start);
}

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
  factDeps, askChangesAction, flipCard, autoStarter, startEventTurn, startTerminalEventTurn, startCardEventTurn, startScopeEventTurn,
  followCloneCard,
};
}
