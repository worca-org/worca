import { agentIdentity } from '../../../src/core/agent-user.mjs';
import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { chatModelRates } from '../../../src/core/ask/chat-price.mjs';
import { validateComposerPayload } from '../../../src/core/ask/composer-payload.mjs';
import { validateDesignPayload } from '../../../src/core/design/chat/design-payload.mjs';
import { ASK_LIMITS, askLimits as askLimitsFor } from '../../../src/core/ask/limits.mjs';
import { resolveAskMcp, validateMcpOff } from '../../../src/core/ask/mcp.mjs';
import { validateModelEffort } from '../../../src/core/ask/models.mjs';
import {
  handoffBudgetChars as askHandoffBudgetChars, validateClientContext, buildHandoffPrompt as askBuildHandoffPrompt,
} from '../../../src/core/ask/prompt.mjs';
import { chatScopeOf, sameScope, scopeBody, scopeCardKeys, scopeNoticeText, withChatScope } from '../../../src/core/ask/scope.mjs';
import { autoScopeKeys, matchScopeFromLinks, messageLinkTargets } from '../../../src/core/ask/scope-links.mjs';
import { isSurfaceMode } from '../../../src/core/ask/thread-modes.mjs';
import { appendMessage as askAppendMessage, browserThread, getThread as askGetThread, listAttachments as askListAttachments, listMessages as askListMessages, listRunLinks as askListRunLinks, newAskId, setActiveDesign as askSetActiveDesign, setArchived as askSetArchived, switchThreadEngine as askSwitchThreadEngine, updateThread as askUpdateThread } from '../../../src/core/ask/store.mjs';
import { validateAttachmentUploads } from '../../../src/core/attachment-upload.mjs';
import { resolveAttachments, unavailableRefusal } from '../../../src/core/requirements/attach.mjs';
import { STATUS as REQUIREMENTS_STATUS } from '../../../src/core/requirements/routes.mjs';
import { RequirementsError } from '../../../src/core/requirements/spec.mjs';
import { brokerEngineRefusal } from '../../../src/core/broker-client.mjs';
import { claudeChatSignedOut } from '../../../src/core/claude-auth.mjs';
import { mockEnabled } from '../../../src/core/claude-runner.mjs';
import { budgetStatus } from '../../../src/core/cost-budget.mjs';
import { designBuildModels, designIdForThread, designIdsForThread } from '../../../src/core/design/chat-thread.mjs';
import { getDesign } from '../../../src/core/design/store.mjs';
import { DIRECTION_MAX_CHARS } from '../../../src/core/directions.mjs';
import { chatDescriptor, chatEngineGate } from '../../../src/core/engines/chat.mjs';
import { flagEnabled } from '../../../src/core/flags.mjs';
import { readOriginUrl } from '../../../src/core/git-free/team-repo.mjs';
import { ASK_ENGINES } from '../../../src/core/model-env.mjs';
import { CLAUDE_SIGNED_OUT_CODE, CLAUDE_SIGNED_OUT_MESSAGE } from '../../../src/core/preflight.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { runChangesCard, runLandingFacts } from '../../../src/core/run-changes.mjs';
import { isGenericBinary } from '../../../src/shared/artifact-kinds.mjs';
import { chatAttachRefusal, chatSwitchChanges, engineLabel } from '../../../src/shared/engine-switch.mjs';
import { badRequest, errorResponse, sendError } from '../http.mjs';

export function closeOpenDesignQuestions(ctx, threadId) {
  for (const m of askListMessages(threadId)) {
    for (const b of Array.isArray(m.blocks) ? m.blocks : []) {
      if (b && b.kind === 'card' && b.state === 'asking' && b.card && (b.card.type === 'design-questions' || b.card.type === 'design-sound')) ctx.flipCard(threadId, b.id, { state: 'closed' });
    }
  }
}

