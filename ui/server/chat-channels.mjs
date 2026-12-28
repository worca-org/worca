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
  listScheduled: () => listTickets().map((t) => ({
    id: t.id, title: t.title, runAt: t.runAt, status: t.status, projectDir: t.projectDir,
    when: formatInstant(Date.parse(t.runAt), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
  })),
  runState: (runId) => { try { return ctx.runs.get(runId)?.orch?.getState() ?? null; } catch { return null; } },
  pendingQuestion: (runId) => ctx.runs.get(runId)?.pendingQuestion ?? null,
  answer: (runId, id, payload, by) => ctx.answerRun(runId, id, payload, by || 'local'),
  direct: async (runId, text, platform) => {
    const entry = ctx.runs.get(runId);
    return ctx.postDirection(entry ? (entry.pipelineId || entry.id) : runId, text, `chat:${platform || 'chat'}`);
  },
  stop: (runId, by) => ctx.stopRun(runId, by || 'local'),
  stopPaused: async (pipelineId, by) => {
    try { return await ctx.stopPausedPipeline(pipelineId, by || 'local'); }
    catch (err) { return { ok: false, code: err?.code || null, error: errText(err) }; }
  },
  pause: (runId, by) => ctx.pauseRun(runId, by || 'local'),
  resume: async (pipelineId, by, { engine = null } = {}) => {
    try { return await ctx.resumeRun(pipelineId, { by: by || 'local', ...(engine ? { engine } : {}) }); }
    catch (err) {
      return { ok: false, error: err?.body?.error || err?.message || String(err),
        ...(err?.body?.code ? { code: err.body.code } : {}), ...(err?.body?.overridable ? { overridable: true } : {}) };
    }
  },
  history: async ({ limit = 50 } = {}) => (await listAllPipelines({ limit, lite: true })) || [],
  listProjects: async () => (await listProjects()).map((p) => ({ name: p.name || path.basename(p.path || ''), path: p.path })),
};

const chatRefusals = new Map();

const chatRouter = createCommandRouter({
  actions: chatActions,
  chatContext,
  logger: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
  onRefused: ({ plugin, channelId, chatId, command }) => {
    chatRefusals.set(`${plugin}/${channelId}`, { chatId, command, at: new Date().toISOString() });
  },
});

const CHAT_QUEUE_MAX = 50;
const chatQueues = new Map();
function enqueueChatWork(key, fn) {
  const q = chatQueues.get(key) || { tail: Promise.resolve(), depth: 0 };
  if (q.depth >= CHAT_QUEUE_MAX) {
    console.error(`[worca-ui] chat queue for ${key} is full (${CHAT_QUEUE_MAX}); dropping inbound work`);
    return q.tail;
  }
  q.depth += 1;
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
      const parent = chatBridge.commandChatId({ plugin, channelId, chatId: msg.chatId });
      if (parent !== msg.chatId) routed = { ...msg, chatId: parent };
    } catch (err) { console.error(`[worca-ui] chat freeform failed: ${err && err.message ? err.message : err}`); return; }
  }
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

