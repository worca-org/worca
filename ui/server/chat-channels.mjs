// ui/server/chat-channels.mjs — the chat apps a plugin connects (Telegram, Discord, …): the commands and messages that come
// in, the Worca chats bound to a channel, and the notices that go out.
import path from 'node:path';
import { listAllPipelines } from '../../src/core/runs/run-history.mjs';
import { listProjects } from '../../src/core/projects.mjs';
import { chatPrefs } from '../../src/core/settings.mjs';
import {
  createThread as askCreateThread, getThread as askGetThread, updateThread as askUpdateThread, deleteThread as askDeleteThread,
  listMessages as askListMessages, findCard as askFindCard, setArchived as askSetArchived,
} from '../../src/core/ask/store.mjs';
import { chatAttachRefusal } from '../../src/shared/engine-switch.mjs';
import { createConversationBridge } from '../../src/core/chat/conversation-bridge.mjs';
import { fetchChatFiles, fitChatContext } from '../../src/core/chat/inbound-context.mjs';
import { createReceipts, commandOutcome } from '../../src/core/chat/receipts.mjs';
import { conversationForThread, listActiveConversations } from '../../src/core/chat/conversations.mjs';
import { scopeSelectOptions } from '../../src/core/chat/card-render.mjs';
import { chatScopeOf, withChatScope, scopeBody } from '../../src/core/ask/scope.mjs';
import { listWorkspaces, readWorkspace } from '../../src/core/workspaces.mjs';
import { readPluginConfig } from '../../src/core/plugin-config.mjs';
import { createChannelHost } from '../../src/core/chat/channel-host.mjs';
import { createCommandRouter } from '../../src/core/chat/command-router.mjs';
import { createChatContext } from '../../src/core/chat/chat-context.mjs';
import { createNotifier } from '../../src/core/chat/notifier.mjs';
import { listTickets } from '../../src/core/scheduler.mjs';
import { formatInstant } from '../../src/shared/schedule/recurrence.mjs';
import { errorResponse } from '../routes/http.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createChatChannels(ctx) {
// ---------------------------------------------------------------------------
// Chat connectivity (chat-connectivity-design.md): persistent channel workers
// + inbound command router. Workers are dumb transports; every command
// resolves here against the runs Map / DB through chatActions.
// ---------------------------------------------------------------------------
// Lazy: worcaHome() must not resolve at import time (tests import the app
// before their temp WORCA_HOME hook runs); the file loads on first chat use.
let _chatContext = null;
const chatCtx = () => (_chatContext ??= createChatContext());
const chatContext = {
  get: (k) => chatCtx().get(k),
  set: (k, patch) => chatCtx().set(k, patch),
  isMuted: (k) => chatCtx().isMuted(k),
  incrementMuted: (k) => chatCtx().incrementMuted(k),
};

