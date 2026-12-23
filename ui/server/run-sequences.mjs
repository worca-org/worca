// ui/server/run-sequences.mjs — runs in a row (docs/run-sequences.md): what the server does with a sequence. The checks
// and deps of a start (from the API's door or a chat's card), and the hooks the other parts call: a member's run id once
// it is known (and, for a sequence a chat started, its link to that chat), the scheduler tick's reconcile and its read of
// the sequences' states, the refusal on a member's ticket, the notifier's one-place rule, and the `ended` event handed to
// the PR finisher, which opens the one pull request (openSequencePr). Plans first: every pass of the states grows what is
// due first (run-sequence-grow.mjs). The routes are in ui/routes/runs/run-sequences.mjs.
import { ASK_ID_RE, appendMessage, findCard, getThread, linkRun, newAskId } from '../../src/core/ask/store.mjs';
import { cardEngineRefusal, cardGuardrails } from '../../src/core/ask/proposal.mjs';
import { catalogPlanning } from '../../src/core/ask/catalog.mjs';
import { conversationForThread } from '../../src/core/chat/conversations.mjs';
import { listModels } from '../../src/core/config.mjs';
import { defaultGuardrailSetId, readGuardrailSet } from '../../src/core/guardrail-store.mjs';
import { checkRunOverlay, overlayWorkflowRefusal, parseRunOverlay } from '../../src/core/run-overlay.mjs';
import { createOrchestratorFor } from '../../src/core/engine-select.mjs';
import { applyTagRules } from '../../src/core/tag-dimensions.mjs';
import { runExecEnvOpts } from '../../src/core/settings-cascade.mjs';
import { normaliseLabels } from '../../src/shared/run-labels.mjs';
import { normaliseTags } from '../../src/shared/run-tags.mjs';
import { chatCardBranchGate, fixedBranchRef } from '../../src/core/chat-source-branch-gate.mjs';
import { gitAvailable } from '../../src/core/git-available.mjs';
import { scopePrSetting } from '../../src/core/pr-auto.mjs';
import { prAutoFinisher } from '../../src/core/pr-auto-finish.mjs';
import { workModeForStart } from '../../src/core/project-kind.mjs';
import { addNotification } from '../../src/core/notifications.mjs';
import { getProjectByPath } from '../../src/core/projects.mjs';
import { sequenceInputFromCard } from '../../src/core/run-sequence-card.mjs';
import {
  createRunSequence, noteMemberPipeline, prepareRunSequence, readRunSequence, reconcileMemberPipelines, removeSequenceFiles, sequenceOfTicket,
  noteSequenceStates, onSequenceEvent, planAgainRefusal, sweepCanceledSequenceFiles,
} from '../../src/core/run-sequences.mjs';
import { growSequences } from '../../src/core/run-sequence-grow.mjs';
import { readPlanIndex } from '../../src/core/plan-index.mjs';
import { endSentence } from '../../src/shared/reviewer-stop-words.mjs';
import { growStopText, isGrowStop, sequenceStopHead, sequenceStopLine } from '../../src/shared/run-sequence-words.mjs';
import { assertRunnableWorkflow, readRunTemplate } from '../../src/core/workflows.mjs';
import { currentBranch, isValidSourceRef } from '../../src/core/worktree.mjs';
import { isSafeBranchName, resolveSourceRef } from '../../src/core/git-sync.mjs';
import { effectiveSyncSettings } from '../../src/core/project-sync.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { projectDirForKey } from '../../src/core/run-resume.mjs';
import { errText } from '../../src/shared/error-text.mjs';
import { earlyStartRefusal, runEngineOpts, storedDefaultTags } from './run-start-body.mjs';

