// ui/routes/runs/run-sequences.mjs — feature "runs" (docs/run-sequences.md): runs in a row. The API's door and the card's
// door of POST /api/run-sequences, GET /api/run-sequences/:id, and the answers to a stop (POST
// /api/run-sequences/:id/retry|skip|cancel, and /build, Build anyway, for a growth stop held for open plans). Cancel the
// rest also tells the PR finisher. What a sequence does on the server is in ui/server/run-sequences.mjs.
import { getThread, listMessages } from '../../../src/core/ask/store.mjs';
import { actorOf, resolveIdentity } from '../../../src/core/identity.mjs';
import { resolveNotifications } from '../../../src/core/notifications.mjs';
import {
  prepareRunSequence, readRunSequence, SEQUENCE_ID_RE, buildAnyway, cancelRest as cancelSequenceRest, retryMember, sequenceFacts, skipMember, stopOf,
  SEQUENCE_REFUSALS,
} from '../../../src/core/run-sequences.mjs';
import { ResumeError } from '../../../src/core/run-resume.mjs';
import { badRequest, sendError } from '../http.mjs';

/** The API door's body keys (C4); the run settings every member shares are the flat ones after `members`. */
const DOOR_KEYS = new Set(['title', 'projectKey', 'sourceBranch', 'pr', 'workflowId', 'members', 'plansFirst',
  'guardrailsId', 'engine', 'execEnv', 'tags', 'labels', 'nightMode', 'mock', 'overlay']);
const SHARED_KEYS = ['guardrailsId', 'engine', 'execEnv', 'tags', 'labels', 'nightMode', 'mock', 'overlay'];
/** The card's door body (C4): everything else is read from the stored card. */
const CARD_DOOR_KEYS = new Set(['askThreadId', 'askCardId', 'sourceBranch', 'syncBeforeStart']);

/** A prepare refusal: 400, or the status (and code, and fields) its check named. */
const refuse = (ctx, res, r) => { const a = ctx.runSequences.refusalOf(r); return res.status(a.status).json(a.body); };
const cardDoor = (b) => Object.hasOwn(b, 'askThreadId') || Object.hasOwn(b, 'askCardId');

/**
 * The card's door (C4, 04-2): `{ askThreadId, askCardId, sourceBranch?, syncBeforeStart? }` starts the sequence a stored
 * `run-sequence` card proposes, under "Chat runs: source branch" (D19), and flips the card to `started` with
 * `sequenceId`. `sourceBranch` is the branch the person picked on the card; `syncBeforeStart` comes with one picked
 * under Remote. The route checks the body's shape; startSequenceFromCard does the rest, as the person who pressed.
 */
async function startFromCard(ctx, req, res, b) {
  for (const k of Object.keys(b)) if (!CARD_DOOR_KEYS.has(k)) return badRequest(res, `unknown field "${k}"`);
  if (!Object.hasOwn(b, 'askThreadId') || !Object.hasOwn(b, 'askCardId')) return badRequest(res, 'askThreadId and askCardId must be provided together');
  const { askThreadId: threadId, askCardId: cardId } = b;
  if (!ctx.runSequences.isAskId(threadId) || !ctx.runSequences.isAskId(cardId)) return badRequest(res, 'invalid askThreadId or askCardId');   // Δ1, before any read
  if (b.syncBeforeStart !== undefined && b.syncBeforeStart !== null && typeof b.syncBeforeStart !== 'boolean') return badRequest(res, 'syncBeforeStart must be true or false');
  const who = resolveIdentity(req);
  const a = await ctx.runSequences.startSequenceFromCard({ threadId, cardId, actor: who.name, actorSource: who.source, sourceBranch: b.sourceBranch, syncBeforeStart: b.syncBeforeStart });
  res.status(a.status).json(a.body);
}

/** After a create, either door: the lists hear it, then the scheduler ticks, so member 1 starts by the next tick (Δ2:
 *  a tick already running answers null and the member waits for the next). A created sequence answers 201 even when
 *  that tick throws (M6). */
export async function created(ctx, res, made, { tick = ctx.schedulerTick } = {}) {
  await ctx.runSequences.announceCreated({ tick });
  res.status(201).json({ id: made.id });
}

/** Sequences between a verb's first read and its answer: a second press meets it. */
const sequencesBusy = new Set();
const VERB_KEYS = new Set(['askThreadId', 'askCardId']);

/** Every proposed `sequence-stop` card of sequence `id` in a chat. */
function openStopCards(threadId, id) {
  if (!threadId || !getThread(threadId)) return [];
  return listMessages(threadId).flatMap((m) => (m.blocks || []).filter((b) => b && b.kind === 'card' && b.state === 'proposed'
    && b.card && b.card.type === 'sequence-stop' && b.card.sequenceId === id));
}
const answerCard = (ctx, threadId, cardId, verb) => ctx.flipCard(threadId, cardId, { state: 'applied', card: { result: { verb, at: new Date().toISOString() } } });

/** C8: Retry, Skip and Cancel the rest — the group page posts `{}`, the stop card `{ askThreadId, askCardId }` — and, for a
 *  growth stop held for open plans, Build anyway (`build`, C15). */