const chatActions = {
  listRuns: () => ctx.summarizeRuns(),
  // Waiting + missed tickets, soonest first, with the time in this server's zone.
  listScheduled: () => listTickets().map((t) => ({
    id: t.id, title: t.title, runAt: t.runAt, status: t.status, projectDir: t.projectDir,
    when: formatInstant(Date.parse(t.runAt), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
  })),
  runState: (runId) => { try { return ctx.runs.get(runId)?.orch?.getState() ?? null; } catch { return null; } },
  pendingQuestion: (runId) => ctx.runs.get(runId)?.pendingQuestion ?? null,
  // `by` = the chat actor ("ada via Slack", identity.mjs chatActor): attribution text only.
  answer: (runId, id, payload, by) => ctx.answerRun(runId, id, payload, by || 'local'),
  direct: async (runId, text, platform) => {
    // A run that has left the Map is not unknown — it is in the DB, and if it is
    // paused its inbox is replayed on resume, which is exactly what postDirection
    // resolves from the row. Requiring the Map entry made chat refuse what the
    // HTTP route accepts, for every run outside it. postDirection answers null on
    // a row that really is gone, which the caller already reports properly.
    const entry = ctx.runs.get(runId);
    return ctx.postDirection(entry ? (entry.pipelineId || entry.id) : runId, text, `chat:${platform || 'chat'}`);
  },
  stop: (runId, by) => ctx.stopRun(runId, by || 'local'),
  // A paused run (chat `/stop *<ref>` on a History row): the same stop the UI's button runs.
  stopPaused: async (pipelineId, by) => {
    try { return await ctx.stopPausedPipeline(pipelineId, by || 'local'); }
    catch (err) { return { ok: false, code: err?.code || null, error: errText(err) }; }
  },
  pause: (runId, by) => ctx.pauseRun(runId, by || 'local'),
  // The long chain of budget/worktree/double-resume guards lives in resumeRun();
  // call it in-process. (It used to be reached by POSTing to 127.0.0.1:PORT — a
  // loopback self-fetch that breaks under WORCA_HOST and can hit another instance.)
  resume: async (pipelineId, by, { engine = null } = {}) => {
    try { return await ctx.resumeRun(pipelineId, { by: by || 'local', ...(engine ? { engine } : {}) }); }
    catch (err) {
      return { ok: false, error: err?.body?.error || err?.message || String(err),
        ...(err?.body?.code ? { code: err.body.code } : {}), ...(err?.body?.overridable ? { overridable: true } : {}) };
    }
  },
  // Chat reads only DB fields (id/title/status/cost/activeMs/pauseReason), so bound the
  // rows in SQL and skip git enrichment — /status no longer spawns 2 git procs per pipeline.
  history: async ({ limit = 50 } = {}) => (await listAllPipelines({ limit, lite: true })) || [],
  listProjects: async () => (await listProjects()).map((p) => ({ name: p.name || path.basename(p.path || ''), path: p.path })),
};

// "plugin/channelId" -> the latest command a NON-allow-listed chat sent. Settings
// shows it, so "my /approve did nothing" has a visible reason and the id to add.
// In memory only (a diagnostic; the next refused command re-populates it).
const chatRefusals = new Map();

const chatRouter = createCommandRouter({
  actions: chatActions,
  chatContext,
  logger: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
  onRefused: ({ plugin, channelId, chatId, command }) => {
    chatRefusals.set(`${plugin}/${channelId}`, { chatId, command, at: new Date().toISOString() });
  },
});

// Same-chat commands must run strictly in order: a batched ['/use beta','/runs']
// from one getUpdates poll otherwise interleaves (stale reads, replies out of
// order). One promise chain per chatKey; depth-capped (there is NO host-side
// inbound bound — a Telegram poll can hand over 100 updates at once, and the
// allowlist is only applied inside the router, after enqueue); the catch is
// mandatory — nobody awaits this chain, so a rejected tail is an unhandled
// rejection that kills the process under Node's default flag.
const CHAT_QUEUE_MAX = 50;          // per chat; a flood past this is dropped, not buffered
const chatQueues = new Map();       // key -> { tail, depth }
function enqueueChatWork(key, fn) {
  const q = chatQueues.get(key) || { tail: Promise.resolve(), depth: 0 };
  if (q.depth >= CHAT_QUEUE_MAX) {
    console.error(`[worca-ui] chat queue for ${key} is full (${CHAT_QUEUE_MAX}); dropping inbound work`);
    return q.tail;
  }
  q.depth += 1;
  // prev.then(fn, fn): run even after a prior failure (fn takes no arguments,
  // so the previous error is discarded — do not give fn a parameter).
  const tail = q.tail.then(fn, fn).catch((err) => {
    console.error(`[worca-ui] chat work failed: ${err && err.message ? err.message : err}`);
  }).finally(() => {
    q.depth -= 1;
    if (chatQueues.get(key) === q && q.depth === 0) chatQueues.delete(key);
  });
  q.tail = tail;
  chatQueues.set(key, q);
  return tail;
}

async function handleChatInbound({ plugin, channelId, platform, msg }) {
  const entry = channelHost.list().find((e) => e.plugin === plugin && e.channelId === channelId);
  if (!entry) return;
  const interactive = entry.capabilities.interactive === true;
  let routed = msg;
  if (interactive) {
    try {
      if (await chatBridge.handleMessage({ plugin, channelId, platform, msg })) return;
      // A command typed in a bound thread acts for the thread's PARENT channel (allowlist, /use context).
      const parent = chatBridge.commandChatId({ plugin, channelId, chatId: msg.chatId });
      if (parent !== msg.chatId) routed = { ...msg, chatId: parent };
    } catch (err) { console.error(`[worca-ui] chat freeform failed: ${err && err.message ? err.message : err}`); return; }
  }
  // A command gets the same receipt as a freeform message (interactive channels only), and only once the router has
  // accepted it (allowed chat, allowed sender, known command): never for chatter, refusals or unknown commands. The
  // mark lives on the message itself, so it uses msg.chatId (a thread), never the routed parent.
  const meta = msg.meta && typeof msg.meta === 'object' ? msg.meta : {};
  const mark = interactive && meta.messageId ? { plugin, channelId, chatId: String(msg.chatId), messageId: String(meta.messageId) } : null;
  let accepted = false;
  let replyMsg;
  try {
    replyMsg = await chatRouter.handleIncoming({ plugin, channelId, platform, channelConfig: readPluginConfig(plugin, entry.configSchema), msg: routed,
      onAccepted: () => { accepted = true; chatReceipts.ack(mark); } });
  } catch (err) {
    console.error(`[worca-ui] chat inbound failed: ${err && err.message ? err.message : err}`);
    if (accepted) chatReceipts.settle(mark, 'fail');
    return;
  }
  if (!replyMsg) { if (accepted) chatReceipts.settle(mark, 'ok'); return; }
  try {
    await channelHost.sendMessage({ plugin, channelId, chatId: msg.chatId, message: replyMsg });
    if (accepted) chatReceipts.settle(mark, commandOutcome(replyMsg));
  } catch (err) {
    console.error(`[worca-ui] chat reply delivery failed: ${err && err.message ? err.message : err}`);
    if (accepted) chatReceipts.settle(mark, 'fail');
  }
}

/** The bot's own reaction on each accepted inbound message (⏳ → ✅ / ❌ / ⏹️ / none), interactive channels only.
 *  Memory only: a restart mid-turn can leave a stale ⏳ (plugins/discord-chat/README.md). */
const chatReceipts = createReceipts({
  react: (a) => channelHost.react(a),
  log: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
});
const chatBridge = createConversationBridge({
  host: { sendMessage: (a) => channelHost.sendMessage(a), replyInteraction: (a) => channelHost.replyInteraction(a), history: (a) => channelHost.history(a),
    typing: (a) => channelHost.typing(a) },
  receipts: chatReceipts,
  // Live status messages (discord-chat 0.5.0): only a channel whose manifest declares capabilities.liveStatus.
  liveStatus: (plugin, channelId) => channelHost.list().find((x) => x.plugin === plugin && x.channelId === channelId)?.capabilities?.liveStatus === true,
  readConfig: (plugin, channelId) => { const e = channelHost.list().find((x) => x.plugin === plugin && x.channelId === channelId); return e ? readPluginConfig(plugin, e.configSchema) : null; },
  linksFor: (threadId) => chatLinksFor(threadId),
  now: () => Date.now(),
  log: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
  watch: (threadId) => watchChatThread(threadId),
  ask: {
    createThread: ({ createdBy, scope }) => { const t = askCreateThread({ createdBy }); askUpdateThread(t.id, { context: scopeBody(scope) }); return askGetThread(t.id); },
    deleteThread: (id) => { try { askDeleteThread(id); } catch { /* best effort */ } },
    getThread: (id) => askGetThread(id),
    listMessages: (id) => askListMessages(id),
    findCard: (threadId, cardId) => askFindCard(threadId, cardId),
    initialScope: (platform, chatId) => chatInitialScope(platform, chatId),
    threadScope: (id) => chatScopeOf(askGetThread(id)?.context ?? null),
    // M3: askScopeLabel is async and reads the PATCH shape ({pinned, projectKey|workspaceId}).
    scopeLabel: async (id) => ctx.askScopeLabel(scopeBody(chatScopeOf(askGetThread(id)?.context ?? null))),
    scopeOptions: () => chatScopeOptions(),
    refreshProjects: () => refreshChatProjectDirs(),
    projectDirOf: (key) => chatProjectDirs.get(key) || null,
    // A Discord message is a first-class USER turn (review M2): the send route's gates and its un-archive, as the
    // bound identity; its signedIn/reader exactly as the browser on this deployment (chatTurnIdentity, cycle-3 M1).
    // Only the scope (and the stored time zone) rides along, never the browser's last page context (review m3).
    startTurn: async ({ threadId, text, actor, onUserRow, inbound = null }) => {
      const thread = askGetThread(threadId);
      if (!thread) return { ok: false, status: 404, error: 'thread not found' };
      if (ctx.askDeleting.has(threadId)) return { ok: false, status: 409, error: 'thread is being deleted' };
      const engineGate = ctx.askChatEngineGate(threadId, thread);
      if (engineGate) return { ok: false, ...engineGate };
      const mv = await ctx.askEventPick(threadId, thread);
      if (!mv) return { ok: false, status: 503, error: 'no model available' };
      const credGate = await ctx.askCredentialGate(ctx.chatActorReq(actor), mv.model);
      if (credGate) return { ok: false, ...credGate };
      const fresh = askGetThread(threadId) || thread;
      const tz = fresh.context && typeof fresh.context.timeZone === 'string' ? { timeZone: fresh.context.timeZone } : {};
      const pageCtx = withChatScope(tz, chatScopeOf(fresh.context ?? null));
      // Chat context (discord-chat 0.4.0): after every gate, before the turn, the files are downloaded from the plugin's
      // declared hosts only, under the chat caps, each validated like an upload; what this chat's engine cannot view is
      // listed, not stored (the route's own refusal). A failure never blocks the turn: the file is listed with a note.
      let files = [];
      let chatContext = null;
      if (inbound) {
        if (ctx.askInFlight(threadId)) return { ok: false, status: 409, error: 'turn in flight' };   // no downloads for a 409
        const fitted = fitChatContext(inbound);
        const engine = ctx.askTurnEngine(threadId, fresh, mv.model);
        const got = await fetchChatFiles(fitted, {
          fetchFn: ctx.chatFileFetch,
          // Files a plugin announced by opaque ref: its worker downloads them with its own credential (never the host).
          fetchRef: (ref, o) => channelHost.fetchFile({ plugin: inbound.plugin, channelId: inbound.channelId, ref: ref.ref, ...o }),
          allowedHosts: chatAttachmentHosts(inbound.plugin, inbound.channelId),
          refuse: (cls, name) => { const r = chatAttachRefusal({ engine, kind: cls.kind, pdf: cls.mime === 'application/pdf' }); return r ? `${r}: ${name}` : null; },
          log: (level, m) => console.error(`[worca-ui] chat ${level}: ${m}`),
        });
        files = got.files;
        chatContext = { inbound: fitted, skipped: got.skipped };
      }
      if (fresh.archivedAt) askSetArchived(threadId, false);   // as the route: a message brings an archived chat back
      return ctx.startAskTurn({ threadId, thread: fresh, ctx: pageCtx, model: mv.model, effort: mv.effort, text,
        ...ctx.chatTurnIdentity(fresh, actor), onUserRow, ...(inbound ? { files, chatContext } : {}) });
    },
    applyCard: (a) => ctx.invokeAskCard(a),
    takeDeferredReply: (cardId) => { const v = ctx.askDeferredReplies.get(cardId) || null; if (v) ctx.askDeferredReplies.delete(cardId); return v; },
    startRun: ({ body, actor }) => ctx.invokeStartRun(body, null, { startedBy: actor }),
    switchScope: async ({ threadId, value }) => {
      const scope = await chatScopeFromValue(value);
      if (scope === undefined) return { ok: false, status: 400, error: 'unknown scope' };
      try { await ctx.switchThreadScope(threadId, scope, { divider: true }); return { ok: true }; }
      catch (err) {
        const status = { TURN_IN_FLIGHT: 409, BAD_SCOPE: 400, NOT_FOUND: 404 }[err && err.code] || 500;
        return { ok: false, status, error: errorResponse(err).body.error };
      }
    },
    stopTurn: (id) => { const job = ctx.askInFlight(id); try { job?.turn?.stop?.(); } catch { /* best effort */ } },
  },
});
/** The CDN hosts a channel's manifest declares for its message files ([] = no downloads at all). */
function chatAttachmentHosts(plugin, channelId) {
  const e = channelHost.list().find((x) => x.plugin === plugin && x.channelId === channelId);
  return Array.isArray(e?.attachmentHosts) ? e.attachmentHosts : [];
}

/** Open-in-worca links (D15): only an http(s) worcaUrl from the first interactive channel's config. */
function chatLinksFor(threadId) {
  let base = null;
  for (const e of channelHost.list()) {
    if (e.capabilities?.interactive !== true) continue;
    const raw = String(readPluginConfig(e.plugin, e.configSchema)?.worcaUrl || '').trim();
    if (!raw) continue;
    try { const u = new URL(raw); if (u.protocol === 'https:' || u.protocol === 'http:') base = raw.replace(/\/+$/, ''); } catch { /* bad value = none */ }
    break;
  }
  return { thread: base ? `${base}/#chat/${threadId}` : null, run: base ? (id) => `${base}/#running/${id}` : null };
}

/** D12: the header select's options ({options, hidden}); the pure builder caps them at 25. */
async function chatScopeOptions() {
  return scopeSelectOptions({ projects: await listProjects(), workspaces: await listWorkspaces() });
}

/** A select value → the PATCH scope body askValidateScope accepts (M3), or undefined for unknown/stale values. */
async function chatScopeFromValue(v) {
  if (v === 'none') return { pinned: false };
  if (typeof v === 'string' && v.startsWith('p:')) { const key = v.slice(2); return (await listProjects()).some((p) => p.key === key) ? { pinned: true, projectKey: key } : undefined; }
  if (typeof v === 'string' && v.startsWith('w:')) { const id = v.slice(2); return (await readWorkspace(id)) ? { pinned: true, workspaceId: id } : undefined; }
  return undefined;
}

/** A new conversation's scope: the parent chat's `/use` project (a NAME in chat-context.json), when registered. */
async function chatInitialScope(platform, chatId) {
  const name = chatCtx().get(`${platform}:${chatId}`)?.active_project;
  if (!name) return null;
  const p = (await listProjects()).find((x) => x.name === name || x.key === name);
  return p ? { pinned: true, projectKey: p.key } : null;
}

/** Sync project-dir lookup for runBodyFromCard, refreshed right before each Start (listProjects is async). */
const chatProjectDirs = new Map();
async function refreshChatProjectDirs() {
  chatProjectDirs.clear();
  for (const p of await listProjects()) if (p && p.key && p.path && p.exists) chatProjectDirs.set(p.key, p.path);
}

const chatWatched = new Set();
function watchChatThread(threadId) {
  if (chatWatched.has(threadId)) return;
  chatWatched.add(threadId);
  ctx.askBus.on(threadId, (f) => {
    // A running turn's tool rows and text: the live status message's activity (the bridge throttles its edits).
    if (f.type === 'ask-block' || f.type === 'ask-delta') {
      try { chatBridge.progress(conversationForThread(threadId), f); } catch { /* progress is best effort */ }
      return;
    }
    if (f.type !== 'ask-done' && f.type !== 'ask-error' && f.type !== 'ask-message') return;
    const c = conversationForThread(threadId);
    if (!c) return;
    enqueueChatWork(`${c.platform}:${c.chatId}`, () => chatBridge.reconcile(c));
  });
}

const channelHost = createChannelHost({
  logger: (level, msg) => console.error(`[worca-ui] ${msg}`),
  onInbound: (ev) => { enqueueChatWork(`${ev.platform}:${ev.msg.chatId}`, () => handleChatInbound(ev)); },
  onInteraction: (ev) => { enqueueChatWork(`${ev.platform}:${ev.evt.chatId}`, () => chatBridge.handleInteraction(ev)); },
  onStatus: (ev) => {
    try { ctx.broadcast({ type: 'channel-status', ...ev }); } catch { /* pre-listen */ }
    if (ev.state === 'connected') {
      try { for (const c of listActiveConversations({ plugin: ev.plugin, channelId: ev.channelId })) enqueueChatWork(`${c.platform}:${c.chatId}`, () => chatBridge.reconcile(c)); }
      catch (err) { console.error(`[worca-ui] chat reconcile on connect failed: ${err && err.message ? err.message : err}`); }
    }
  },
});

const chatNotifier = createNotifier({
  channelHost,
  getPrefs: chatPrefs,
  chatContext, skipNotice: ctx.runSequences.sequenceNoticeSkip,
  logger: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
});

return {
  chatActions, chatRefusals, chatRouter, enqueueChatWork, handleChatInbound, chatBridge, chatWatched, watchChatThread, channelHost, chatNotifier,
};
}