export async function resolveChatRequirements(body, scope) {
  if (body.requirements === undefined || body.requirements === null) return { features: [] };
  if (!Array.isArray(body.requirements)) return { refusal: { status: 400, body: { error: 'requirements must be a list of { seq }' } } };
  if (!body.requirements.length) return { features: [] };
  if (!flagEnabled('requirements')) return { refusal: { status: 403, body: { error: 'Requirements disabled', code: 'REQUIREMENTS_DISABLED' } } };
  const target = scope && scope.projectKey ? { type: 'project', key: scope.projectKey }
    : scope && scope.workspaceId ? { type: 'workspace', key: String(scope.workspaceId).trim().replace(/^workspaces\//, '') } : null;
  if (!target) return { refusal: { status: 400, body: { error: 'Requirements attach to a chat with a project or workspace, not to a chat without a project.', code: 'REQUIREMENTS_SCOPE' } } };
  let items;
  try {
    ({ items } = await resolveAttachments(body.requirements.map((r) => (r && typeof r === 'object' ? r.seq : undefined)),
      { scope: target, withMarkdown: true }));
  } catch (err) {
    if (!(err instanceof RequirementsError)) throw err;
    return { refusal: { status: REQUIREMENTS_STATUS[err.code] || 500, body: { ...(err.data || {}), error: errorResponse(err).body.error } } };
  }
  const unavailable = unavailableRefusal(items);
  if (unavailable) return unavailable;
  return { features: items.map((i) => ({ seq: i.seq, id: i.id, title: i.title, version: i.version, criteriaCount: i.criteriaCount, ready: i.ready, markdown: i.markdown })) };
}

export function register(app, ctx) {
function askSwitchTranscript(id, { from, to, budget }) {
  const rows = [...askListMessages(id).filter((m) => !m.supersededBy), { role: 'system', text: ctx.askEngineSwitchText(from, to), blocks: [] }];
  const hand = askBuildHandoffPrompt(rows, '', { to, maxChars: budget });
  return { totalTurns: hand.totalTurns, droppedTurns: hand.droppedTurns };
}

async function askLinkScope(id, thread, scope, text) {
  try {
    if (scope !== null || chatScopeOf(thread.context) !== null || isSurfaceMode(thread.mode)) return { action: 'none' };
    const links = messageLinkTargets(text);
    if (!links.length) return { action: 'none' };
    const projects = (await listProjects()).map((p) => {
      let originUrl = null;
      if (p.exists !== false) { try { originUrl = readOriginUrl(p.path); } catch { originUrl = null; } }
      return { key: p.key, name: p.name, exists: p.exists, originUrl };
    });
    const cur = askGetThread(id);
    // Why: During the await another tab can pick a scope or start a turn, which the caller would then overwrite.
    if (!cur || chatScopeOf(cur.context) !== null || ctx.askInFlight(id)) return { action: 'none' };
    const msgs = askListMessages(id);
    return matchScopeFromLinks({ links, projects, excluded: [...scopeCardKeys(msgs), ...autoScopeKeys(msgs)] });
  } catch (err) {
    console.error(`[worca-ui] link scope: ${err && err.message ? err.message : err}`);
    return { action: 'none' };
  }
}

const ASK_ENGINE_BUSY = 'wait for this reply to finish before switching the chat\'s engine';

async function askEnginePreflight({ thread, engine, model, req }) {
  const broker = brokerEngineRefusal(engine);
  if (broker) return { ok: false, status: 409, error: `${engineLabel(engine)}: ${broker}`, code: 'engine-broker' };
  const mock = mockEnabled({});
  if (!mock) {
    const refusal = await ctx.brokerStartRefusal(req, [model]);
    if (refusal) return { ok: false, status: 409, error: refusal, code: 'credential-missing' };
  }
  if (engine === 'claude') {
    if (await claudeChatSignedOut({ model, relay: !!agentIdentity(), mock })) {
      return { ok: false, status: 409, error: CLAUDE_SIGNED_OUT_MESSAGE, code: CLAUDE_SIGNED_OUT_CODE };
    }
    return { ok: true };
  }
  const d = chatDescriptor(engine);
  const limits = askLimitsFor({ projectKey: chatScopeOf(thread.context)?.projectKey || null });
  const gate = await chatEngineGate(d, { model, capped: limits.maxBudgetUsd != null,
    modelPriced: (m) => !!chatModelRates(d, m), mock, relay: !!agentIdentity() });
  if (gate) {
    return { ok: false, status: 409, error: gate.message, code: gate.code || 'engine-refused',
      ...(gate.notReady ? { docsUrl: d.notReady.docsUrl, setupLabel: d.notReady.setupLabel } : {}) };
  }
  return { ok: true };
}

async function askEngineSwitchPlan(id, thread, { from, to, model, effort }) {
  const [fromTokens, toTokens] = await Promise.all([ctx.askContextTokens(thread.model), ctx.askContextTokens(model)]);
  const attachments = askListAttachments(id)
    .filter((a) => !isGenericBinary(a))
    .filter((a) => chatAttachRefusal({ engine: to, kind: a.kind, pdf: a.mime === 'application/pdf' }))
    .map((a) => ({ id: a.id, name: a.name }));
  const pageCtx = thread.context || {};
  const [src, dst] = await Promise.all([
    resolveAskMcp({ ctx: pageCtx, threadId: id, off: thread.mcpOff, model: thread.model, engine: from }),
    resolveAskMcp({ ctx: pageCtx, threadId: id, off: thread.mcpOff, model, engine: to }),
  ]);
  const kept = new Set(((dst.result && dst.result.copies) || []).map((c) => c.name));
  const mcpLost = ((src.result && src.result.copies) || []).filter((c) => !kept.has(c.name)).map((c) => c.copy || c.name);
  return { from, to, model, effort, changes: chatSwitchChanges(from, to), mcpLost, attachments,
    context: { from: fromTokens, to: toTokens },
    transcript: askSwitchTranscript(id, { from, to, budget: askHandoffBudgetChars(toTokens) }) };
}

function commitAskEngineSwitch(id, { from, to, model, effort, droppedTurns }) {
  const text = ctx.askEngineSwitchText(from, to);
  const note = `${engineLabel(to)} starts a fresh session with this chat's transcript as its context${droppedTurns ? `, without the ${droppedTurns} oldest turns` : ''}. Earlier tool calls, cards and runs are not repeated.`;
  const done = askSwitchThreadEngine(id, { engine: to, model, effort, text,
    blocks: [{ kind: 'divider', text, engineSwitch: { from, to, model, effort, droppedTurns } }, { kind: 'notice', text: note }] });
  ctx.broadcast({ type: 'ask-message', threadId: id, message: done.message });
  ctx.broadcast({ type: 'ask-engine', threadId: id, engine: to, model, effort, threadTotals: done.thread.totals });
  return done;
}

app.post('/api/ask/threads/:id/engine', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const thread = askGetThread(id);
  if (!thread) return res.status(404).json({ error: 'thread not found' });
  if (req.worcaExtension) return res.status(403).json({ error: 'switch a chat\'s engine in the Worca app', code: 'extension-route' });
  if (isSurfaceMode(thread.mode)) return badRequest(res, 'a Workflows chat keeps its engine');
  const body = req.body || {};
  if (typeof body.engine !== 'string' || !ASK_ENGINES.includes(body.engine)) return badRequest(res, 'engine must be a chat engine');
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return badRequest(res, 'dryRun must be true or false');
  if (body.dropTurns !== undefined && !(Number.isInteger(body.dropTurns) && body.dropTurns >= 0)) return badRequest(res, 'dropTurns must be a whole number');
  if (ctx.askDeleting.has(id)) return res.status(409).json({ error: 'thread is being deleted' });
  if (ctx.askInFlight(id)) return res.status(409).json({ error: ASK_ENGINE_BUSY, code: 'TURN_IN_FLIGHT' });
  const from = ctx.askChatEngine(id, thread);
  if (!from) return res.status(409).json({ error: 'this chat has no reply yet: its first message runs on the model you pick', code: 'no-engine-yet' });
  const to = body.engine;
  if (to === from) return badRequest(res, `this chat already runs on ${engineLabel(to)}`);
  const mv = await validateModelEffort(body.model, body.effort, { engine: to });
  if (!mv.ok) return badRequest(res, /^this chat runs on /.test(mv.error) ? `${body.model} does not run on ${engineLabel(to)}: pick a model from its section` : mv.error);
  const plan = await askEngineSwitchPlan(id, thread, { from, to, model: mv.model, effort: mv.effort });
  const pre = await askEnginePreflight({ thread, engine: to, model: mv.model, req });
  if (!pre.ok) {
    return res.status(pre.status).json({ error: pre.error, code: pre.code, ...(pre.docsUrl ? { docsUrl: pre.docsUrl, setupLabel: pre.setupLabel } : {}) });
  }
  if (body.dryRun === true) return res.json(plan);
  // Why: A reply or a second switch may begin during the awaits: ask again, no await before the commit.
  if (ctx.askDeleting.has(id)) return res.status(409).json({ error: 'thread is being deleted' });
  if (ctx.askInFlight(id)) return res.status(409).json({ error: ASK_ENGINE_BUSY, code: 'TURN_IN_FLIGHT' });
  const cur = askGetThread(id);
  if (!cur) return res.status(404).json({ error: 'thread not found' });
  if (ctx.askChatEngine(id, cur) !== from) return res.status(409).json({ error: 'this chat changed engine meanwhile: open the model picker again', code: 'engine-changed' });
  // Why: Rows added during the awaits above would leave out more turns than the person confirmed.
  const dropped = askSwitchTranscript(id, { from, to, budget: askHandoffBudgetChars(plan.context.to) }).droppedTurns;
  if (dropped > 0 && body.dropTurns !== dropped) {
    return res.status(409).json({ error: `${engineLabel(to)} will not see the ${dropped} oldest turns of this chat: confirm that first`, code: 'confirm-dropped-turns', droppedTurns: dropped });
  }
  const done = commitAskEngineSwitch(id, { from, to, model: mv.model, effort: mv.effort, droppedTurns: dropped });
  res.json({ ok: true, thread: browserThread(done.thread), message: done.message, engineSwitch: { engine: to, model: mv.model, effort: mv.effort } });
});

function askTurnRefusal(id) {
  if (ctx.askDeleting.has(id)) return { status: 409, body: { error: 'thread is being deleted' } };
  if (ctx.askInFlight(id)) return { status: 409, body: { error: 'turn in flight' } };
  const budget = budgetStatus();
  if (budget.blocked) return { status: 403, body: { error: 'total cost limit reached', budget } };
  if (ctx.askRunningCount() >= ASK_LIMITS.turnsGlobal) {
    return { status: 429, body: { error: `at most ${ASK_LIMITS.turnsGlobal} turns may run at once` } };
  }
  return null;
}

app.post('/api/ask/threads/:id/messages', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const thread = askGetThread(id);
  if (!thread) return res.status(404).json({ error: 'thread not found' });
  if (req.worcaExtension && isSurfaceMode(thread.mode)) return res.status(403).json({ error: 'the browser extension uses Ask threads only', code: 'extension-route' });
  const designId = flagEnabled('design') ? designIdForThread(id) : null;
  const designIds = designId ? designIdsForThread(id) : [];
  const payloadDesignId = typeof req.body?.design?.designId === 'string' && designIds.includes(req.body.design.designId) ? req.body.design.designId : null;
  const turnDesignId = payloadDesignId || designId;
  const early = askTurnRefusal(id);
  if (early) return res.status(early.status).json(early.body);
  const body = req.body || {};
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) return badRequest(res, 'text is required');
  const engineGate = ctx.askChatEngineGate(id, thread);
  if (engineGate) return res.status(engineGate.status).json({ error: engineGate.error, code: engineGate.code });
  const mv = await validateModelEffort(body.model, body.effort, { engine: ctx.askChatEngine(id, thread) });
  if (!mv.ok) return badRequest(res, mv.error);
  const credGate = await ctx.askCredentialGate(req, body.model);
  if (credGate) return res.status(credGate.status).json({ error: credGate.error, code: credGate.code });
  if (designId && !mockEnabled({})) {
    const refusal = await ctx.brokerStartRefusal(req, designBuildModels(getDesign(turnDesignId)));
    if (refusal) return res.status(409).json({ error: refusal, code: 'credential-missing' });
  }
  const cv = validateClientContext(body.context);
  if (!cv.ok) return badRequest(res, cv.error);
  const mo = body.mcpOff === undefined ? { ok: true, value: undefined } : validateMcpOff(body.mcpOff);
  if (!mo.ok) return badRequest(res, mo.error);
  if (body.agentMode !== undefined && typeof body.agentMode !== 'boolean') return badRequest(res, 'agentMode must be true or false');
  if (body.handsFree !== undefined && typeof body.handsFree !== 'boolean') return badRequest(res, 'handsFree must be true or false');
  if (body.supersedes !== undefined && (typeof body.supersedes !== 'string' || !/^askm_[0-9a-f]{8}$/.test(body.supersedes))) return badRequest(res, 'supersedes must be a message id');
  if (body.sendId !== undefined && (typeof body.sendId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(body.sendId))) return badRequest(res, 'sendId must be 1-64 letters, digits, _ or -');
  if (body.supersedes !== undefined && isSurfaceMode(thread.mode)) return badRequest(res, 'supersedes is not available in this chat');
  let composerState = null;
  if (thread.mode === 'composer') {
    const pc = validateComposerPayload(body.composer);
    if (!pc.ok) return badRequest(res, pc.error);
    composerState = pc.value;
  }
  let designState = null;
  if (designId && body.design !== undefined) {
    const pd = validateDesignPayload(body.design, { designIds });
    if (!pd.ok) return badRequest(res, pd.error);
    designState = pd.value;
  }
  let scope = cv.context.pinned === undefined ? (chatScopeOf(thread.context) || chatScopeOf(cv.context)) : chatScopeOf(cv.context);

  const files = [];
  if (body.attachments !== undefined) {
    const v = validateAttachmentUploads(body.attachments, {
      maxFiles: ASK_LIMITS.attachment.maxFiles, maxBytesPerFile: ASK_LIMITS.attachment.maxBytesPerFile,
      maxBytesPerBinaryFile: ASK_LIMITS.attachment.maxBytesPerBinaryFile, maxBytesTotal: ASK_LIMITS.attachment.maxBytesPerMessage,
      hash: false,
      allowEmpty: true,
      refuse: (cls, name) => {
        const attachRefused = chatAttachRefusal({ engine: ctx.askTurnEngine(id, thread, mv.model), kind: cls.kind, pdf: cls.mime === 'application/pdf' });
        return attachRefused ? `${attachRefused}: ${name}` : null;
      },
    });
    if (!v.ok) return res.status(v.status).json({ error: v.error });
    for (const f of v.files) {
      files.push(f.kind === 'text'
        ? { name: f.name, kind: 'text', mime: f.mime, text: f.text, bytes: f.bytes }
        : { name: f.name, kind: f.kind, mime: f.mime, data: f.data, bytes: f.bytes });
    }
  }

  const attached = await resolveChatRequirements(body, scope);
  if (attached.refusal) return res.status(attached.refusal.status).json(attached.refusal.body);

  let scopeNote = null;
  let autoScope = null;
  const linked = await askLinkScope(id, thread, scope, text);
  if (linked.action === 'switch') scope = { projectKey: linked.projectKey };
  else if (linked.action === 'ask') scopeNote = { kind: 'hint', candidates: linked.candidates };
  const pageCtx = withChatScope(cv.context, scope);

  if (body.supersedes !== undefined && !sameScope(chatScopeOf(thread.context), scope)) {
    return res.status(409).json({ error: 'the earlier message cannot be replaced: the chat scope changed', code: 'supersede-refused' });
  }
  if (!sameScope(chatScopeOf(thread.context), scope)) {
    let switched;
    try { switched = await ctx.switchThreadScope(id, scopeBody(scope), { divider: askListMessages(id).length > 0 }); }
    catch (err) { if (err.code === 'TURN_IN_FLIGHT') return res.status(409).json({ error: 'turn in flight' }); throw err; }
    if (linked.action === 'switch') {
      const noticeText = scopeNoticeText({ state: 'switched', name: switched.label });
      const notice = askAppendMessage(id, { role: 'system', text: noticeText, blocks: [{ kind: 'notice', text: noticeText, autoScope: { projectKey: linked.projectKey } }] });
      ctx.broadcast({ type: 'ask-message', threadId: id, message: notice });
      scopeNote = { kind: 'switched' };
      autoScope = { pinned: true, projectKey: linked.projectKey, label: switched.label };
    }
  }
  // Why: No await from here to startAskTurn: a message refused there would already have
  // closed a card or overwritten the pins of another tab's turn.
  const late = askTurnRefusal(id);
  if (late) return res.status(late.status).json(late.body);
  const superRefused = body.supersedes !== undefined ? ctx.askSupersedePrecheck(id, body.supersedes, { now: Date.now() }) : null;
  if (superRefused) return res.status(409).json({ error: superRefused.error, code: superRefused.code });
  if (composerState) askUpdateThread(id, { composer: composerState });
  if (designId) closeOpenDesignQuestions(ctx, id);
  if (designState) askUpdateThread(id, { composer: designState });
  if (payloadDesignId && payloadDesignId !== designIdForThread(id) && designIdsForThread(id).includes(payloadDesignId)) {
    askSetActiveDesign(id, payloadDesignId);
    ctx.broadcastDesignAttached(id);
  }
  if (thread.archivedAt) askSetArchived(id, false);
  const r = await ctx.startAskTurn({ threadId: id, thread, ctx: pageCtx, model: mv.model, effort: mv.effort, text, files, signedIn: ctx.askSignedIn(req), reader: ctx.askViewer(req), mcpOff: mo.value, agentMode: body.agentMode, handsFree: body.handsFree === true, supersedes: body.supersedes ?? null, sendId: body.sendId ?? null, client: req.worcaExtension ? 'browser-extension' : null, scopeNote }, { features: attached.features });
  if (!r.ok) return res.status(r.status).json({ error: r.error, ...(r.code ? { code: r.code } : {}), ...(r.budget ? { budget: r.budget } : {}) });
  res.status(202).json({
    userMessageId: r.userMessageId, assistantMessageId: r.assistantMessageId, attachments: r.attachments,
    superseded: r.superseded ?? [],
    contexts: askGetThread(id)?.contexts ?? [],
    ...(autoScope ? { scope: autoScope } : {}),
  });
});