async function answerStop(ctx, req, res, verb) {
  const id = String(req.params.id);
  if (!SEQUENCE_ID_RE.test(id) || !readRunSequence(id)) return res.status(404).json({ error: `No run sequence ${id}.` });
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  for (const k of Object.keys(b)) if (!VERB_KEYS.has(k)) return badRequest(res, `unknown field "${k}"`);
  const named = Object.hasOwn(b, 'askThreadId') || Object.hasOwn(b, 'askCardId');
  if (named && (!Object.hasOwn(b, 'askThreadId') || !Object.hasOwn(b, 'askCardId'))) return badRequest(res, 'askThreadId and askCardId must be provided together');
  if (named && (!ctx.runSequences.isAskId(b.askThreadId) || !ctx.runSequences.isAskId(b.askCardId))) return badRequest(res, 'invalid askThreadId or askCardId');
  if (sequencesBusy.has(id)) return res.status(409).json({ error: 'This run sequence is busy. Try again in a moment.' });
  sequencesBusy.add(id);
  try {
    const f = sequenceFacts(id, { isLive: ctx.runSequences.isLive });
    const stop = f ? stopOf(f.members, { grow: f.grow }) : null;
    const actor = actorOf(req);
    const r = verb === 'retry' ? await retryMember(id, { actor, isLive: ctx.runSequences.isLive, deps: ctx.runSequences.growDeps(), resume: (pipelineId) => ctx.resumeRun(pipelineId, { by: actor }) })
      : verb === 'skip' ? skipMember(id, { actor, isLive: ctx.runSequences.isLive })
        : verb === 'build' ? await buildAnyway(id, { isLive: ctx.runSequences.isLive, deps: ctx.runSequences.growDeps() }) : cancelSequenceRest(id, { actor });
    const threadId = f && f.seq.ask_thread_id;
    if (!r.ok) {
      if (named && r.error === SEQUENCE_REFUSALS.notStopped && openStopCards(b.askThreadId, id).some((c) => c.id === b.askCardId)) {
        answerCard(ctx, b.askThreadId, b.askCardId, 'none');
      }
      return res.status(409).json({ error: r.error });
    }
    if (stop && stop.ticketId) resolveNotifications({ ticketId: stop.ticketId, kinds: ['sequence_stopped'] });
    if (verb === 'cancel') ctx.runSequences.sequencePrStep(id);   // Δ3: a done member waiting for the one PR learns it never opens
    for (const t of new Set([threadId, named ? b.askThreadId : null].filter(Boolean))) {
      for (const c of openStopCards(t, id)) answerCard(ctx, t, c.id, verb);
    }
    ctx.emitChanged('run-groups-changed', verb);
    ctx.emitChanged('schedules-changed', verb);
    ctx.emitChanged('notifications-changed');
    await ctx.runSequences.tickAfter(verb, { note: ctx.runSequences.noteSequenceStatesNow });   // the verb is applied: a failed tick never answers 500
    res.json({ ok: true, view: readRunSequence(id, { live: ctx.liveAskOf, isLive: ctx.runSequences.isLive }) });
  } catch (err) {
    if (err instanceof ResumeError) return res.status(err.status).json(err.body);
    sendError(res, err);
  } finally { sequencesBusy.delete(id); }
}

export function register(app, ctx) {
app.post('/api/run-sequences', async (req, res) => {
  if (ctx.DRAIN.on) return res.status(503).json(ctx.DRAIN_REFUSAL);
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  if (cardDoor(b)) return await startFromCard(ctx, req, res, b);
  for (const k of Object.keys(b)) if (!DOOR_KEYS.has(k)) return badRequest(res, `unknown field "${k}"`);
  const shared = Object.fromEntries(SHARED_KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
  const who = resolveIdentity(req);
  const r = await prepareRunSequence({ title: b.title, projectKey: b.projectKey, sourceBranch: b.sourceBranch, pr: b.pr,
    workflowId: b.workflowId, shared, members: b.members, plansFirst: b.plansFirst, actor: who.name, actorSource: who.source }, ctx.runSequences.prepareDeps());
  if (!r.ok) return refuse(ctx, res, r);
  await created(ctx, res, ctx.runSequences.createPreparedSequence(r.prepared));
});

app.get('/api/run-sequences/:id', (req, res) => {
  const id = String(req.params.id);
  const view = SEQUENCE_ID_RE.test(id) ? readRunSequence(id, { live: ctx.liveAskOf, isLive: ctx.runSequences.isLive }) : null;
  if (!view) return res.status(404).json({ error: `No run sequence ${id}.` });
  res.json(view);
});

app.post('/api/run-sequences/:id/retry', (req, res) => answerStop(ctx, req, res, 'retry'));
app.post('/api/run-sequences/:id/skip', (req, res) => answerStop(ctx, req, res, 'skip'));
app.post('/api/run-sequences/:id/cancel', (req, res) => answerStop(ctx, req, res, 'cancel'));
app.post('/api/run-sequences/:id/build', (req, res) => answerStop(ctx, req, res, 'build'));
}
