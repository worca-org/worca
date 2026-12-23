// ui/server/ask-turns.mjs — one chat turn: the engine, the model and the sign-in it runs with, and startAskTurn.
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
import { listModels, modelCostConfig, engineOfModel, enginesOfModel } from '../../src/core/config.mjs';
import { ASK_ENGINES, isTranslatedApi } from '../../src/core/model-env.mjs';
import { engineLabel, ENGINES, modelImageNotice } from '../../src/shared/engine-switch.mjs';
import { findBridgedEntry } from '../../src/core/bridge/registry.mjs';
import { widgetHeaderFacts } from '../../src/core/chat-widgets/store.mjs';
import { chatContextBlock } from '../../src/core/chat/inbound-context.mjs';
import { conversationForThread } from '../../src/core/chat/conversations.mjs';
import { chatScopeOf } from '../../src/core/ask/scope.mjs';
import { getDesign } from '../../src/core/design/store.mjs';
import { designIdForThread, designIdsForThread } from '../../src/core/design/chat-thread.mjs';
import { turnStartDeps } from '../../src/core/ask/auto-start.mjs';
import { chatReadOutside } from '../../src/core/ask/outside-runs.mjs';
import { whereOf } from '../../src/shared/ask-where.mjs';
import { errorResponse } from '../routes/http.mjs';

