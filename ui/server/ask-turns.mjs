import { flagEnabled } from '../../src/core/flags.mjs';
import { modelFacts } from '../../src/core/model-tiers.mjs';
import { chatPrefs } from '../../src/core/settings.mjs';
import { resolveSetting } from '../../src/core/settings-cascade.mjs';
import { modelForJob } from '../../src/core/model-roles.mjs';
import { sanitizeTitle as askSanitizeTitle, capTitleWords } from '../../src/core/title.mjs';
import {
  getThread as askGetThread, updateThread as askUpdateThread, addThreadContexts as askAddThreadContexts, markReadOutside as askMarkReadOutside,
  appendMessage as askAppendMessage, getMessage as askGetMessage, listMessages as askListMessages, setMessageBlocks as askSetMessageBlocks,
  addAttachment as askAddAttachment, threadFolder as askThreadFolder, listAttachments as askListAttachments, attachmentPath as askAttachmentPath,
  finishMessage as askFinishMessage, appendSupersedingMessage as askAppendSupersedingMessage,
} from '../../src/core/ask/store.mjs';
import { turnHelperFlags } from '../../src/core/ask/thread-modes.mjs';
import { stripIntentLead } from '../../src/shared/intent-leads.mjs';
import { ASK_LIMITS } from '../../src/core/ask/limits.mjs';
import { contextEntries as askContextEntries } from '../../src/core/ask/contexts.mjs';
import { chatEngine as askChatEngineOf, askEventPick as askEventPickOf, eventFallbackNotice } from '../../src/core/ask/models.mjs';
import { buildCatalog as askBuildCatalog } from '../../src/core/ask/catalog.mjs';
import {
  buildContextHeader as askBuildContextHeader, buildTurnPrompt as askBuildTurnPrompt, buildRestoredPrompt as askBuildRestoredPrompt,
  renderChatContextPrompt as askRenderChatContextPrompt, renderAttachedRequirementsPrompt as askRenderAttachedRequirementsPrompt,
  buildHandoffPrompt as askBuildHandoffPrompt, handoffBudgetChars as askHandoffBudgetChars, needsHandoff as askNeedsHandoff,
  selectInlineAttachments as askSelectInlineAttachments,
} from '../../src/core/ask/prompt.mjs';
import { surfacesOf } from '../../src/core/ask/surfaces.mjs';
import { designPicturesReady } from '../../src/core/design/chat/design-deps.mjs';
import { createAskTurn } from '../../src/core/ask/turn.mjs';
import { proseHead } from '../../src/core/ask/redact.mjs';
import { resolveAskMcp, askMcpPromptInput, askMcpJoinNotice, resolveAskSkills } from '../../src/core/ask/mcp.mjs';
import { mockEnabled } from '../../src/core/claude-runner.mjs';
import { budgetStatus, recordUtilityCost } from '../../src/core/cost-budget.mjs';
import { resolveNamingModel } from '../../src/core/naming.mjs';
import { createCommandSummariser, summariseCommandCard, commandSummariesWanted } from '../../src/core/ask/command-summary.mjs';
import { resolveIdentity } from '../../src/core/identity.mjs';
import { currentOwner } from '../../src/core/billing.mjs';
import { agentIdentity } from '../../src/core/agent-user.mjs';
import { brokerEngineRefusal } from '../../src/core/broker-client.mjs';
import { chatDescriptor } from '../../src/core/engines/chat.mjs';
import { listModels, modelCostConfig, engineOfModel, enginesOfModel } from '../../src/core/config.mjs';
import { ASK_ENGINES, isTranslatedApi } from '../../src/core/model-env.mjs';
import { engineLabel, ENGINES, modelImageNotice } from '../../src/shared/engine-switch.mjs';
import { findBridgedEntry } from '../../src/core/bridge/registry.mjs';
import { widgetHeaderFacts } from '../../src/core/chat-widgets/store.mjs';
import { chatContextBlock } from '../../src/core/chat/inbound-context.mjs';
import { conversationForThread } from '../../src/core/chat/conversations.mjs';
import { chatScopeOf } from '../../src/core/ask/scope.mjs';
import { listProjects } from '../../src/core/projects.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';
import { getDesign } from '../../src/core/design/store.mjs';
import { designIdForThread, designIdsForThread } from '../../src/core/design/chat-thread.mjs';
import { turnStartDeps } from '../../src/core/ask/auto-start.mjs';
import { chatReadOutside } from '../../src/core/ask/outside-runs.mjs';
import { whereOf } from '../../src/shared/ask-where.mjs';
import { errorResponse } from '../routes/http.mjs';