/** One per server (`ctx.runSequences`): its names are short ones, so they are given together. */
export function createRunSequences(ctx) {
/** C11: a sequence that ended, or whose rest was canceled, is the PR finisher's (one pull request at the end). Never
 *  throws, never rejects: nothing awaits it (Δ6). */
function sequencePrStep(id) {
  try { void Promise.resolve(prAutoFinisher()?.onSequenceEnded(id)).catch(logFailure('the pull request step')); } catch (err) { logFailure('the pull request step')(err); }
}
onSequenceEvent((e) => { if (e && e.type === 'ended') sequencePrStep(e.id); });

/** Cards whose door is between its first check and its flip ("<thread>:<card>"): a second press meets it. */
const cardsStarting = new Set();

/** A member's run is alive while it runs or still commits its work (Δ1: liveProbe takes an object). */
const isLive = (id) => ctx.liveProbe({ id, pipelineId: id });

/**
 * The run settings every member shares, checked as POST /api/run checks them before it stores a schedule (M4): a fired
 * member's ticket skips the overlay and strict-tag checks, and a bad set or engine would fail every member and every
 * Retry. A card's guardrail set is resolved as a card start resolves it (D9 / R-sec-2): a Permissive the card did not
 * name moves to Normal, and every member carries that set, since a member's ticket has no card link to decide it at fire.
 * Then the start's own gates a fired ticket would meet: enforced tags (422) and, for each workflow in `workflows`
 * ({ id, overlay }), the engine gate and the exec-env preflight (409 with the handler's code).
 * Answers { shared } (cleaned) or { error, status?, code?, fields? }.
 */
async function checkShared({ shared, projectDir, workflow, workflows = [], askLink, actor = null }) {
  const out = { ...shared };
  const bad = (error) => ({ error });
  if (out.guardrailsId != null && typeof out.guardrailsId !== 'string') return bad('guardrailsId must be a string');
  let note = null;
  if (askLink) {
    const r = cardGuardrails({ askLink, cardStart: false, guardrailsId: out.guardrailsId, fallback: defaultGuardrailSetId });
    out.guardrailsId = r.guardrailsId;
    note = r.guardrailsNote;
  }
  if (typeof out.guardrailsId === 'string' && out.guardrailsId.trim()) {
    out.guardrailsId = out.guardrailsId.trim();
    if (!(await readGuardrailSet(out.guardrailsId))) return bad(`unknown guardrailsId "${out.guardrailsId}"`);
  }
  const engineShape = runEngineOpts(out, { projectDir });
  if (engineShape.error) return bad(engineShape.error);
  const refusal = cardEngineRefusal(note, engineShape.opts);
  if (refusal) return { error: refusal.error, status: 409, code: refusal.code };
  const engine = engineShape.opts.engine || 'claude';
  const execEnv = runExecEnvOpts(out, { projectDir, workMode: 'git' }, engine);
  if (execEnv.error) return bad(execEnv.error);
  if (out.overlay !== undefined && out.overlay !== null) {
    const shape = parseRunOverlay(out.overlay);
    if (shape.error) return bad(shape.error);
    const why = overlayWorkflowRefusal(workflow, { scan: false });
    if (why) return bad(why);
    const checked = checkRunOverlay(shape.overlay.nodes, { workflow, engine, wires: shape.overlay.wires, models: await listModels(projectDir) });
    if (checked.errors.length) return bad(checked.errors.join('; '));
    out.overlay = {
      ...(Object.keys(checked.nodes).length ? { nodes: checked.nodes } : {}),
      ...(Object.keys(checked.wires).length ? { wires: checked.wires } : {}),
    };
  }
  if (out.tags !== undefined) {
    const t = normaliseTags(out.tags, { strict: true, keep: storedDefaultTags(projectDir) });
    if (t.errors.length) return bad(`tags: ${t.errors[0]}`);
    out.tags = t.tags;
  }
  if (out.labels !== undefined) {
    const n = normaliseLabels(out.labels);
    if (n.errors.length) return bad(`labels: ${n.errors[0]}`);
    out.labels = n.labels;
  }
  if (out.nightMode !== undefined && typeof out.nightMode !== 'boolean') return bad('nightMode must be true or false');
  if (out.mock !== undefined && typeof out.mock !== 'boolean') return bad('mock must be true or false');
  // Enforced tags (tagRefusal's rule): a fired member's ticket is exempt at the handler, and fireTicket SKIPS a ticket
  // missing a required tag, so a sequence that lacks one is refused here, and the filled list is what every member keeps.
  const tagged = await applyTagRules({ projectDir, tags: Array.isArray(out.tags) ? out.tags : [], person: actor });
  if (tagged.error) return { error: tagged.error, status: 422, fields: { tags: tagged.error } };
  if (tagged.enforced) out.tags = tagged.tags;
  // The engine gate and the exec-env preflight (earlyStartRefusal, as POST /api/run asks them before it stores a
  // schedule), once per workflow a member runs: the handler refuses them on every fire, and on every Retry.
  for (const w of workflows) {
    const probe = await createOrchestratorFor({
      projectDir, prompt: 'probe', title: 'probe', agentsDir: ctx.AGENTS_DIR, workflowId: w.id,
      guardrailsId: out.guardrailsId || defaultGuardrailSetId(), workMode: 'git',
      claude: { mock: out.mock === true || ctx.serverMockMode(), ...engineShape.opts },
      ...(w.overlay && out.overlay ? { overlay: out.overlay } : {}),
      ...execEnv.opts,
    });
    const refused = await earlyStartRefusal(probe, engineShape.opts, null);
    if (refused) return { error: refused.error, status: 409, code: refused.code };
  }
  return { shared: out };
}

/** prepareRunSequence's deps, bound to the real project, git and workflow reads. */
const prepareDeps = () => ({
  checkShared,
  projectDirOf: (key) => projectDirForKey(key),
  workModeOf: async (projectDir) => workModeForStart({ projectDir }, { getProjectByPath, gitAvailable }),
  currentBranch: (projectDir) => currentBranch(projectDir),
  // POST /api/run's rule: a ref that resolves here, or a branch only on the project's sync remote (the harness makes the
  // local branch, _ensureLocalSource). A Fixed branch the card's gate filled passes the same way (fixedBranchRef).
  branchExists: async (projectDir, ref) => {
    if (await isValidSourceRef(projectDir, ref)) return true;
    if (!isSafeBranchName(ref)) return false;
    const r = await resolveSourceRef(projectDir, ref, { remote: effectiveSyncSettings(projectKey(projectDir)).remote });
    return !!(r && r.ok && r.remoteOnly);
  },
  // Every check reads a workflow as the run will use it (the live version under workflowTests, as the start's
  // assertRunnableWorkflow does), never the draft row (C15).
  readWorkflow: (id) => readRunTemplate(id),
  // The start's own workflow gate (assertRunnableWorkflow: archived, a disabled plugin's, an invalid graph) runs on every fire.
  runnableRefusal: async (id) => { try { await assertRunnableWorkflow(id); return null; } catch (err) { return { error: errText(err), code: err && err.code }; } },
  scopePrOpen: async (projectDir) => (await scopePrSetting({ projectDir })).open.value,
  // C15 / C16: whether a plansFirst's planning workflow leaves a plan index: the catalog's reader (workflowLeavesPlans over
  // the agent registry's ports), the one the chat's validators use.
  leavesPlans: async (template) => catalogPlanning().leaves(template),
});

/** growSequences' deps (C15): the real index reader, workflow store and workflow gate; the change events and the tick a
 *  new sequence gets (created()). */
const growDeps = () => ({
  readPlanIndex: (runId) => readPlanIndex(runId),
  readWorkflow: prepareDeps().readWorkflow,
  runnableRefusal: prepareDeps().runnableRefusal,
  leavesPlans: prepareDeps().leavesPlans,
  changed: (event, action) => ctx.emitChanged(event, action),
  tick: () => ctx.schedulerTick(),
});

/** C5: a member's ticket became a run (wireRun's first state). Never throws. A resumed run has no ticketId: the resume
 *  path moves its chat links itself. */
function sequenceRunKnown(entry, pipelineId) {
  try {
    if (!entry || !entry.ticketId) return;
    const known = noteMemberPipeline(entry.ticketId, pipelineId);
    if (!known) return;
    ctx.emitChanged('run-groups-changed', 'updated');
    if (known.askThreadId) linkMemberRun(known.askThreadId, entry, pipelineId);
  } catch { /* the tick's reconcile writes it later */ }
}

/** C7: a member's run linked to the chat that started its sequence, with no card id (D12: the follower flips its card
 *  to failed when the run fails, and one failed member must not mark the sequence card failed), and followed. The link
 *  is best-effort: linkRun is a plain INSERT, so a second link of the same run throws, and that is ignored (Δ4). */
function linkMemberRun(threadId, entry, pipelineId) {
  if (!getThread(threadId)) return;   // the chat was deleted
  try { linkRun(threadId, { runId: entry.id, cardId: null, pipelineId, status: 'running', phase: null, origin: 'sequence' }); } catch { /* linked already */ }
  if (entry.orch) ctx.attachAskFollower(entry.orch, { threadId, runId: entry.id, cardId: null });
}
/** A prepare refusal as an answer: { status, body }. */
const refusalOf = (r) => (r.status ? { status: r.status, body: { error: r.error, ...(r.code ? { code: r.code } : {}), ...(r.fields ? { fields: r.fields } : {}) } }
  : { status: 400, body: { error: r.error } });
const isAskId = (v) => typeof v === 'string' && ASK_ID_RE.test(v);

/**
 * The sequence card's door without a request (chat flow C6): what the card's door does after the body's shape check —
 * the card's type and state, the one-start lock, the branch rule, prepare, the re-check, the create, the flip (which
 * also clears `starting` and `held`, C4) and what created() does after. The branch rule: a branch picked on the card
 * (`sourceBranch`) wins over the one the card names; with neither, "Chat runs: source branch" decides. Reads no viewer:
 * `actor` is the person the start is for, `actorSource` the identity source that named them. Answers the draining 503 too, so a start made in-process cannot pass a drain. A throw stays a throw
 * (createPreparedSequence rethrows): the route answers it 500, the chat's starter reads it as a refusal.
 * → { status: 201, body: { id } } | { status: 400|409|422|503, body: { error, code?, fields?, members? } }
 */
async function startSequenceFromCard({ threadId, cardId, actor = null, actorSource = null, sourceBranch = null, syncBeforeStart = null } = {}) {
  const bad = (error) => ({ status: 400, body: { error } });
  if (ctx.DRAIN.on) return { status: 503, body: ctx.DRAIN_REFUSAL };
  if (!isAskId(threadId) || !isAskId(cardId)) return bad('invalid askThreadId or askCardId');   // Δ1, before any read
  if (!getThread(threadId)) return bad('unknown askThreadId');
  const found = findCard(threadId, cardId);
  if (!found) return bad('unknown askCardId');
  const card = found.block.card && typeof found.block.card === 'object' ? found.block.card : {};
  if (card.type !== 'run-sequence') return bad('This card does not propose a run sequence.');
  if (found.block.state !== 'proposed') return { status: 409, body: { error: `card is ${found.block.state}` } };
  const key = `${threadId}:${cardId}`;
  if (cardsStarting.has(key)) return { status: 409, body: { error: 'This card is being started.' } };
  let picked = sourceBranch === undefined || sourceBranch === null ? null : sourceBranch;
  const cardBranch = typeof card.sourceBranch === 'string' && card.sourceBranch.trim() ? card.sourceBranch : null;
  cardsStarting.add(key);   // set before the first await: a second press meets it
  try {
    if (!cardBranch && picked === null) {
      // The run card's gate (#1820): `require` refuses, a Fixed branch fills in (or refuses when it is gone).
      const asked = { projectDir: card.projectDir };
      const refused = await chatCardBranchGate(asked, { resolveRef: fixedBranchRef });
      if (refused) return { status: 400, body: refused };
      picked = asked.sourceBranch ?? null;
    }
    const r = await prepareRunSequence(sequenceInputFromCard(card, { threadId, cardId, actor, actorSource, sourceBranch: picked, syncBeforeStart }), prepareDeps());
    if (!r.ok) return refusalOf(r);
    // The card may have been started elsewhere (its own Start) during the awaits: nothing starts twice.
    const now = findCard(threadId, cardId);
    if (!now || now.block.state !== 'proposed') {
      removeSequenceFiles(r.prepared.id);
      return { status: 409, body: { error: `card is ${now ? now.block.state : 'gone'}` } };
    }
    const made = createPreparedSequence(r.prepared);
    ctx.flipCard(threadId, cardId, { state: 'started', sequenceId: made.id, starting: null, held: null });
    await announceCreated();
    return { status: 201, body: { id: made.id } };
  } finally { cardsStarting.delete(key); }
}

/** createRunSequence over a prepared sequence; when it throws, the folder prepare staged goes with it (M6: no files
 *  without a row, which the canceled-folder sweep would never find). */
function createPreparedSequence(prepared, create = createRunSequence) {
  try { return create(prepared); } catch (err) {
    try { removeSequenceFiles(prepared.id); } catch (rmErr) { logFailure('removing the staged folder')(rmErr); }
    throw err;
  }
}

/** The scheduler tick after a create or a stop's answer: the change is already made, so a failed tick is logged and the
 *  caller still answers (the timer's next tick starts what this one did not). */
async function tickAfter(what, { tick = ctx.schedulerTick, note = null } = {}) {
  try { await tick(); if (note) await note(); } catch (err) { logFailure(`the scheduler tick after ${what}`)(err); }
}

/** What follows a create, either door, before its 201: the lists hear it, then the scheduler ticks. */
async function announceCreated({ tick = ctx.schedulerTick } = {}) {
  ctx.emitChanged('run-groups-changed', 'created');
  ctx.emitChanged('schedules-changed', 'created');
  await tickAfter('a create', { tick });
}

let swept = false;   // D16: the first tick after a start sweeps the canceled sequences' folders once
const logFailure = (what) => (err) => console.error(`[worca-ui] run sequences: ${what} failed: ${err && err.message ? err.message : err}`);

/** C5: after each scheduler tick, every member whose ticket fired takes its run, and the sequences' states are read (a
 *  stop not yet told is told once, C8). Never throws. */
function noteSequenceTick(_out) {
  try { if (reconcileMemberPipelines() > 0) ctx.emitChanged('run-groups-changed', 'updated'); } catch { /* the next tick tries again */ }
  if (!swept) { swept = true; try { sweepCanceledSequenceFiles(); } catch (err) { logFailure('the canceled folders\' sweep')(err); } }
  void noteSequenceStatesNow().catch(logFailure('reading the states'));
}

/** C8: the sequences' states with the live probe and the real `tell`. Growth has its turn first (C15), so no pass reads a
 *  planning run's end before its plans could become runs; a growth that fails never keeps a stop from being told. */
async function noteSequenceStatesNow() {
  try { await growSequences({ isLive, deps: growDeps() }); } catch (err) { logFailure('growing the sequences')(err); }
  return noteSequenceStates({ isLive, tell: tellSequenceStop });
}

/**
 * C8: tell one stop — the notice in the Activity feed, then, when the sequence's chat exists and is not archived, one
 * assistant row holding a `sequence-stop` card. Answers the card's id, or null.
 */
async function tellSequenceStop(view, stop) {
  // A growth stop (C15) says its one sentence; the others say what stopped and how many runs wait.
  const grown = isGrowStop(stop);
  // An ordinary stop of a growing sequence's planning run: no Skip (nothing to build without its plans).
  const planning = !grown && (view.members || []).some((m) => m.plans && m.position === stop.position);
  const text = grown ? growStopText(view) : '';
  // A new planning run is refused while the build workflow cannot take the plans or the planning workflow can no longer
  // leave them (retryMember): the card then offers only Cancel the rest. A failed read offers Plan again; its press is
  // checked again.
  const noRetry = (grown || planning) && view.grow
    ? Boolean(await planAgainRefusal(view.id, view.grow, growDeps()).catch(() => null)) : false;
  const head = endSentence(sequenceStopHead({ title: stop.title, reason: stop.reason, reviewReason: stop.reviewReason }));
  const message = grown ? text : planning ? head : `${head} ${sequenceStopLine(stop.waiting)}`;
  addNotification({ kind: 'sequence_stopped', severity: 'problem', ticketId: stop.ticketId || null, pipelineId: stop.run || null,
    projectDir: stop.projectDir || null, title: view.title, message });
  let cardId = null;
  const thread = view.askThreadId ? getThread(view.askThreadId) : null;
  if (thread && !thread.archivedAt) {
    cardId = newAskId('card');
    const card = { type: 'sequence-stop', sequenceId: view.id, position: stop.position, title: stop.title, reason: stop.reason,
      waiting: stop.waiting, alsoSkips: stop.alsoSkips || [],
      ...(stop.reason === 'stopped' && typeof stop.reviewReason === 'string' && stop.reviewReason ? { reviewReason: stop.reviewReason } : {}), ...(grown ? { text, grow: true } : {}), ...(planning ? { planning: true } : {}), ...(noRetry ? { noRetry: true } : {}) };
    const message = appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: 'proposed', card }] });
    ctx.broadcast({ type: 'ask-message', threadId: thread.id, message, unread: true });
  }
  ctx.emitChanged('run-groups-changed', 'stopped');
  ctx.emitChanged('notifications-changed');
  return cardId;
}