export function createAskTurns(ctx) {
/** The engine an existing Ask chat runs on now (D12; #943 moves it), or null before its first turn (any engine may start it). */
function askChatEngine(threadId, thread) {
  if (!thread) return null;
  return askListMessages(threadId).some((m) => m && m.role === 'assistant') ? askChatEngineOf(thread) : null;
}

/** The harness a chat turn on `model` runs on: the one the chat is locked to; else, of the harnesses the model's
 *  connection reaches that Ask runs on, the user's "Engine for new chats" when it is one, else the first. null when
 *  the model reaches no Ask harness (or names no model). */
function askTurnEngine(threadId, thread, model) {
  const locked = threadId ? askChatEngine(threadId, thread) : null;
  if (locked) return locked;
  if (typeof model !== 'string' || !model) return null;
  const harnesses = (enginesOfModel(model) || [engineOfModel(model) || 'claude']).filter((e) => ASK_ENGINES.includes(e));
  if (!harnesses.length) return null;
  let preferred = 'claude';
  try { preferred = resolveSetting('askEngine').value || 'claude'; } catch { /* today's default */ }
  return harnesses.includes(preferred) ? preferred : harnesses[0];
}

/** An event turn's model: the thread's own pick, else the default of the engine the chat is locked to (never the
 *  other engine's), else the user's Ask default. null when none is available. A fallback is said in the chat. */
async function askEventPick(threadId, thread) {
  const mv = await askEventPickOf(thread, askChatEngine(threadId, thread));
  const notice = mv && eventFallbackNotice(mv);
  if (notice) ctx.postAskSystemNotice(threadId, notice);
  return mv;
}

/** Gate 1 of a user message (POST …/messages and the chat bridge): the credential broker keeps Claude keys only, so
 *  a chat locked to another engine would spend that engine's own sign-in, shared by everyone and readable by the
 *  agent. → null | {status, error, code}. */
function askChatEngineGate(id, thread) {
  const chatEngine = askChatEngine(id, thread);
  const refusal = brokerEngineRefusal(chatEngine);
  return refusal ? { status: 409, error: `This chat runs on ${engineLabel(chatEngine)}: ${refusal}. Switch it to Claude from the Chat model picker.`, code: 'engine-broker' } : null;
}

/** Gate 2 of a user message: the sender's own provider key for `model` (multi-person broker), never in mock mode.
 *  → Promise<null | {status, error, code}>. */
async function askCredentialGate(req, model) {
  if (mockEnabled({})) return null;
  const refusal = await ctx.brokerStartRefusal(req, [String(model)]);
  return refusal ? { status: 409, error: refusal, code: 'credential-missing' } : null;
}

/** The request a bound chat identity ACTS as: resolveIdentity reads worcaUser.email first,
 *  so actorOf (card actions) and brokerStartRefusal (the bill-to: multi-person broker mode is a shared deployment)
 *  see the operator-mapped worca identity. Never use it for what a turn SEES: that is chatTurnIdentity. */
function chatActorReq(identity) {
  return { headers: {}, worcaUser: { email: identity, provider: 'chat' } };
}

/** signedIn/reader for a chat-bridge turn (cycle-3 review M1): exactly what the browser on THIS deployment passes
 *  on the send route. A shared deployment (askSharedOwner: a verified sign-in or a trusted identity header, and a
 *  non-local owner) → the mapped identity, as that person's browser would carry it. A local or operator install →
 *  a bare request, as the browser there: askViewer null (presets with owner null stay visible, no "me" filters),
 *  askSignedIn the operator name (WORCA_IDENTITY_NAME) or null. */
function chatTurnIdentity(thread, identity) {
  const req = ctx.askSharedOwner(thread) ? chatActorReq(identity) : { headers: {} };
  return { signedIn: askSignedIn(req), reader: ctx.askViewer(req) };
}

/**
 * The ONE turn starter (spec §8.4): the typed-message route and the workflow-card event path both land here.
 * SYNCHRONOUS until the first write — the §6.2.2 guards + the slot reservation run before any await, so two callers
 * cannot interleave (the route's earlier checks are only the fast-path 4xx). Resolves {ok:false,status,error} for the
 * 403/409/429 cases the message route maps to HTTP; {ok:true,…} once the turn is running.
 * @param {{threadId:string, thread:object, ctx:object, model:string, effort:string, text:string,
 *          files?:Array, synthetic?:{notice:string, quiet?:boolean}|null}} o
 *   text      what the MODEL gets as the user message: the typed text, or the `[worca event] …` line (synthetic)
 *   synthetic the user row renders as a notice (never a bubble) and never titles the thread (PD6); quiet: the
 *             transcript shows nothing for it — the divider or the answered card already says it
 */
/** The identity Ask Worca's header shows: resolved like every other attribution, absent for 'local'. */
function askSignedIn(req) {
  const who = resolveIdentity(req);
  return who.source === 'local' ? null : who.name;
}

async function startAskTurn({ threadId: id, thread, ctx: pageCtx, model, effort, text, files = [], synthetic = null, signedIn = null, reader = null, mcpOff = undefined, agentMode = undefined, handsFree = false, client = null, onUserRow = null, chatContext = null, scopeNote = null, supersedes = null, sendId = null, turnOrigin = null, limitsCap = null, noMcp = false }, { features = [] } = {}) {
  // §6.2.2 ATOMIC re-check + slot reservation. Today every await between the
  // top 409/429 pair and here resolves in microtasks (validateModelEffort ->
  // composeCatalog; askBuildCatalog -> three synchronous better-sqlite3
  // reads), so the route is macrotask-atomic and two POSTs cannot interleave
  // (empirically instrumented). The reservation is what keeps that true if
  // any of those readers ever becomes genuinely async: it is synchronous —
  // check-and-set cannot interleave — and runs BEFORE the first write, so a
  // loser leaves no rows.
  const supersedeAt = Date.now();   // one instant for the pre-check and the write's re-check: they cannot disagree on age
  const busy = ctx.askDeleting.has(id) ? { error: 'thread is being deleted' } : ctx.askInFlight(id) ? { error: 'turn in flight' } : supersedes ? ctx.askSupersedePrecheck(id, supersedes, { now: supersedeAt }) : null;   // + a voice merge (docs/speech.md); its write re-checks in the tx
  if (busy) return { ok: false, status: 409, error: busy.error, ...(busy.code ? { code: busy.code } : {}) };
  // #943: an engine switch can commit while the caller awaited after reading `thread` (a scope change, askEventPick).
  // A turn from that snapshot would run on the engine the chat just left, resume its session and store it again.
  const live = askGetThread(id);
  if (live && askChatEngine(id, live) !== askChatEngine(id, thread)) {   // null before the first reply: nothing to protect yet
    return { ok: false, status: 409, error: 'this chat moved to another engine meanwhile: send your message again', code: 'engine-changed' };
  }
  const surfaces = surfacesOf(thread);   // what this chat has beyond plain Ask (surfaces.mjs)
  const isSurface = (surface) => surfaces.some((s) => s.id === surface);
  const composerMode = isSurface('composer');
  const dChat = isSurface('design') ? designIdForThread(id) : null;   // a chat with a design (designs.thread_id): Ask plus the design kit
  const surfaceMode = surfaces.some((s) => s.locks);   // a page's own chat: no MCP registry, skills, commands or join notice
  // D5 backstop, before anything is stored: an engine Ask does not run on (Cursor). The catalog filter
  // (ask/models.mjs) already makes such a model unknown to validateModelEffort.
  const modelEngine = model ? askTurnEngine(id, thread, model) : null;
  if (model && !modelEngine && engineOfModel(model)) return { ok: false, status: 400, error: `Chat on ${engineLabel(engineOfModel(model))} is unavailable` };
  const budget = budgetStatus();                                                    // P3: the event path needs the same gate the route head applies
  if (budget.blocked) return { ok: false, status: 403, error: 'total cost limit reached', budget };
  if (ctx.askRunningCount() >= ASK_LIMITS.turnsGlobal) {
    return { ok: false, status: 429, error: `at most ${ASK_LIMITS.turnsGlobal} turns may run at once` };
  }
  // Freeform chat: a thread mirrored to a chat app (its platform names what that thread can act on, in the prompt).
  const chatConv = conversationForThread(id);
  const chatBound = !!chatConv;
  const prev = ctx.askJobs.get(id);
  if (prev && prev.graceTimer) clearTimeout(prev.graceTimer); // atomic replace of a grace entry (§8.3)
  const job = {
    turn: null, messageId: null, userMessageId: null, // ids filled once the rows exist;
    events: [], seq: 0, status: 'running',            // askHello()/GET inFlight skip a null messageId
    startedAt: new Date().toISOString(), graceTimer: null,
  };
  ctx.askJobs.set(id, job);

  let asstMsg = null;
  let turn;
  let echoAttachments = [], superseded = [], userMsg;
  try {
    if (files.length) askThreadFolder(id, 'att');   // a link in its place refuses the message before anything of it is stored
    // §7.4 — NOTHING is stamped on the row before the 202: the thread stays
    // untitled (the header reads "Ask Worca") until the D13 background title
    // announces itself. titleWasAuto gates that call: a title given at THREAD
    // CREATION is the user's, and the haiku call must never fire for it
    // (§17 Q&A 1). deterministicTitle is only the turn's fallback for an
    // empty haiku result (turn.mjs _kickoffTitle), never written here.
    const titleWasAuto = thread.title == null;
    const deterministicTitle = titleWasAuto && !synthetic ? ((dChat && getDesign(dChat)?.title) || capTitleWords(askSanitizeTitle(proseHead(stripIntentLead(text), 80))) || 'New chat') : thread.title;   // a design chat falls back to its design's title
    // P3: a synthetic row keeps the EVENT as its text (buildRestoredPrompt replays it truthfully) and carries the
    // human notice as a block the panel renders instead of a bubble.
    // Ask worca beside the page: the page a message was sent from ("on Run · Diff") leads its blocks; none for
    // an event turn. whereOf is pure, so the row is still written before the first await.
    const where = synthetic ? null : whereOf(pageCtx);
    const whereBlocks = where ? [{ kind: 'where', label: where.label, icon: where.icon }] : [];
    ({ message: userMsg, superseded } = askAppendSupersedingMessage(id, synthetic   // supersedes null = a plain append
      ? { role: 'user', text, blocks: [{ kind: 'notice', synthetic: true, ...(synthetic.quiet ? { quiet: true } : {}), ...(synthetic.event ? { event: synthetic.event } : {}), text: synthetic.notice }] }
      : { role: 'user', text, ...(whereBlocks.length ? { blocks: whereBlocks } : {}) }, supersedes, { now: supersedeAt }));
    // Writes. Store the LAST context + model/effort on the thread (§6.5 tail, D8), AFTER the user row: a voice merge
    // the write's re-check refuses then leaves the thread as it was.
    // `pageCtx` (pin-merged) rather than cv.context: the stored row is what restores
    // the selector on reopen and what the MCP child reads for tool defaulting.
    // The engine is stored with the model (#635): a chat stays on it even if its model later leaves the catalog.
    askUpdateThread(id, { context: pageCtx, model, effort, engine: modelEngine || 'claude', ...(mcpOff !== undefined ? { mcpOff } : {}), ...(agentMode !== undefined ? { agentMode } : {}) });
    job.userMessageId = userMsg.id;
    // Freeform chat (M4): the caller records where this row came from BEFORE any listener can see it — the broadcast
    // below wakes the chat bridge's reconciler on another queue, and enqueueChatWork runs an idle queue on the next
    // microtask. Synchronous; a hook failure never fails the turn.
    if (typeof onUserRow === 'function') {
      try { onUserRow(userMsg); } catch (e) { console.error(`[worca-ui] onUserRow failed: ${e && e.message ? e.message : e}`); }
    }
    const attRows = files.map((f) => askAddAttachment(id, userMsg.id, { name: f.name, kind: f.kind, mime: f.mime, text: f.text, data: f.data }));
    // Freeform chat (discord-chat 0.4.0): the quoted reply / history and the files left out ride the row as ONE block,
    // apart from the person's words (the title, the restored prompt and the engine-switch handoff read `text` only).
    const chatBlock = chatContext ? chatContextBlock(chatContext.inbound, {
      saved: attRows.map((a, i) => ({ id: a.id, name: a.name, source: files[i].source || null })).filter((x) => x.source),
      skipped: chatContext.skipped || [] }) : null;
    const chatPlatform = chatContext ? String(chatContext.inbound.platform || 'chat') : null;
    // The decoded binary bodies are on disk now. `files` is captured by this
    // scope's closures (settleJob, the turn listeners, onOutOfTurn) for the whole
    // turn plus jobGraceMs, so up to 100 MB of dead Buffers would otherwise stay
    // reachable per running thread.
    for (const f of files) f.data = null;
    echoAttachments = attRows.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime }));
    // FEAT-21: one frozen `feature` block per attached requirement (A-10): the snapshot the turn prompt reads and the thread keeps.
    const featureBlocks = features.map((f) => ({ kind: 'feature', seq: f.seq, id: f.id, title: f.title, version: f.version,
      criteriaCount: f.criteriaCount, ready: f.ready, markdown: f.markdown }));
    if (attRows.length || chatBlock || featureBlocks.length) {
      // `kind` is the BLOCK kind, so the attachment's own kind rides as attKind
      // (the UI keys image thumbnails off it, #398).
      // P3: keep the synthetic notice in front of the attachment blocks (unreachable today — event turns pass no files — but
      // an unconditional overwrite would silently drop the notice for a future caller).
      askSetMessageBlocks(userMsg.id, [
        ...(synthetic ? [{ kind: 'notice', synthetic: true, ...(synthetic.quiet ? { quiet: true } : {}), ...(synthetic.event ? { event: synthetic.event } : {}), text: synthetic.notice }] : []),
        ...whereBlocks,
        ...(chatBlock ? [chatBlock] : []),
        // A chat file keeps where it came from: the platform, which message (its own, the reply, history) and its link.
        ...attRows.map((a, i) => ({ kind: 'attachment', id: a.id, name: a.name, bytes: a.bytes, attKind: a.kind, mime: a.mime,
          ...(files[i].source ? { origin: { platform: chatPlatform, from: files[i].source.from, link: files[i].source.link ?? null } } : {}) })),
        ...featureBlocks,
      ]);
    }
    ctx.broadcast({ type: 'ask-message', threadId: id, message: askGetMessage(userMsg.id), ...(sendId ? { sendId } : {}) }); if (superseded.length) ctx.broadcast({ type: 'ask-superseded', threadId: id, messageIds: superseded, by: userMsg.id });   // echo for other tabs, then the rows a voice merge hid (not replay-buffered)
    asstMsg = askAppendMessage(id, { role: 'assistant', text: '', status: 'streaming', model, effort, engine: modelEngine || 'claude' });   // #943: per-reply engine
    job.messageId = asstMsg.id;

    // Prompt assembly (§6.5) — the route owns it; the turn only spawns. The header context
    // resolves the project FIRST so the turn can mount its memory (native rules).
    const catalog = await askBuildCatalog();
    const withText = attRows.map((a, i) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime, text: files[i].text }));
    // A quoted message's text file is never inlined like the person's own upload: it is listed (read_attachment), and the
    // chat-context block names it as untrusted.
    const quotedIds = new Set(attRows.filter((a, i) => files[i].quoted === true).map((a) => a.id));
    if (client === 'browser-extension' || quotedIds.size) askMarkReadOutside(id);   // C5: a web page's or another person's text asks first
    const ownSel = askSelectInlineAttachments(withText.filter((a) => !quotedIds.has(a.id)));
    const inline = ownSel.inline;
    const listed = [...ownSel.listed, ...withText.filter((a) => quotedIds.has(a.id))];
    const headerCtx = await ctx.resolveAskContext(id, pageCtx, listed, userMsg.id, { signedIn });
    // Server-stamped, never client-supplied: the browser extension's client (docs/browser-extension.md: its page attachments
    // are untrusted web content) and a pasted link's scopeNote (thread-turns.mjs; this turn only, never stored on the thread).
    Object.assign(headerCtx, client ? { client } : null, scopeNote ? { scopeNote } : null);
    // Context chips: accumulate the project/run/workspace/named page this turn ran in
    // (origin first, deduped; contexts.mjs). Cosmetic — a failure must never fail the turn.
    try { askAddThreadContexts(id, askContextEntries(pageCtx, headerCtx)); } catch (e) {
      console.error(`[worca-ui] ask contexts not recorded: ${e && e.message ? e.message : e}`);
    }
    // Web access (docs/guardrails.md "Web access"): resolved ONCE per turn — local settings ⊕ the pinned project's
    // team policy — so the prompt section, the sub-agent note and the MCP child's tools agree.
    const pinned = chatScopeOf(pageCtx);   // P4: the chat scope, null = No project — proposal default + scope gate
    const web = ctx.askWebAccessFor(id, pageCtx);
    // MCP registry §9.1–9.3: General + the targets in play (the tagged dropdown fallback excluded), minus the chat's
    // picker choices — resolved ONCE per turn, so the per-turn file, the spawn and the prompt section agree.
    // D12: the chat's engine is its (validated, engine-locked) model's. Every chat gets the registry copies its engine
    // can attach (ask/mcp.mjs mcpForEngine): a locked-down chat's lockdown allows them by name beside worca's own server.
    const engine = ASK_ENGINES.includes(modelEngine) ? modelEngine : 'claude';
    const lockedDown = engine !== 'claude';
    // Design P8 (L8.13): every turn claims each design of the chat for the turn's person's agent (else its maker's); a refused claim throws.
    for (const did of dChat ? designIdsForThread(id) : []) ctx.designBuilds.claim(did, { owner: currentOwner() ?? getDesign(did)?.createdBy ?? null });   // every design of the chat: a tool may target any
    // Design P8 (L8.10): a locked-down chat with a design reads its design with worca's file tools: work/ first, then its project.
    let designRoots = null;
    for (const s of lockedDown ? surfaces : []) designRoots ??= await s.readRoots(thread);
    const mcp = surfaceMode || noMcp ? { result: null } : await resolveAskMcp({ ctx: pageCtx, threadId: id, off: mcpOff !== undefined ? mcpOff : thread.mcpOff, model, engine });
    // Skills registry §4.4: the same targets and choices for the skills from sets — resolved ONCE per turn; the turn
    // mounts them and appends the prompt section naming exactly what it wrote (a Codex chat reads them through read_file).
    const skills = surfaceMode || noMcp ? { result: null } : await resolveAskSkills({ ctx: pageCtx, threadId: id, off: mcpOff !== undefined ? mcpOff : thread.mcpOff });
    // Agent mode (#574; worca Chat R5): an Ask chat is ALWAYS in agent mode where the host allows commands at all.
    // The thread's agentMode column and a message's agentMode are still validated and stored — never read here.
    const agentOn = !surfaceMode && ctx.chatAgentModeFor(id, chatBound);
    // Issue 1064 slice 3: the tab tools. Like agent mode, never in a chat bound to a platform conversation: no page or
    // tool panel takes its tabs.
    const tabsOn = !surfaceMode && !chatBound && ctx.askTabsEnabled();
    const widgetsOn = !surfaceMode;   // plan 01 C9: decided once per turn (the tools, the section, the line); the workflow editor's chat has none
    const systemPrompt = composerMode ? await ctx.askComposerSystemPromptFor(catalog, { web, engine })
      : await ctx.askSystemPromptFor(catalog, { web, mcp: noMcp ? null : await askMcpPromptInput(mcp), commands: agentOn, engine, tabs: tabsOn && ctx.toolPanelOn(), design: tabsOn && ctx.askDesignHandoff(id) && !dChat,
        designChat: !!dChat, designPictures: designPicturesReady(), chat: chatConv ? { platform: chatConv.platform } : null, widgets: widgetsOn });
    // Shared terminal: what the user ran in this chat's Ask tabs since its last user turn (their commands never wake
    // the chat; an event turn leaves them for the next user turn).
    if (!synthetic && !chatBound && ctx.askCommandsEnabled()) headerCtx.personCommands = ctx.askCommands.takePersonCommands(id);
    if (tabsOn && ctx.toolPanelOn()) headerCtx.tabs = ctx.tabTools.headerTabs(id);
    if (widgetsOn) headerCtx.widgets = widgetHeaderFacts(id);
    const header = askBuildContextHeader(headerCtx);
    // The open canvas rides the composer chat's turn prompt (never the 1 KB context header, which clips); a chat with a
    // design gets its [design chat] block (the design, its plan, the open build and the pins) the same way.
    const surfaceBlock = surfaces.length ? await surfaces[0].promptBlock(askGetThread(id)) : '';
    const prompt = askBuildTurnPrompt(surfaceBlock ? `${header}\n\n${surfaceBlock}` : header, text, inline,
      chatBlock ? askRenderChatContextPrompt(chatBlock) : '', askRenderAttachedRequirementsPrompt(featureBlocks),
      { spoken: handsFree === true && !synthetic, supersedes: superseded.length > 0 });
    const prior = askListMessages(id).filter((m) => m.seq < userMsg.seq && !m.supersededBy);   // rows a voice merge hid stay out
    const restoredPrompt = askBuildRestoredPrompt(prior, prompt);
    // #943: no provider session but replies already — the first turn after an engine switch, or after a failed resume
    // cleared the session — starts fresh WITH the transcript (text plus one line per tool call, card, run, attachment;
    // never a tool's output), cut to the model's budget.
    const handoff = askNeedsHandoff(thread, prior)
      ? askBuildHandoffPrompt(prior, prompt, { to: engine, maxChars: askHandoffBudgetChars(await askContextTokens(model)) })
      : null;
    const attachmentNames = {};
    for (const a of askListAttachments(id)) attachmentNames[a.id] = a.name;

    // A shared sign-in's name: the MCP child reads/marks notifications per person (step 3); Away mode
    // switches are attributed to it.
    const turnReader = reader || (thread.createdBy && ctx.askSharedOwner(thread) ? thread.createdBy : null);
    const turnWho = resolveIdentity(turnReader ? chatActorReq(turnReader) : { headers: {} });   // C5: what a run it starts records (identity.mjs callerStartOrigin)
    const origin = turnOrigin || (synthetic ? 'event' : 'person');
    // An event turn makes no title call and no suggestion call; a title the person or a design gave is never replaced.
    const helpers = turnHelperFlags({ synthetic: !!synthetic, titleWasAuto });   // the row seq is no input: a notice may come first
    // A translated-API model stored without vision gets only an image's name (an Anthropic passthrough sends the image): say so at the top of the reply.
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
      firstTurn: helpers.firstTurn, // P3: an event never titles the thread (D13 guard kept)
      firstText: text,
      deterministicTitle,
      pinnedScope: pinned,                          // #397: proposal defaulting + mismatch flag
      web,
      mcp: mcp.result,
      skills: skills.result,
      agentMode: agentOn,
      composer: composerMode ? ((askGetThread(id) || {}).composer || null) : null,
      design: !!dChat,
      ...(designRoots ? { designRoots } : {}),
      widgets: widgetsOn, turnOrigin: origin, limitsCap,   // D4: a person's message, else an event
      suggest: helpers.suggest,                     // ask-suggestion: a user's message only — an event turn suggests nothing
      ...(lockedDown ? {
        engine,
        // D16: this message's images ride the turn on an engine that takes them (`codex exec -i`); the route refused
        // what the engine cannot take (engine-switch.mjs chatAttachRefusal).
        ...(ENGINES[engine].chat.images ? { images: attRows.filter((a) => a.kind === 'image').map((a) => askAttachmentPath(id, a.id)).filter(Boolean) } : {}),
      } : {}),
      timeZone: pageCtx.timeZone || (thread.context && thread.context.timeZone) || null,   // scheduled runs: the user's clock
      memoryProject: headerCtx.project ? { key: headerCtx.project.key, name: headerCtx.project.name || '' } : null,   // native-rules revision: the turn mounts global + this project through --add-dir
      mock: mockEnabled({}) ? { card: ctx.mockAskCard(pageCtx, text, catalog) } : null, // R-F
      attachmentNames,
      deps: {
        // Agents under their own users (agent-pool.mjs): the chat runs as the person's agent
        // user and its worca tools run here, through the relay. null = the classic MCP child.
        agentRelay: agentIdentity() ? (o) => ctx.askAgentRelay({ ...o, engine }) : null,
        commandBridge: ctx.askCommandBridge,                     // #574: null unless agent mode can work here
        proxyBridge: ctx.askProxyBridge,                         // the corporate proxy bridge: null for an agent caller
        tabsBridge: tabsOn ? ctx.askTabBridge : null,   // issue 1064 slice 3: the tab tools
        onFrame: ctx.stampAskFrames(id, job),
        onOutOfTurn: (f) => ctx.broadcast({ ...f, threadId: id }),
        onCommentMutation: ({ runId }) => { ctx.emitDiffCommentsChanged(runId); },
        onWorktreeMutation: () => { ctx.emitAskWorktrees(id); },
        // §9.1 (D17): at turn end, name the copies a worktree opened this turn brings into the next one.
        // A Codex chat's notice names only the skills that join (#635): it starts no copy.
        mcpJoinNotice: surfaceMode || noMcp ? () => '' : () => askMcpJoinNotice({ before: { ...mcp, skills: skills.result }, ctx: pageCtx, threadId: id, off: askGetThread(id)?.mcpOff ?? null, model, engine }),
        // A remember/forget in the MCP child is the same scope change a REST write makes (B29).
        // The key is parsed out of worca's OWN tool result, never written by the model; shape-check
        // it anyway before it rides a broadcast (I2-#22).
        onMemoryMutation: (e) => ctx.askMemoryMutation({ ...e, threadId: id }),
        // A save_script in the MCP child is the same change a REST write makes (spec §3.3):
        // the open Scripts tabs drop their list and the composer marks its script list dirty.
        onScriptMutation: () => { ctx.emitChanged('scripts-changed', 'updated'); },
        // A set_widgets that changed the column (the tool child's or the relay's): the open column re-reads it.
        onWidgetMutation: ({ rev }) => { ctx.broadcast({ type: 'ask-widgets', threadId: id, rev }); },
        trackRun: (input, { pin } = {}) => ctx.askTrackRun(id, input, pin ?? null),
        // #911 slice 2: the Command summaries helper job for a command card the chat left without a summary.
        summariseCommand: (c) => { void summariseCommandCard({ threadId: id, ...c },
          { enabled: commandSummariesOpen, summariser: commandSummariser, flipCard: ctx.flipCard, broadcast: ctx.broadcast }); },
        // set_away_now / set_run_away_mode and (worca Chat P2) the chat's act-then-undo tools: askChatTurnDeps.
        ...ctx.askChatTurnDeps(turnReader),
        // Design P5: a start_design_build / change_design result hands over to the engine, billed to the chat's person.
        ...(dChat ? { designAction: (req, o = {}) => ctx.designChatActions.apply(req, { ...o, by: turnReader || thread.createdBy || 'local' }) } : {}),
        resolveMentions: ctx.resolveAskMentions, ...(ctx.askTitleGenerator ? { generateTitle: ctx.askTitleGenerator } : {}),
        // Chat flow C5: the proposals of this reply start by themselves when C2 says so, as the turn's person.
        ...turnStartDeps(ctx.autoStarter, { threadId: id, origin, mode: () => chatPrefs().runStart, channel: chatBound,
          outsideBefore: chatReadOutside(askGetThread(id), prior), viewer: turnReader, actor: turnWho.name, actorSource: turnWho.source }),
        // pause / resume / skip / mark-read in the MCP child: the Schedules page and the badges repaint.
        onScheduleMutation: () => { ctx.emitChanged('schedules-changed', 'ask'); ctx.emitChanged('notifications-changed'); },
      },
    });
    job.turn = turn;
  } catch (err) {
    // A write/assembly failure must release the reserved slot and never leave
    // a `streaming` row for the boot sweep to find.
    if (ctx.askJobs.get(id) === job) ctx.askJobs.delete(id);
    if (asstMsg) {
      try {
        askFinishMessage(asstMsg.id, {
          text: '', blocks: [{ kind: 'notice', text: 'failed to start the turn' }],
          status: 'error', reason: null, usage: null, costUsd: null, durationMs: null,
        });
      } catch { /* thread gone */ }
    }
    const refused = err?.code === 'supersede-refused' || err?.code === 'CHAT_FOLDER';   // 409, nothing written: the supersede re-check in the write's tx, or a link in place of the chat's files folder
    return { ok: false, status: refused ? 409 : 500, error: errorResponse(err).body.error, ...(refused ? { code: err.code } : {}) };
  }
  const settleJob = (status) => {
    if (ctx.askJobs.get(id) !== job) return;
    job.status = status;
    job.graceTimer = setTimeout(() => {
      if (ctx.askJobs.get(id) === job) ctx.askJobs.delete(id);
    }, ASK_LIMITS.jobGraceMs);
    job.graceTimer.unref?.();
    // P3 (PD5/PD26): the workflow-card events that arrived while this turn ran start now — status is already terminal,
    // so askInFlight() is null and the starter's own reservation succeeds; the started turn's settleJob continues the chain.
    Promise.resolve().then(() => ctx.drainAskDeferred(id)).then(() => ctx.runEvents.runEventsSlotFreed()).catch((e) => console.error(`[worca-ui] deferred ask turn failed: ${e && e.message ? e.message : e}`));   // plan 06 C12: then the woken turns a full slot held
  };
  turn.on('done', () => settleJob('done'));
  turn.on('error', () => settleJob('error'));
  // Fire-and-forget with a backstop (startAgentGen shape) — run() never throws.
  Promise.resolve()
    .then(() => turn.run())
    .catch((err) => {
      console.error(`[worca-ui] ask turn crashed: ${err && err.message ? err.message : err}`);
      settleJob('error');
    });
  return { ok: true, job, userMessageId: job.userMessageId, assistantMessageId: job.messageId, attachments: echoAttachments, superseded };
}
/** The text of the system row that marks a switch (and that the handoff transcript then carries). */
const askEngineSwitchText = (from, to) => `Switched from ${engineLabel(from)} to ${engineLabel(to)}`;