app.post('/api/ask/threads/:id/stop', (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  if (req.worcaExtension && isSurfaceMode(askGetThread(id)?.mode)) return res.status(403).json({ error: 'the browser extension uses Ask threads only', code: 'extension-route' });
  const job = ctx.askInFlight(id);
  if (job && job.turn && typeof job.turn.stop === 'function') {
    try { job.turn.stop(); } catch {}
  }
  res.json({ ok: true });
});
const threadTurnBusy = (threadId) => ctx.askInFlight(threadId) != null;
function postThreadExchange(threadId, text, card) {
  const user = askAppendMessage(threadId, { role: 'user', text, blocks: [] });
  ctx.broadcast({ type: 'ask-message', threadId, message: user });
  const message = askAppendMessage(threadId, { role: 'assistant', text: '', status: 'done',
    blocks: [{ kind: 'card', id: newAskId('card'), state: 'proposed', card }] });
  ctx.broadcast({ type: 'ask-message', threadId, message });
  return message;
}

app.post('/api/ask/threads/:id/changes', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const { pipelineId, text } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return badRequest(res, 'text is required');
  if (text.length > 4000) return badRequest(res, 'text must be at most 4000 characters');
  if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
  if (threadTurnBusy(id)) return res.status(409).json({ error: 'a reply is still being written' });
  const facts = runLandingFacts(String(pipelineId || ''), ctx.factDeps);
  if (facts && facts.run && facts.run.finished === false) return res.status(409).json({ error: 'the run is still going' });
  const card = facts && runChangesCard({ text, run: facts.run });
  if (!card) return res.status(409).json({ error: 'this run has no single branch to change' });
  const message = postThreadExchange(id, text.trim(), card);
  res.status(201).json({ message });
});

