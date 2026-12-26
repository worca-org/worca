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

export function createRunSequences(ctx) {
function sequencePrStep(id) {
  try { void Promise.resolve(prAutoFinisher()?.onSequenceEnded(id)).catch(logFailure('the pull request step')); } catch (err) { logFailure('the pull request step')(err); }
}
onSequenceEvent((e) => { if (e && e.type === 'ended') sequencePrStep(e.id); });

const cardsStarting = new Set();

// Why: A done run still commits its work: with isLiveRun the sequence's one pull request would miss it.
const isLive = (id) => ctx.liveProbe({ id, pipelineId: id });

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
  const tagged = await applyTagRules({ projectDir, tags: Array.isArray(out.tags) ? out.tags : [], person: actor });
  if (tagged.error) return { error: tagged.error, status: 422, fields: { tags: tagged.error } };
  if (tagged.enforced) out.tags = tagged.tags;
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

const prepareDeps = () => ({
  checkShared,
  projectDirOf: (key) => projectDirForKey(key),
  workModeOf: async (projectDir) => workModeForStart({ projectDir }, { getProjectByPath, gitAvailable }),
  currentBranch: (projectDir) => currentBranch(projectDir),
  branchExists: async (projectDir, ref) => {
    if (await isValidSourceRef(projectDir, ref)) return true;
    if (!isSafeBranchName(ref)) return false;
    const r = await resolveSourceRef(projectDir, ref, { remote: effectiveSyncSettings(projectKey(projectDir)).remote });
    return !!(r && r.ok && r.remoteOnly);
  },
  readWorkflow: (id) => readRunTemplate(id),
  runnableRefusal: async (id) => { try { await assertRunnableWorkflow(id); return null; } catch (err) { return { error: errText(err), code: err && err.code }; } },
  scopePrOpen: async (projectDir) => (await scopePrSetting({ projectDir })).open.value,
  leavesPlans: async (template) => catalogPlanning().leaves(template),
});

const growDeps = () => ({
  readPlanIndex: (runId) => readPlanIndex(runId),
  readWorkflow: prepareDeps().readWorkflow,
  runnableRefusal: prepareDeps().runnableRefusal,
  leavesPlans: prepareDeps().leavesPlans,
  changed: (event, action) => ctx.emitChanged(event, action),
  tick: () => ctx.schedulerTick(),
});

function sequenceRunKnown(entry, pipelineId) {
  try {
    if (!entry || !entry.ticketId) return;
    const known = noteMemberPipeline(entry.ticketId, pipelineId);
    if (!known) return;
    ctx.emitChanged('run-groups-changed', 'updated');
    if (known.askThreadId) linkMemberRun(known.askThreadId, entry, pipelineId);
  } catch {}
}

function linkMemberRun(threadId, entry, pipelineId) {
  if (!getThread(threadId)) return;
  try { linkRun(threadId, { runId: entry.id, cardId: null, pipelineId, status: 'running', phase: null, origin: 'sequence' }); } catch {}
  if (entry.orch) ctx.attachAskFollower(entry.orch, { threadId, runId: entry.id, cardId: null });
}
const refusalOf = (r) => (r.status ? { status: r.status, body: { error: r.error, ...(r.code ? { code: r.code } : {}), ...(r.fields ? { fields: r.fields } : {}) } }
  : { status: 400, body: { error: r.error } });
const isAskId = (v) => typeof v === 'string' && ASK_ID_RE.test(v);

async function startSequenceFromCard({ threadId, cardId, actor = null, actorSource = null, sourceBranch = null, syncBeforeStart = null } = {}) {
  const bad = (error) => ({ status: 400, body: { error } });
  if (ctx.DRAIN.on) return { status: 503, body: ctx.DRAIN_REFUSAL };
  if (!isAskId(threadId) || !isAskId(cardId)) return bad('invalid askThreadId or askCardId');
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
  cardsStarting.add(key);
  try {
    if (!cardBranch && picked === null) {
      const asked = { projectDir: card.projectDir };
      const refused = await chatCardBranchGate(asked, { resolveRef: fixedBranchRef });
      if (refused) return { status: 400, body: refused };
      picked = asked.sourceBranch ?? null;
    }
    const r = await prepareRunSequence(sequenceInputFromCard(card, { threadId, cardId, actor, actorSource, sourceBranch: picked, syncBeforeStart }), prepareDeps());
    if (!r.ok) return refusalOf(r);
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

function createPreparedSequence(prepared, create = createRunSequence) {
  try { return create(prepared); } catch (err) {
    try { removeSequenceFiles(prepared.id); } catch (rmErr) { logFailure('removing the staged folder')(rmErr); }
    throw err;
  }
}

async function tickAfter(what, { tick = ctx.schedulerTick, note = null } = {}) {
  try { await tick(); if (note) await note(); } catch (err) { logFailure(`the scheduler tick after ${what}`)(err); }
}

async function announceCreated({ tick = ctx.schedulerTick } = {}) {
  ctx.emitChanged('run-groups-changed', 'created');
  ctx.emitChanged('schedules-changed', 'created');
  await tickAfter('a create', { tick });
}

let swept = false;
const logFailure = (what) => (err) => console.error(`[worca-ui] run sequences: ${what} failed: ${err && err.message ? err.message : err}`);

function noteSequenceTick(_out) {
  try { if (reconcileMemberPipelines() > 0) ctx.emitChanged('run-groups-changed', 'updated'); } catch {}
  if (!swept) { swept = true; try { sweepCanceledSequenceFiles(); } catch (err) { logFailure('the canceled folders\' sweep')(err); } }
  void noteSequenceStatesNow().catch(logFailure('reading the states'));
}

async function noteSequenceStatesNow() {
  try { await growSequences({ isLive, deps: growDeps() }); } catch (err) { logFailure('growing the sequences')(err); }
  return noteSequenceStates({ isLive, tell: tellSequenceStop });
}

async function tellSequenceStop(view, stop) {
  const grown = isGrowStop(stop);
  const planning = !grown && (view.members || []).some((m) => m.plans && m.position === stop.position);
  const text = grown ? growStopText(view) : '';
  // Why: A failed read must not throw: a stop is told only once, so this one would never be told.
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

function sequenceTicketRefused(ticketId) {
  return !!sequenceOfTicket(ticketId);
}

return {
  sequencePrStep, isLive, prepareDeps, growDeps, sequenceRunKnown, refusalOf, isAskId, startSequenceFromCard, createPreparedSequence, tickAfter,
  announceCreated, noteSequenceTick, noteSequenceStatesNow, tellSequenceStop, sequenceNoticeSkip, sequenceTicketRefused,
};
}