const chatReceipts = createReceipts({
  react: (a) => channelHost.react(a),
  log: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
});
const chatBridge = createConversationBridge({
  host: { sendMessage: (a) => channelHost.sendMessage(a), replyInteraction: (a) => channelHost.replyInteraction(a), history: (a) => channelHost.history(a),
    typing: (a) => channelHost.typing(a) },
  receipts: chatReceipts,
  liveStatus: (plugin, channelId) => channelHost.list().find((x) => x.plugin === plugin && x.channelId === channelId)?.capabilities?.liveStatus === true,
  readConfig: (plugin, channelId) => { const e = channelHost.list().find((x) => x.plugin === plugin && x.channelId === channelId); return e ? readPluginConfig(plugin, e.configSchema) : null; },
  linksFor: (threadId) => chatLinksFor(threadId),
  now: () => Date.now(),
  log: (level, msg) => console.error(`[worca-ui] chat ${level}: ${msg}`),
  watch: (threadId) => watchChatThread(threadId),
  ask: {
    createThread: ({ createdBy, scope }) => { const t = askCreateThread({ createdBy }); askUpdateThread(t.id, { context: scopeBody(scope) }); return askGetThread(t.id); },
    deleteThread: (id) => { try { askDeleteThread(id); } catch {} },
    getThread: (id) => askGetThread(id),
    listMessages: (id) => askListMessages(id),
    findCard: (threadId, cardId) => askFindCard(threadId, cardId),
    initialScope: (platform, chatId) => chatInitialScope(platform, chatId),
    threadScope: (id) => chatScopeOf(askGetThread(id)?.context ?? null),
    scopeLabel: async (id) => ctx.askScopeLabel(scopeBody(chatScopeOf(askGetThread(id)?.context ?? null))),
    scopeOptions: () => chatScopeOptions(),
    refreshProjects: () => refreshChatProjectDirs(),
    projectDirOf: (key) => chatProjectDirs.get(key) || null,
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
      let files = [];
      let chatContext = null;
      if (inbound) {
        if (ctx.askInFlight(threadId)) return { ok: false, status: 409, error: 'turn in flight' };
        const fitted = fitChatContext(inbound);
        const engine = ctx.askTurnEngine(threadId, fresh, mv.model);
        const got = await fetchChatFiles(fitted, {
          fetchFn: ctx.chatFileFetch,
          fetchRef: (ref, o) => channelHost.fetchFile({ plugin: inbound.plugin, channelId: inbound.channelId, ref: ref.ref, ...o }),
          allowedHosts: chatAttachmentHosts(inbound.plugin, inbound.channelId),
          refuse: (cls, name) => { const r = chatAttachRefusal({ engine, kind: cls.kind, pdf: cls.mime === 'application/pdf' }); return r ? `${r}: ${name}` : null; },
          log: (level, m) => console.error(`[worca-ui] chat ${level}: ${m}`),
        });
        files = got.files;
        chatContext = { inbound: fitted, skipped: got.skipped };
      }
      if (fresh.archivedAt) askSetArchived(threadId, false);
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
    stopTurn: (id) => { const job = ctx.askInFlight(id); try { job?.turn?.stop?.(); } catch {} },
  },
});
function chatAttachmentHosts(plugin, channelId) {
  const e = channelHost.list().find((x) => x.plugin === plugin && x.channelId === channelId);
  return Array.isArray(e?.attachmentHosts) ? e.attachmentHosts : [];
}

function chatLinksFor(threadId) {
  let base = null;
  for (const e of channelHost.list()) {
    if (e.capabilities?.interactive !== true) continue;
    const raw = String(readPluginConfig(e.plugin, e.configSchema)?.worcaUrl || '').trim();
    if (!raw) continue;
    try { const u = new URL(raw); if (u.protocol === 'https:' || u.protocol === 'http:') base = raw.replace(/\/+$/, ''); } catch {}
    break;
  }
  return { thread: base ? `${base}/#chat/${threadId}` : null, run: base ? (id) => `${base}/#running/${id}` : null };
}

async function chatScopeOptions() {
  return scopeSelectOptions({ projects: await listProjects(), workspaces: await listWorkspaces() });
}

async function chatScopeFromValue(v) {
  if (v === 'none') return { pinned: false };
  if (typeof v === 'string' && v.startsWith('p:')) { const key = v.slice(2); return (await listProjects()).some((p) => p.key === key) ? { pinned: true, projectKey: key } : undefined; }
  if (typeof v === 'string' && v.startsWith('w:')) { const id = v.slice(2); return (await readWorkspace(id)) ? { pinned: true, workspaceId: id } : undefined; }
  return undefined;
}

async function chatInitialScope(platform, chatId) {
  const name = chatCtx().get(`${platform}:${chatId}`)?.active_project;
  if (!name) return null;
  const p = (await listProjects()).find((x) => x.name === name || x.key === name);
  return p ? { pinned: true, projectKey: p.key } : null;
}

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
    if (f.type === 'ask-block' || f.type === 'ask-delta') {
      try { chatBridge.progress(conversationForThread(threadId), f); } catch {}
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
    try { ctx.broadcast({ type: 'channel-status', ...ev }); } catch {}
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