async function projectsOfScope(scope) {
  if (!scope) return [];
  const keys = scope.projectKey ? [scope.projectKey] : (await readWorkspace(scope.workspaceId).catch(() => null))?.projectKeys ?? [];
  const known = await listProjects().catch(() => []);
  return keys.map((key) => ({ key, name: known.find((project) => project.key === key)?.name || key }));
}

export function createAskTurns(ctx) {
function askChatEngine(threadId, thread) {
  if (!thread) return null;
  return askListMessages(threadId).some((m) => m && m.role === 'assistant') ? askChatEngineOf(thread) : null;
}

function askTurnEngine(threadId, thread, model) {
  const locked = threadId ? askChatEngine(threadId, thread) : null;
  if (locked) return locked;
  if (typeof model !== 'string' || !model) return null;
  const harnesses = (enginesOfModel(model) || [engineOfModel(model) || 'claude']).filter((e) => ASK_ENGINES.includes(e));
  if (!harnesses.length) return null;
  let preferred = 'claude';
  try { preferred = resolveSetting('askEngine').value || 'claude'; } catch {}
  return harnesses.includes(preferred) ? preferred : harnesses[0];
}

async function askEventPick(threadId, thread) {
  const mv = await askEventPickOf(thread, askChatEngine(threadId, thread));
  const notice = mv && eventFallbackNotice(mv);
  if (notice) ctx.postAskSystemNotice(threadId, notice);
  return mv;
}

function askChatEngineGate(id, thread) {
  const chatEngine = askChatEngine(id, thread);
  const refusal = brokerEngineRefusal(chatEngine);
  return refusal ? { status: 409, error: `This chat runs on ${engineLabel(chatEngine)}: ${refusal}. Switch it to Claude from the Chat model picker.`, code: 'engine-broker' } : null;
}

async function askCredentialGate(req, model) {
  if (mockEnabled({})) return null;
  const refusal = await ctx.brokerStartRefusal(req, [String(model)]);
  return refusal ? { status: 409, error: refusal, code: 'credential-missing' } : null;
}

function chatActorReq(identity) {
  return { headers: {}, worcaUser: { email: identity, provider: 'chat' } };
}

function chatTurnIdentity(thread, identity) {
  const req = ctx.askSharedOwner(thread) ? chatActorReq(identity) : { headers: {} };
  return { signedIn: askSignedIn(req), reader: ctx.askViewer(req) };
}

function askSignedIn(req) {
  const who = resolveIdentity(req);
  return who.source === 'local' ? null : who.name;
}

async function startAskTurn({ threadId: id, thread, ctx: pageCtx, model, effort, text, files = [], synthetic = null, signedIn = null, reader = null, mcpOff = undefined, agentMode = undefined, handsFree = false, client = null, onUserRow = null, chatContext = null, scopeNote = null, supersedes = null, sendId = null, turnOrigin = null, answered = false, limitsCap = null, noMcp = false }, { features = [] } = {}) {
  const supersedeAt = Date.now();
  const busy = ctx.askDeleting.has(id) ? { error: 'thread is being deleted' } : ctx.askInFlight(id) ? { error: 'turn in flight' } : supersedes ? ctx.askSupersedePrecheck(id, supersedes, { now: supersedeAt }) : null;
  if (busy) return { ok: false, status: 409, error: busy.error, ...(busy.code ? { code: busy.code } : {}) };
  const live = askGetThread(id);
  if (live && askChatEngine(id, live) !== askChatEngine(id, thread)) {
    return { ok: false, status: 409, error: 'this chat moved to another engine meanwhile: send your message again', code: 'engine-changed' };
  }
  const surfaces = surfacesOf(thread);
  const isSurface = (surface) => surfaces.some((s) => s.id === surface);
  const composerMode = isSurface('composer');
  const dChat = isSurface('design') ? designIdForThread(id) : null;
  const surfaceMode = surfaces.some((s) => s.locks);
  const modelEngine = model ? askTurnEngine(id, thread, model) : null;
  if (model && !modelEngine && engineOfModel(model)) return { ok: false, status: 400, error: `Chat on ${engineLabel(engineOfModel(model))} is unavailable` };
  const budget = budgetStatus();
  if (budget.blocked) return { ok: false, status: 403, error: 'total cost limit reached', budget };
  if (ctx.askRunningCount() >= ASK_LIMITS.turnsGlobal) {
    return { ok: false, status: 429, error: `at most ${ASK_LIMITS.turnsGlobal} turns may run at once` };
  }
  const chatConv = conversationForThread(id);
  const chatBound = !!chatConv;
  const prev = ctx.askJobs.get(id);
  if (prev && prev.graceTimer) clearTimeout(prev.graceTimer);
  const job = {
    turn: null, messageId: null, userMessageId: null,
    events: [], seq: 0, status: 'running',
    startedAt: new Date().toISOString(), graceTimer: null,
  };
  ctx.askJobs.set(id, job);

  let asstMsg = null;
  let turn;
  let echoAttachments = [], superseded = [], userMsg;
  try {
    if (files.length) askThreadFolder(id, 'att');
    const titleWasAuto = thread.title == null;
    const deterministicTitle = titleWasAuto && !synthetic ? ((dChat && getDesign(dChat)?.title) || capTitleWords(askSanitizeTitle(proseHead(stripIntentLead(text), 80))) || 'New chat') : thread.title;
    const where = synthetic ? null : whereOf(pageCtx);
    const whereBlocks = where ? [{ kind: 'where', label: where.label, icon: where.icon }] : [];
    ({ message: userMsg, superseded } = askAppendSupersedingMessage(id, synthetic
      ? { role: 'user', text, blocks: [{ kind: 'notice', synthetic: true, ...(synthetic.quiet ? { quiet: true } : {}), ...(synthetic.event ? { event: synthetic.event } : {}), ...(answered ? { answered: true } : {}), text: synthetic.notice }] }
      : { role: 'user', text, ...(whereBlocks.length ? { blocks: whereBlocks } : {}) }, supersedes, { now: supersedeAt }));
    askUpdateThread(id, { context: pageCtx, model, effort, engine: modelEngine || 'claude', ...(mcpOff !== undefined ? { mcpOff } : {}), ...(agentMode !== undefined ? { agentMode } : {}) });
    job.userMessageId = userMsg.id;
    if (typeof onUserRow === 'function') {
      try { onUserRow(userMsg); } catch (e) { console.error(`[worca-ui] onUserRow failed: ${e && e.message ? e.message : e}`); }
    }
    const attRows = files.map((f) => askAddAttachment(id, userMsg.id, { name: f.name, kind: f.kind, mime: f.mime, text: f.text, data: f.data }));
    const chatBlock = chatContext ? chatContextBlock(chatContext.inbound, {
      saved: attRows.map((a, i) => ({ id: a.id, name: a.name, source: files[i].source || null })).filter((x) => x.source),
      skipped: chatContext.skipped || [] }) : null;
    const chatPlatform = chatContext ? String(chatContext.inbound.platform || 'chat') : null;
    for (const f of files) f.data = null;
    echoAttachments = attRows.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime }));
    const featureBlocks = features.map((f) => ({ kind: 'feature', seq: f.seq, id: f.id, title: f.title, version: f.version,
      criteriaCount: f.criteriaCount, ready: f.ready, markdown: f.markdown }));
    if (attRows.length || chatBlock || featureBlocks.length) {
      askSetMessageBlocks(userMsg.id, [
        ...(synthetic ? [{ kind: 'notice', synthetic: true, ...(synthetic.quiet ? { quiet: true } : {}), ...(synthetic.event ? { event: synthetic.event } : {}), ...(answered ? { answered: true } : {}), text: synthetic.notice }] : []),
        ...whereBlocks,
        ...(chatBlock ? [chatBlock] : []),
        ...attRows.map((a, i) => ({ kind: 'attachment', id: a.id, name: a.name, bytes: a.bytes, attKind: a.kind, mime: a.mime,
          ...(files[i].source ? { origin: { platform: chatPlatform, from: files[i].source.from, link: files[i].source.link ?? null } } : {}) })),
        ...featureBlocks,
      ]);
    }
    ctx.broadcast({ type: 'ask-message', threadId: id, message: askGetMessage(userMsg.id), ...(sendId ? { sendId } : {}) }); if (superseded.length) ctx.broadcast({ type: 'ask-superseded', threadId: id, messageIds: superseded, by: userMsg.id });
    asstMsg = askAppendMessage(id, { role: 'assistant', text: '', status: 'streaming', model, effort, engine: modelEngine || 'claude' });
    job.messageId = asstMsg.id;

    const catalog = await askBuildCatalog();
    const withText = attRows.map((a, i) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime, text: files[i].text }));
    const quotedIds = new Set(attRows.filter((a, i) => files[i].quoted === true).map((a) => a.id));
    if (client === 'browser-extension' || quotedIds.size) askMarkReadOutside(id);
    const ownSel = askSelectInlineAttachments(withText.filter((a) => !quotedIds.has(a.id)));
    const inline = ownSel.inline;
    const listed = [...ownSel.listed, ...withText.filter((a) => quotedIds.has(a.id))];
    const headerCtx = await ctx.resolveAskContext(id, pageCtx, listed, userMsg.id, { signedIn });
    Object.assign(headerCtx, client ? { client } : null, scopeNote ? { scopeNote } : null);
    try { askAddThreadContexts(id, askContextEntries(pageCtx, headerCtx)); } catch (e) {
      console.error(`[worca-ui] ask contexts not recorded: ${e && e.message ? e.message : e}`);
    }
    const pinned = chatScopeOf(pageCtx);
    const web = ctx.askWebAccessFor(id, pageCtx);
    const engine = ASK_ENGINES.includes(modelEngine) ? modelEngine : 'claude';
    const lockedDown = engine !== 'claude';
    for (const did of dChat ? designIdsForThread(id) : []) ctx.designBuilds.claim(did, { owner: currentOwner() ?? getDesign(did)?.createdBy ?? null });
    let designRoots = null;
    for (const s of lockedDown ? surfaces : []) designRoots ??= await s.readRoots(thread);
    const mcp = surfaceMode || noMcp ? { result: null } : await resolveAskMcp({ ctx: pageCtx, threadId: id, off: mcpOff !== undefined ? mcpOff : thread.mcpOff, model, engine });
    const skills = surfaceMode || noMcp ? { result: null } : await resolveAskSkills({ ctx: pageCtx, threadId: id, off: mcpOff !== undefined ? mcpOff : thread.mcpOff });
    const agentOn = !surfaceMode && ctx.chatAgentModeFor(id, chatBound);
    const tabsOn = !surfaceMode && !chatBound && ctx.askTabsEnabled();
    const widgetsOn = !surfaceMode;
    const systemPrompt = composerMode ? await ctx.askComposerSystemPromptFor(catalog, { web, engine })
      : await ctx.askSystemPromptFor(catalog, { web, mcp: noMcp ? null : await askMcpPromptInput(mcp), commands: agentOn, engine, tabs: tabsOn && ctx.toolPanelOn(), design: tabsOn && ctx.askDesignHandoff(id) && !dChat,
        designChat: !!dChat, designPictures: designPicturesReady(), chat: chatConv ? { platform: chatConv.platform } : null, widgets: widgetsOn });
    if (!synthetic && !chatBound && ctx.askCommandsEnabled()) headerCtx.personCommands = ctx.askCommands.takePersonCommands(id);
    if (tabsOn && ctx.toolPanelOn()) headerCtx.tabs = ctx.tabTools.headerTabs(id);
    if (widgetsOn) headerCtx.widgets = widgetHeaderFacts(id);
    const header = askBuildContextHeader(headerCtx);
    const surfaceBlock = surfaces.length ? await surfaces[0].promptBlock(askGetThread(id)) : '';
    const prompt = askBuildTurnPrompt(surfaceBlock ? `${header}\n\n${surfaceBlock}` : header, text, inline,
      chatBlock ? askRenderChatContextPrompt(chatBlock) : '', askRenderAttachedRequirementsPrompt(featureBlocks),
      { spoken: handsFree === true && !synthetic, supersedes: superseded.length > 0 });
    const prior = askListMessages(id).filter((m) => m.seq < userMsg.seq && !m.supersededBy);
    const restoredPrompt = askBuildRestoredPrompt(prior, prompt);
    const handoff = askNeedsHandoff(thread, prior, { freshSession: chatDescriptor(engine)?.freshSession === true })
      ? askBuildHandoffPrompt(prior, prompt, { to: engine, maxChars: askHandoffBudgetChars(await askContextTokens(model)) })
      : null;
    const attachmentNames = {};
    for (const a of askListAttachments(id)) attachmentNames[a.id] = a.name;

    const turnReader = reader || (thread.createdBy && ctx.askSharedOwner(thread) ? thread.createdBy : null);
    const turnWho = resolveIdentity(turnReader ? chatActorReq(turnReader) : { headers: {} });
    const origin = turnOrigin || (synthetic ? 'event' : 'person');
    const memoryProjects = await projectsOfScope(pinned);
    const helpers = turnHelperFlags({ synthetic: !!synthetic, titleWasAuto });
    const noVisionEntry = findBridgedEntry(model);
    const imageNote = isTranslatedApi(noVisionEntry?.upstream?.api) && noVisionEntry.upstream.capabilities?.vision === false
      ? modelImageNotice({ label: noVisionEntry.label || noVisionEntry.id, names: attRows.filter((a) => a.kind === 'image').map((a) => a.name) })
      : null;
    turn = createAskTurn({
      threadId: id, assistantMessageId: asstMsg.id, userMessageId: userMsg.id,
      reader: turnReader,
      prompt: handoff ? handoff.prompt : prompt, systemPrompt, restoredPrompt,
      model, effort, imageNote,
      resumeSessionId: thread.sessionId || null,
      firstTurn: helpers.firstTurn,
      firstText: text,
      deterministicTitle,
      pinnedScope: pinned,
      web,
      mcp: mcp.result,
      skills: skills.result,
      agentMode: agentOn,
      composer: composerMode ? ((askGetThread(id) || {}).composer || null) : null,
      design: !!dChat,
      ...(designRoots ? { designRoots } : {}),
      widgets: widgetsOn, turnOrigin: origin, answered, limitsCap,
      suggest: helpers.suggest,
      ...(lockedDown ? {
        engine,
        ...(ENGINES[engine].chat.images ? { images: attRows.filter((a) => a.kind === 'image').map((a) => askAttachmentPath(id, a.id)).filter(Boolean) } : {}),
      } : {}),
      timeZone: pageCtx.timeZone || (thread.context && thread.context.timeZone) || null,
      memoryProjects,
      mock: mockEnabled({}) ? { card: ctx.mockAskCard(pageCtx, text, catalog), memory: composerMode ? null : { turnOrigin: origin, answered, scope: pinned, projects: memoryProjects } } : null,
      attachmentNames,
      deps: {
        agentRelay: agentIdentity() ? (o) => ctx.askAgentRelay({ ...o, engine }) : null,
        commandBridge: ctx.askCommandBridge,
        proxyBridge: ctx.askProxyBridge,
        tabsBridge: tabsOn ? ctx.askTabBridge : null,
        onFrame: ctx.stampAskFrames(id, job),
        onOutOfTurn: (f) => ctx.broadcast({ ...f, threadId: id }),
        onCommentMutation: ({ runId }) => { ctx.emitDiffCommentsChanged(runId); },
        onWorktreeMutation: () => { ctx.emitAskWorktrees(id); },
        mcpJoinNotice: surfaceMode || noMcp ? () => '' : () => askMcpJoinNotice({ before: { ...mcp, skills: skills.result }, ctx: pageCtx, threadId: id, off: askGetThread(id)?.mcpOff ?? null, model, engine }),
        onMemoryMutation: ctx.askMemoryMutation,
        onScriptMutation: () => { ctx.emitChanged('scripts-changed', 'updated'); },
        onWidgetMutation: ({ rev }) => { ctx.broadcast({ type: 'ask-widgets', threadId: id, rev }); },
        trackRun: (input, { pin } = {}) => ctx.askTrackRun(id, input, pin ?? null),
        summariseCommand: (c) => { void summariseCommandCard({ threadId: id, ...c },
          { enabled: commandSummariesOpen, summariser: commandSummariser, flipCard: ctx.flipCard, broadcast: ctx.broadcast }); },
        ...ctx.askChatTurnDeps(turnReader),
        ...(dChat ? { designAction: (req, o = {}) => ctx.designChatActions.apply(req, { ...o, by: turnReader || thread.createdBy || 'local' }) } : {}),
        resolveMentions: ctx.resolveAskMentions, ...(ctx.askTitleGenerator ? { generateTitle: ctx.askTitleGenerator } : {}),
        ...turnStartDeps(ctx.autoStarter, { threadId: id, origin, mode: () => chatPrefs().runStart, channel: chatBound,
          outsideBefore: chatReadOutside(askGetThread(id), prior), viewer: turnReader, actor: turnWho.name, actorSource: turnWho.source }),
        onScheduleMutation: () => { ctx.emitChanged('schedules-changed', 'ask'); ctx.emitChanged('notifications-changed'); },
      },
    });
    job.turn = turn;
  } catch (err) {
    if (ctx.askJobs.get(id) === job) ctx.askJobs.delete(id);
    if (asstMsg) {
      try {
        askFinishMessage(asstMsg.id, {
          text: '', blocks: [{ kind: 'notice', text: 'failed to start the turn' }],
          status: 'error', reason: null, usage: null, costUsd: null, durationMs: null,
        });
      } catch {}
    }
    const refused = err?.code === 'supersede-refused' || err?.code === 'CHAT_FOLDER';
    return { ok: false, status: refused ? 409 : 500, error: errorResponse(err).body.error, ...(refused ? { code: err.code } : {}) };
  }
  const settleJob = (status) => {
    if (ctx.askJobs.get(id) !== job) return;
    job.status = status;
    job.graceTimer = setTimeout(() => {
      if (ctx.askJobs.get(id) === job) ctx.askJobs.delete(id);
    }, ASK_LIMITS.jobGraceMs);
    job.graceTimer.unref?.();
    Promise.resolve().then(() => ctx.drainAskDeferred(id)).then(() => ctx.runEvents.runEventsSlotFreed()).catch((e) => console.error(`[worca-ui] deferred ask turn failed: ${e && e.message ? e.message : e}`));
  };
  turn.on('done', () => settleJob('done'));
  turn.on('error', () => settleJob('error'));
  Promise.resolve()
    .then(() => turn.run())
    .catch((err) => {
      console.error(`[worca-ui] ask turn crashed: ${err && err.message ? err.message : err}`);
      settleJob('error');
    });
  return { ok: true, job, userMessageId: job.userMessageId, assistantMessageId: job.messageId, attachments: echoAttachments, superseded };
}
const askEngineSwitchText = (from, to) => `Switched from ${engineLabel(from)} to ${engineLabel(to)}`;

async function askContextTokens(model) {
  try {
    const f = modelFacts(await listModels('')).find((x) => x.id === model) || modelFacts([{ id: model }])[0];
    return f ? f.context : null;
  } catch { return null; }
}

const commandSummariser = createCommandSummariser({
  pickModel: async () => resolveNamingModel(await modelForJob('commandSummary'), await listModels(''), modelCostConfig),
  onCost: (c) => { try { recordUtilityCost('commandSummary', c); } catch {} },
});
const commandSummariesOpen = () => commandSummariesWanted({ flag: flagEnabled('commandSummaries'),
  summariseCommands: chatPrefs().summariseCommands, mock: mockEnabled({}), blocked: budgetStatus().blocked });

return {
  askChatEngine, askTurnEngine, askEventPick, askChatEngineGate, askCredentialGate, chatActorReq, chatTurnIdentity, askSignedIn, startAskTurn,
  askEngineSwitchText, askContextTokens,
};
}
