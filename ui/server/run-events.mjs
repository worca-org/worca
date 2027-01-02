import {
  appendMessage as askAppendMessage, findRunLinksByPipeline as askFindRunLinksByPipeline,
  findRunQuestionCards as askFindRunQuestionCards, getMessage as askGetMessage, getRunLink as askGetRunLink,
  getThread as askGetThread, newAskId,
} from '../../src/core/ask/store.mjs';
import {
  RUN_QUESTION_TYPE, questionOutcome, runQuestionHeading, runQuestionsAsCards, runStepLabel, youAnsweredText,
} from '../../src/shared/run-question.mjs';
import {
  RUN_EVENT_LIMITS, RUN_EVENT_SLOT_WAIT_MS, runEventNotice, runEventText, wakeKey,
} from '../../src/core/ask/run-events.mjs';
import { awayAnswersQuestion } from '../../src/core/ask/away-deps.mjs';
import { deepStrings } from '../../src/core/ask/mask-guard.mjs';
import { redactProse } from '../../src/core/ask/redact.mjs';
import { chatScopeOf, withChatScope } from '../../src/core/ask/scope.mjs';
import { ASK_LIMITS } from '../../src/core/ask/limits.mjs';
import { conversationForThread } from '../../src/core/chat/conversations.mjs';
import { budgetStatus } from '../../src/core/cost-budget.mjs';
import { chatPrefs } from '../../src/core/settings.mjs';
import { listRunArtifacts } from '../../src/core/runs/artifact-index.mjs';
import { readPipelineStateById } from '../../src/core/runs/run-lookup.mjs';
import { readPrState } from '../../src/core/runs/run-record.mjs';
import { readRunResultsById } from '../../src/core/runs/run-state.mjs';
import { changedFileCount } from '../../src/core/workspace-prs.mjs';
import { PLAN_INDEX_FILE, openPlansOf, readPlanIndex } from '../../src/core/plan-index.mjs';
import { onSequenceEvent, readRunSequence } from '../../src/core/run-sequences.mjs';
import { buildMembersOf, growStopText, isGrowStop } from '../../src/shared/run-sequence-words.mjs';
import { stopperOf } from '../../src/core/ask/follow.mjs';
import { markIfRunFromOutside } from '../../src/core/ask/outside-runs.mjs';

export const _testing = { seen: null, now: () => Date.now(), start: null };