app.post('/api/ask/threads/:id/directions', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const { runId, text } = req.body || {};
  if (typeof runId !== 'string' || !runId) return badRequest(res, 'runId is required');
  if (text === undefined || text === null || text === '') return badRequest(res, 'text is required');
  if (typeof text !== 'string') return badRequest(res, 'text must be a string');
  if (!text.trim()) return badRequest(res, 'text is required');
  if (text.length > DIRECTION_MAX_CHARS) return badRequest(res, `text must be at most ${DIRECTION_MAX_CHARS} characters`);
  try {
    if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
    if (ctx.askDeleting.has(id)) return res.status(409).json({ error: 'thread is being deleted' });
    const links = askListRunLinks(id);
    const link = links.find((l) => l.runId === runId || l.pipelineId === runId)
      || links.find((l) => !l.pipelineId && (ctx.liveRunEntry(l.runId) || {}).pipelineId === runId) || null;
    if (!link) return res.status(404).json({ error: 'this chat does not follow that run' });
    const entry = ctx.liveRunEntry(link.runId) || (link.pipelineId ? ctx.liveRunEntry(link.pipelineId) : null);
    const pipelineId = link.pipelineId || (entry && entry.pipelineId) || (/^[0-9a-f]{8}$/.test(link.runId) ? link.runId : null);
    if (!pipelineId) return res.status(409).json({ error: 'the run has not started yet', code: 'NOT_STARTED' });
    const body = text.trim();
    const rec = await ctx.postDirection(pipelineId, body, 'chat');
    if (!rec) return res.status(404).json({ error: 'pipeline not found' });
    const row = findPipelineRowById(pipelineId);
    const title = (row && row.title) || (entry && entry.title) || 'run';
    const label = `Direction to #${pipelineId}`;
    let message = null, notice = null;
    try {
      message = askAppendMessage(id, { role: 'user', text: `${label}: ${body}`,
        blocks: [{ kind: 'direction', id: rec.id, runId: link.runId, pipelineId, title, label }] });
      ctx.broadcast({ type: 'ask-message', threadId: id, message });
      const noticeText = `Direction sent to “${title}” · the next step reads it`;
      notice = askAppendMessage(id, { role: 'system', text: noticeText, blocks: [{ kind: 'notice', text: noticeText }] });
      ctx.broadcast({ type: 'ask-message', threadId: id, message: notice });
    } catch (err) {
      console.error(`[worca-ui] direction ${rec.id} reached the run but not the chat: ${err && err.message ? err.message : err}`);
    }
    res.status(201).json({ id: rec.id, message, notice });
  } catch (err) {
    if (err && err.code === 'RUN_FINISHED') return res.status(409).json({ error: err.message, code: 'RUN_FINISHED' });
    sendError(res, err);
  }
});
}