/** D20: a stop notice is not sent to the destination that already gets the stop card — the channel chat the sequence's
 *  chat is bound to (or the chat that thread lives under). Never throws. */
function sequenceNoticeSkip(notification, { plugin, channelId, chatId } = {}) {
  try {
    if (!notification || notification.kind !== 'sequence_stopped') return false;
    const s = sequenceOfTicket(notification.ticketId);
    const threadId = s ? readRunSequence(s.id)?.askThreadId : null;
    const conv = threadId ? conversationForThread(threadId) : null;
    if (!conv || conv.plugin !== plugin || conv.channelId !== channelId) return false;
    const to = String(chatId);
    return String(conv.chatId) === to || (conv.parentChatId != null && String(conv.parentChatId) === to);
  } catch { return false; }
}

/** C5: a member's ticket is changed only from its sequence (Retry, Skip, Cancel the rest). */
function sequenceTicketRefused(ticketId) {
  return !!sequenceOfTicket(ticketId);
}

return {
  sequencePrStep, isLive, prepareDeps, growDeps, sequenceRunKnown, refusalOf, isAskId, startSequenceFromCard, createPreparedSequence, tickAfter,
  announceCreated, noteSequenceTick, noteSequenceStatesNow, tellSequenceStop, sequenceNoticeSkip, sequenceTicketRefused,
};
}