/** A model's context in tokens (model-tiers.mjs modelFacts; null = unknown, which handoffBudgetChars reads as 200k). */
async function askContextTokens(model) {
  try {
    const f = modelFacts(await listModels('')).find((x) => x.id === model) || modelFacts([{ id: model }])[0];
    return f ? f.context : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Command summaries (#911 slice 2, flag commandSummaries): a chat command the chat gave no summary gets one from
// the Models page's Command summaries helper job — the redacted command alone, cached per process.
// ---------------------------------------------------------------------------
const commandSummariser = createCommandSummariser({
  pickModel: async () => resolveNamingModel(await modelForJob('commandSummary'), await listModels(''), modelCostConfig),   // a refusal: no model, no summary
  onCost: (c) => { try { recordUtilityCost('commandSummary', c); } catch { /* a ledger write never fails a summary */ } },
});
/** Read before the call and after the answer: the Labs flag, the person's Settings › Chat switch, no mock, the cost limit not reached. */
const commandSummariesOpen = () => commandSummariesWanted({ flag: flagEnabled('commandSummaries'),
  summariseCommands: chatPrefs().summariseCommands, mock: mockEnabled({}), blocked: budgetStatus().blocked });

return {
  askChatEngine, askTurnEngine, askEventPick, askChatEngineGate, askCredentialGate, chatActorReq, chatTurnIdentity, askSignedIn, startAskTurn,
  askEngineSwitchText, askContextTokens,
};
}