export function createRunEvents(ctx) {
function carded(link) {
  return !!link && !link.quiet && runQuestionsAsCards({ origin: link.origin });
}

function runFollowerEvent(link, event, orch) {
  _testing.seen?.(link, event);
  if (!event) return;
  if (event.kind === 'asked' && carded(link)) {
    postQuestionCard(link.threadId, questionCardOf(link, event.question || {}, orch));
    const ev = askedEvent(link, event.question || {}, orch);
    setImmediate(() => { startRunEventTurn(link.threadId, ev, { origin: link.origin }).catch(() => {}); });
  } else if (event.kind === 'ended' && link.origin === 'card') {
    startRunEventTurn(link.threadId, endedEvent(link, event, orch), { origin: 'card' }).catch(() => {});
  }
}

function snapshotOf(orch) {
  try { return (orch && typeof orch.getState === 'function' && orch.getState()) || {}; } catch { return {}; }
}

function runIdentity({ threadId, runId }, snap) {
  const pipelineId = (typeof snap.id === 'string' && snap.id) || askGetRunLink(threadId, runId)?.pipelineId || runId;
  return { pipelineId, runId, title: typeof snap.title === 'string' ? snap.title : '' };
}

function askedEvent(link, q, orch) {
  const snap = snapshotOf(orch);
  const step = runStepLabel(snap.stepper, q.nodeId, typeof q.agent === 'string' ? q.agent : '');
  const heading = runQuestionHeading(q, step);
  const asked = (Array.isArray(q.questions) ? q.questions : []).map((x) => (x && typeof x.question === 'string' ? x.question : '')).filter(Boolean);
  const lines = asked.length ? asked : [q.kind === 'form' && q.title ? String(q.title) : heading];
  return { kind: 'asked', ...runIdentity(link, snap), question: { id: String(q.id ?? ''), kind: typeof q.kind === 'string' ? q.kind : 'question', heading, lines } };
}

function endedEvent(link, event, orch) {
  return { kind: 'ended', ...runIdentity(link, snapshotOf(orch)), status: event.status, by: event.by,
    ...(typeof event.message === 'string' ? { message: event.message } : {}) };
}

const HOUR_MS = 3_600_000;
const waiting = new Map();
const slots = [];
const starts = new Map();
let draining = false;

const ownerKey = (event) => (event.sequenceId ? `seq:${event.sequenceId}` : `run:${event.pipelineId}`);
const recent = (k) => {
  const r = (starts.get(k) || []).filter((t) => _testing.now() - t < HOUR_MS);
  if (!r.length) starts.delete(k);
  return r;
};

function overRate(threadId, event) {
  return recent(ownerKey(event)).length >= RUN_EVENT_LIMITS.perRunPerHour || recent(`chat:${threadId}`).length >= RUN_EVENT_LIMITS.perChatPerHour;
}

function noteStart(threadId, event) {
  for (const k of [ownerKey(event), `chat:${threadId}`]) starts.set(k, [...recent(k), _testing.now()]);
}

function gateOf(threadId, event, origin) {
  if (chatPrefs().replyToRuns === false) return 'setting';
  if (origin !== 'card' && origin !== 'sequence') return 'origin';
  if (budgetStatus().blocked) return 'budget';
  const thread = askGetThread(threadId);
  if (!thread || thread.archivedAt) return 'archived';
  if (conversationForThread(threadId)) return 'channel';
  if (event.kind === 'asked') {
    if (event.question && event.question.kind === 'recovery') return 'recovery';
    const entry = ctx.liveRunEntry(event.runId) || ctx.liveRunEntry(event.pipelineId);
    if (entry && awayAnswersQuestion(entry)) return 'away';
  } else if (event.kind === 'ended') {
    if (origin === 'sequence') return 'member';
    if (event.status === 'stopped' && event.by === 'person') return 'person';
  } else if (event.kind === 'sequence-stopped') {
    if (event.reason === 'stopped' && event.by === 'person') return 'person';
  } else if (event.kind === 'sequence-planned') {
    if ((readRunSequence(event.sequenceId)?.state ?? 'canceled') === 'canceled') return 'canceled';
  } else if (event.kind === 'sequence-ended') {
    if (readRunSequence(event.sequenceId)?.state !== 'done') return 'canceled';
  }
  if (overRate(threadId, event)) return 'rate';
  return null;
}

function failed(threadId, error) {
  ctx.postAskSystemNotice(threadId, `Chat could not reply to an event: ${error || 'unknown error'}`);
  return { skipped: true };
}

function defer(threadId, starter) {
  const deferred = ctx.askDeferred;
  if (!deferred.has(threadId)) deferred.set(threadId, []);
  deferred.get(threadId).push(starter);
}

function park(key, w, { front = false } = {}) {
  if (waiting.has(key) && waiting.get(key) !== w) return;
  waiting.set(key, w);
  if (w.since == null) w.since = _testing.now();
  if (!slots.some((x) => x.w === w)) slots[front ? 'unshift' : 'push']({ key, w });
}

async function startRunEventTurn(threadId, event, { origin } = {}) {
  try {
    const why = gateOf(threadId, event, origin);
    if (why) {
      if (why === 'rate') console.warn(`[worca-ui] chat ${threadId}: a run event did not wake it (at most ${RUN_EVENT_LIMITS.perRunPerHour} replies per run and ${RUN_EVENT_LIMITS.perChatPerHour} per chat an hour)`);
      return { skipped: why };
    }
    const key = wakeKey(threadId, event);
    const held = waiting.get(key);
    if (held) { held.event = event; return { coalesced: true }; }
    const w = { threadId, origin, event, since: null };
    waiting.set(key, w);
    const starter = starterOf(key, w);
    if (ctx.askInFlight(threadId)) { defer(threadId, starter); return { deferred: true }; }
    return await starter();
  } catch (e) {
    try { return failed(threadId, e && e.message ? e.message : String(e)); } catch { return { skipped: true }; }
  }
}

const starterOf = (key, w) => async () => {
  const r = await runStarter(key, w);
  if (r.full) park(key, w);
  return r;
};

function redefer(key, w) {
  if (waiting.has(key) && waiting.get(key) !== w) return { skipped: true };
  waiting.set(key, w);
  defer(w.threadId, starterOf(key, w));
  return { ok: true, deferred: true };
}

function questionOpen(event) {
  const open = (ctx.liveRunEntry(event.runId) || ctx.liveRunEntry(event.pipelineId))?.pendingQuestion;
  return !!open && String(open.id ?? '') === String(event.question?.id ?? '');
}

async function runStarter(key, w) {
  const { threadId, origin } = w;
  try {
    if (waiting.get(key) === w) waiting.delete(key);
    const { event } = w;
    if (gateOf(threadId, event, origin)) return { skipped: true };
    if (event.kind === 'asked' && !questionOpen(event)) return { skipped: true };
    const thread = askGetThread(threadId);
    if (!thread) return { skipped: true };
    const engine = ctx.askChatEngineGate(threadId, thread);
    if (engine) return failed(threadId, engine.error);
    const mv = await ctx.askEventPick(threadId, thread);
    if (!mv) return failed(threadId, 'no model available');
    const { model } = mv;
    const credential = ctx.askSharedOwner(thread) ? await ctx.askCredentialGate(ctx.chatActorReq(thread.createdBy), model) : null;
    if (credential) return failed(threadId, credential.error);
    const facts = event.kind === 'ended' ? await endFacts(event.pipelineId) : {};
    if (gateOf(threadId, event, origin)) return { skipped: true };
    if (event.kind === 'asked' && !questionOpen(event)) return { skipped: true };
    if (ctx.askInFlight(threadId)) return redefer(key, w);
    const t = askGetThread(threadId) || thread;
    const timeZone = t.context && typeof t.context.timeZone === 'string' ? t.context.timeZone : null;
    const pageCtx = withChatScope(timeZone ? { timeZone } : {}, chatScopeOf(t.context));
    const start = _testing.start || ctx.startAskTurn;
    if (typeof event.pipelineId === 'string') markIfRunFromOutside(threadId, event.pipelineId);
    const r = await start({ threadId, thread: t, ctx: pageCtx, model, effort: mv.effort, text: runEventText(event, facts),
      synthetic: { notice: runEventNotice(event), quiet: true, event: 'run' }, turnOrigin: 'run-event', limitsCap: RUN_EVENT_LIMITS, noMcp: true });
    if (r && r.ok) {
      onReplyEnd(threadId, r);
      noteStart(threadId, event);
      return { ok: true, assistantMessageId: r.assistantMessageId };
    }
    if (r && r.status === 429) return { skipped: true, full: true };
    if (r && r.status === 409 && r.error === 'turn in flight') return redefer(key, w);
    if (r && (r.status === 403 || r.status === 409)) return { skipped: true };
    return failed(threadId, r && r.error);
  } catch (e) {
    try { return failed(threadId, e && e.message ? e.message : String(e)); } catch { return { skipped: true }; }
  }
}

function onReplyEnd(threadId, r) {
  const turn = r.job && r.job.turn;
  if (!turn || typeof turn.once !== 'function') return;
  turn.once('done', () => {
    try {
      const message = askGetMessage(r.assistantMessageId);
      if (message && typeof message.text === 'string' && message.text.trim()) ctx.broadcast({ type: 'ask-message', threadId, message, unread: true });
    } catch {}
  });
}

async function planFacts(pipelineId) {
  try {
    const index = await readPlanIndex(pipelineId);
    if (index.ok) return { openPlans: openPlansOf(index).map((p) => p.title), assumed: index.sweep.assumed.map((n) => n.what) };
  } catch {}
  return { openPlans: [], assumed: [] };
}

async function endFacts(pipelineId) {
  let rows = [];
  try { rows = await listRunArtifacts(pipelineId, { browsableOnly: true }); } catch { rows = []; }
  const newest = [...(Array.isArray(rows) ? rows : [])].reverse();
  const result = newest.find((a) => a && a.kind === 'result');
  const resultFile = result ? result.relPath : null;
  const { openPlans, assumed } = resultFile === PLAN_INDEX_FILE ? await planFacts(pipelineId) : { openPlans: [], assumed: [] };
  let pr = null;
  try {
    const stored = readPrState(pipelineId);
    if (stored && stored.url) pr = { url: stored.url, state: stored.state };
  } catch { pr = null; }
  let change = null;
  try {
    const results = await readRunResultsById(pipelineId);
    const summary = results && results.summary && typeof results.summary === 'object' ? results.summary : null;
    if (summary) change = { added: summary.linesAdded, removed: summary.linesRemoved, files: changedFileCount(summary) };
  } catch { change = null; }
  return { resultFile, planIndex: resultFile === PLAN_INDEX_FILE, openPlans, assumed, widgets: true,
    files: newest.map((a) => ({ relPath: a.relPath, kind: a.kind })), more: 0, pr, change };
}

function runEventsSlotFreed() {
  if (draining || !slots.length) return;
  draining = true;
  (async () => {
    while (slots.length) {
      const s = slots.shift();
      if (_testing.now() - s.w.since > RUN_EVENT_SLOT_WAIT_MS) {
        if (waiting.get(s.key) === s.w) waiting.delete(s.key);
        failed(s.w.threadId, `at most ${ASK_LIMITS.turnsGlobal} turns may run at once`);
        continue;
      }
      if (ctx.askInFlight(s.w.threadId)) {
        defer(s.w.threadId, starterOf(s.key, s.w));
        continue;
      }
      const r = await runStarter(s.key, s.w);
      if (r.full) { park(s.key, s.w, { front: true }); break; }
    }
  })().catch(() => {}).finally(() => { draining = false; });
}

let listening = null;

function startRunEventListeners() {
  if (listening) return listening;
  const off = onSequenceEvent((evt) => {
    if (!evt) return;
    if (evt.type === 'stopped') wakeSequenceStop(evt).catch(() => {});
    else if (evt.type === 'grown') wakeSequencePlanned(evt).catch(() => {});
    else if (evt.type === 'ended') wakeSequenceEnd(evt).catch(() => {});
  });
  const dispose = () => { off(); if (listening === dispose) listening = null; };
  listening = dispose;
  return dispose;
}

function memberStopper(run) {
  const live = run ? ctx.liveRunEntry(run) : null;
  if (live?.orch?.state?.reviewStop) return 'worca';
  const by = live?.orch?.state?.lastAction?.by ?? live?.lastAction?.by;
  if (by != null) return stopperOf(by);
  let stored = null;
  try { stored = run ? readPipelineStateById(run) : null; } catch { stored = null; }
  if (stored?.reviewStop) return 'worca';
  return stopperOf(stored?.lastAction?.by);
}

async function wakeSequenceStop(evt) {
  try {
    if (!evt || !evt.threadId) return null;
    const view = readRunSequence(evt.id);
    if (!view) return null;
    const member = view.members.find((m) => m.position === evt.position) || null;
    const own = view.stop && view.stop.position === evt.position ? view.stop : null;
    const memberTitle = own ? own.title : (member ? member.title : '');
    const waiting = own ? own.waiting : view.members.filter((m) => m.position > evt.position && m.state === 'waiting').length;
    const by = evt.reason === 'stopped' ? memberStopper(member && member.run) : 'worca';
    const grown = isGrowStop({ reason: evt.reason });
    const planning = !!(member && member.plans);
    const assumed = evt.reason === 'open-plans' && member?.run ? (await planFacts(member.run)).assumed : [];
    const position = view.grow ? Math.max(evt.position - 1, 0) : evt.position;
    return await startRunEventTurn(evt.threadId, { kind: 'sequence-stopped', sequenceId: view.id, title: view.title, position,
      total: view.total, memberTitle, reason: evt.reason, waiting, by,
      ...(own && own.reviewReason ? { reviewReason: own.reviewReason } : {}),
      ...(planning ? { planning: true } : {}), ...(grown ? { grow: true, text: growStopText(view), assumed } : {}) }, { origin: 'sequence' });
  } catch { return { skipped: true }; }
}

async function wakeSequencePlanned(evt) {
  try {
    const view = evt.threadId ? readRunSequence(evt.id) : null;
    if (!view) return null;
    return await startRunEventTurn(evt.threadId, { kind: 'sequence-planned', sequenceId: view.id, title: view.title, assumed: evt.assumed }, { origin: 'sequence' });
  } catch { return { skipped: true }; }
}

async function wakeSequenceEnd(evt) {
  try {
    if (!evt || !evt.threadId) return null;
    const view = readRunSequence(evt.id);
    if (!view) return null;
    const builds = buildMembersOf(view);
    const count = (state) => builds.filter((m) => m.state === state).length;
    return await startRunEventTurn(evt.threadId, { kind: 'sequence-ended', sequenceId: view.id, title: view.title, total: builds.length,
      done: count('done'), skipped: count('skipped') }, { origin: 'sequence' });
  } catch { return { skipped: true }; }
}

function questionCardOf({ threadId, runId }, q, orch) {
  const snap = snapshotOf(orch);
  const step = runStepLabel(snap.stepper, q.nodeId, typeof q.agent === 'string' ? q.agent : '');
  const run = (typeof snap.id === 'string' && snap.id) || askGetRunLink(threadId, runId)?.pipelineId || null;
  return { type: RUN_QUESTION_TYPE, run, runId, questionId: String(q.id ?? ''), step,
    questionKind: typeof q.kind === 'string' ? q.kind : 'question', summary: runQuestionHeading(q, step) };
}

function postOpenQuestion(link, orch) {
  try {
    if (!carded(link)) return;
    const q = ctx.liveRunEntry(link.runId)?.pendingQuestion;
    if (!q) return;
    const card = questionCardOf(link, q, orch);
    if (!card.run) return;
    if (askFindRunQuestionCards(card.run, card.questionId).some((c) => c.threadId === link.threadId && c.block.state === 'proposed')) return;
    postQuestionCard(link.threadId, card);
  } catch {}
}

function postQuestionCard(threadId, card) {
  try {
    const message = askAppendMessage(threadId, { role: 'assistant', text: '', status: 'done',
      blocks: [{ kind: 'card', id: newAskId('card'), state: 'proposed', card }] });
    ctx.broadcast({ type: 'ask-message', threadId, message, unread: true });
  } catch {}
}

function runQuestionResolved(entry, pq, { reason, by = null, payload = null } = {}) {
  try {
    const pipelineId = entry && entry.pipelineId;
    if (!pipelineId || !pq) return;
    const threads = new Set(askFindRunLinksByPipeline(pipelineId)
      .filter((l) => runQuestionsAsCards({ origin: l.origin })).map((l) => l.threadId));
    if (!threads.size) return;
    for (const { threadId, block } of askFindRunQuestionCards(pipelineId, pq.id)) {
      if (!threads.has(threadId) || block.state !== 'proposed') continue;
      try {
        const thread = askGetThread(threadId);
        if (!thread) continue;
        const mine = reason === 'answered' && (!ctx.askSharedOwner(thread) || by === thread.createdBy);
        const out = questionOutcome(reason, { mine });
        ctx.flipCard(threadId, block.id, { state: out.state, card: out.state === 'answered' ? { by: out.by } : { reason: out.reason } });
        if (out.by === 'you') {
          const text = youAnsweredText(deepStrings(pq, redactProse), deepStrings(payload, redactProse), block.card.step || '');
          const message = askAppendMessage(threadId, { role: 'system', text: `You answered: ${text}`,
            blocks: [{ kind: 'notice', lead: 'You answered', text }] });
          ctx.broadcast({ type: 'ask-message', threadId, message });
        }
      } catch {}
    }
  } catch {}
}

return {
  carded, runFollowerEvent, startRunEventTurn, runEventsSlotFreed, startRunEventListeners, wakeSequenceStop, wakeSequencePlanned, wakeSequenceEnd,
  postOpenQuestion,
  runQuestionResolved,
};
}
