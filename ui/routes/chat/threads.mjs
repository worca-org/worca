import { revealLaunch } from '../../../src/core/actions/builtins.mjs';
import { launchAndWatch } from '../../../src/core/actions/launcher.mjs';
import { validateMcpOff } from '../../../src/core/ask/mcp.mjs';
import { validateModelEffort } from '../../../src/core/ask/models.mjs';
import { chatScopeOf, sameScope } from '../../../src/core/ask/scope.mjs';
import { revealTargetFor as askRevealTargetFor } from '../../../src/core/ask/show-files-deps.mjs';
import { isSurfaceMode } from '../../../src/core/ask/thread-modes.mjs';
import { THREAD_SORTS, attachmentPath as askAttachmentPath, setActiveDesign as askSetActiveDesign, countThreads as askCountThreads, createThread as askCreateThread, getAttachment as askGetAttachment, getThread as askGetThread, listAttachments as askListAttachments, listMessages as askListMessages, listRunLinks as askListRunLinks, listThreadIds as askListThreadIds, listThreads as askListThreads, listThreadsPage as askListThreadsPage, readAttachmentText as askReadAttachmentText, setArchived as askSetArchived, setPinned as askSetPinned, updateThread as askUpdateThread, askOutDir, askRoot, findCard as askFindCard, attachmentSourcePath as askAttachmentSourcePath, browserThread } from '../../../src/core/ask/store.mjs';
import { removeAskWorktree as askRemoveWorktree } from '../../../src/core/ask/worktrees.mjs';
import { buildThreadOverview } from '../../../src/core/ask/overview.mjs';
import { roundsOf } from '../../../src/core/run-rounds.mjs';
import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { openArtifactUnder } from '../../../src/core/runs/artifact-index.mjs';
import { readPrState } from '../../../src/core/runs/run-record.mjs';
import { getDb } from '../../../src/core/db.mjs';
import { chatOrigins } from '../../../src/core/chat/conversations.mjs';
import { attachDesignToThread, createDesignThread, designIdForThread, designIdsForThread, designsForThread, selectThreadDesign } from '../../../src/core/design/chat-thread.mjs';
import { DESIGN_ID_RE } from '../../../src/core/design/ids.mjs';
import { getDesign, listDesignsByOrigin } from '../../../src/core/design/store.mjs';
import { flagEnabled } from '../../../src/core/flags.mjs';
import { actorOf } from '../../../src/core/identity.mjs';
import { attachmentDisposition } from '../../../src/core/download-filename.mjs';
import { isInlineServableMime, isOfficePath } from '../../../src/shared/artifact-kinds.mjs';
import { CHAT_BUSY } from '../../../src/shared/chat-busy.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { currentBranch } from '../../../src/core/worktree.mjs';
import { tabScope } from '../../../src/core/tool-tabs-mirror.mjs';
import { badRequest, optStr, sendError } from '../http.mjs';

function scheduleRunIds(threadId, limit) {
  return getDb().prepare(`SELECT id FROM pipelines WHERE schedule_id IN (SELECT id FROM schedules WHERE ask_thread_id = ?)
    AND deleted_at IS NULL ORDER BY started_at DESC LIMIT ?`).all(threadId, limit).map((r) => r.id);
}

function prFixOf(link) {
  if (!link || !link.cardId) return null;
  try { const fix = askFindCard(link.threadId, link.cardId)?.block?.card?.fix; return fix && typeof fix === 'object' ? fix : null; } catch { return null; }
}

const ASK_TEXT_PREVIEW_MAX = 2 * 1024 * 1024;

export function register(app, ctx) {
app.get('/api/ask/threads/:id/commands/:blockId', (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
  const view = ctx.askCommands.view(req.params.blockId);
  if (!view) return res.status(404).json({ error: 'block not found' });
  res.json(view);
});

app.post('/api/ask/threads/:id/terminal', async (req, res) => {
  if (!ctx.requireTerminal(req, res) || !ctx.rejectRawTerminalFields(req, res)) return;
  const id = ctx.askIdParam(res, req.params.id, 'thread'); if (!id) return;
  try {
    const f = await ctx.chatToolFolder(id, req, { member: typeof req.body?.member === 'string' && req.body.member ? req.body.member : null });
    if (f.gone) return res.status(404).json({ error: 'thread not found', code: 'SCOPE_GONE' });
    if (f.error) return res.status(409).json({ error: f.error, code: f.code });
    const branch = await currentBranch(f.dir);
    const session = await ctx.terminals.open({ cwd: f.dir, scope: 'chat', chatId: id, label: !f.worktree && branch ? `${f.label} · ${branch}` : f.label,
      projectKey: f.projectKey, branch, by: actorOf(req), cols: req.body?.cols, rows: req.body?.rows });
    res.status(201).json({ session, warning: null });
  } catch (e) { ctx.terminalError(res, e); }
});

function askWaitingCount(threadId) {
  const set = ctx.askFollowers.get(threadId);
  if (!set) return 0;
  let n = 0;
  for (const f of set) {
    if (f.detached) continue;
    const entry = ctx.liveRunEntry(f.runId);
    if (entry && !ctx.SETTLED_RUN.has(String(entry.status || '')) && entry.pendingQuestion) n += 1;
  }
  return n;
}

app.get('/api/ask/threads', (req, res) => {
  try {
    const raw = Number.parseInt(String(req.query.limit ?? ''), 10);
    const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
    const visibleTo = ctx.askViewer(req);
    const mode = isSurfaceMode(req.query.mode) && !req.worcaExtension ? req.query.mode : 'plain';
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const withOrigins = (rows) => {
      const found = chatOrigins(rows.map((t) => t.id));
      const named = found.size ? ctx.channelHost.list() : [];
      const label = (o) => named.find((e) => e.plugin === o.plugin && e.channelId === o.channelId)?.displayName || null;
      return rows.map((t) => {
        const o = found.get(t.id);
        return decorate(t, o ? { ...o, label: label(o) } : null);
      });
    };
    const decorate = (t, origin) => {
      const trackingRuns = ctx.askTrackingCount(t.id);
      return { ...t, inFlight: !!ctx.askInFlight(t.id), tracking: trackingRuns > 0, trackingRuns, waiting: askWaitingCount(t.id) > 0,
        commands: ctx.askCommands.running(t.id), archived: !!t.archivedAt, scope: chatScopeOf(t.context), origin };
    };
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : null;
    const designsOn = flagEnabled('design');
    const asked = req.query.show === 'designs' && !designsOn ? 'all' : req.query.show;
    const show = ['all', 'needs', 'archived', 'designs'].includes(asked) ? asked : (cursor ? 'all' : null);
    if (show) {
      const sort = THREAD_SORTS.includes(req.query.sort) ? req.query.sort : 'activity';
      const needIds = [...ctx.askFollowers.keys()].filter((tid) => askWaitingCount(tid) > 0);
      const base = { visibleTo, mode, query, designs: req.query.designs === '1' };
      const pageBase = { ...base, designs: show === 'designs' || base.designs };
      const pageShow = show === 'needs' || show === 'designs' ? 'all' : show;
      const page = askListThreadsPage({ ...pageBase, limit, sort, cursor, show: pageShow, ids: show === 'needs' ? needIds : null });
      const counts = {
        all: askCountThreads({ ...base, show: 'all' }),
        needs: askCountThreads({ ...base, show: 'all', ids: needIds }),
        archived: askCountThreads({ ...base, show: 'archived' }),
        ...(designsOn ? { designs: askCountThreads({ visibleTo, mode, query, designs: true, show: 'all' }) } : {}),
      };
      return res.json({ threads: withOrigins(page.threads), cursor: page.cursor, total: counts[show] ?? counts.all, counts });
    }
    const threads = withOrigins(askListThreads({ limit, visibleTo, mode, query }));
    const total = askCountThreads({ visibleTo, mode, query });
    res.json(query ? { threads, total, all: askCountThreads({ visibleTo, mode }) } : { threads, total });
  } catch (err) {
    if (err && err.code === 'BAD_CURSOR') return badRequest(res, 'invalid cursor');
    sendError(res, err);
  }
});

app.delete('/api/ask/threads', async (req, res) => {
  const removed = { threads: 0, worktrees: 0 };
  const failed = [];
  const viewer = ctx.askViewer(req);
  const deleted = [];
  for (const id of askListThreadIds(viewer ? { ownedBy: viewer } : {})) {
    try {
      const r = await ctx.deleteAskThreadFully(id);
      if (r.deleted) {
        deleted.push(id);
        removed.threads += 1;
        removed.worktrees += r.worktrees;
      } else failed.push(id);
    } catch {
      failed.push(id);
    }
  }
  res.json({ ok: true, removed, failed });
  // Why: Without the ids every other person's tab would also drop the chat it shows.
  ctx.broadcast({ type: 'ask-history-cleared', ...(viewer ? { threadIds: deleted } : {}) });
});

app.post('/api/ask/threads', (req, res) => {
  const body = req.body || {};
  if (req.worcaExtension && body.mode !== undefined && body.mode !== null) return res.status(403).json({ error: 'the browser extension creates Ask threads only', code: 'extension-route' });
  let title = null;
  if (body.title !== undefined && body.title !== null && body.title !== '') {
    const wrong = optStr(body, 'title', 120);
    if (wrong) return badRequest(res, wrong);
    title = body.title.trim() || null;
  }
  if (body.mode === 'design') {
    if (!flagEnabled('design')) return res.status(404).json({ error: 'not found' });
    const design = typeof body.designId === 'string' && DESIGN_ID_RE.test(body.designId) ? getDesign(body.designId) : null;
    const viewer = ctx.askViewer(req);
    if (!design || (viewer && design.createdBy && design.createdBy !== viewer)) return res.status(404).json({ error: 'design not found' });
    if (design.threadId && askGetThread(design.threadId)) return res.status(409).json({ error: 'this design already has its chat', threadId: design.threadId });
    const thread = createDesignThread({ design, by: actorOf(req) });
    attachDesignToThread(design.id, thread.id);
    return res.status(201).json({ thread: browserThread(askGetThread(thread.id)) });
  }
  if (body.mode !== undefined && body.mode !== null && body.mode !== 'composer') return badRequest(res, 'mode must be "composer"');
  const thread = askCreateThread({ createdBy: actorOf(req), mode: body.mode === 'composer' ? 'composer' : null });
  askUpdateThread(thread.id, { context: { pinned: false } });
  if (title) askUpdateThread(thread.id, { title });
  res.status(201).json({ thread: browserThread(askGetThread(thread.id)) });
});

function threadView(id, thread) {
  const designId = designIdForThread(id);
  return { ...browserThread(thread), engine: ctx.askChatEngine(id, thread), ...(designId ? { designId, designs: designsForThread(id) } : {}) };
}

app.get('/api/ask/threads/:id', (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const thread = askGetThread(id);
  if (!thread) return res.status(404).json({ error: 'thread not found' });
  if (req.worcaExtension && isSurfaceMode(thread.mode)) return res.status(403).json({ error: 'the browser extension uses Ask threads only', code: 'extension-route' });
  const job = ctx.askInFlight(id);
  res.json({
    thread: threadView(id, thread),
    messages: askListMessages(id),
    attachments: askListAttachments(id).filter((a) => a.messageId != null),
    runLinks: askListRunLinks(id),
    worktrees: ctx.askWorktreesEnvelope(id),
    inFlight: job && job.messageId ? { messageId: job.messageId } : null,
  });
});

app.get('/api/ask/threads/:id/overview', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const thread = askGetThread(id);
  if (!thread || thread.archivedAt) return res.status(404).json({ error: 'thread not found' });
  res.json(await buildThreadOverview(id, {
    listRunLinks: askListRunLinks, isPrFix: ctx.askLinkIsPrFix, findPipelineRowById, scheduleRunIds, readPrState,
    listMessages: askListMessages, listAttachments: askListAttachments, outDir: askOutDir, followedRunOf: ctx.followedRunOf,
    sourcePathOf: askAttachmentSourcePath, prFixOf, roundsOf,
    // Why: A chat's text can name another person's design: this viewer gets only designs they may see.
    designIdsOfThread: (tid) => designIdsForThread(tid),
    originDesignIds: (tid) => listDesignsByOrigin(tid).map((d) => d.id),
    getDesign: (did) => { const d = getDesign(did); const who = ctx.askViewer(req); return d && (!who || !d.createdBy || d.createdBy === who) ? d : null; },
  }));
});

app.patch('/api/ask/threads/:id', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  if (req.worcaExtension && isSurfaceMode(askGetThread(id)?.mode)) return res.status(403).json({ error: 'the browser extension uses Ask threads only', code: 'extension-route' });
  const body = req.body || {};
  if (body.archived !== undefined || body.pinned !== undefined) {
    if (Object.keys(body).some((k) => k !== 'archived' && k !== 'pinned')) return badRequest(res, 'archived and pinned are sent on their own');
    for (const k of ['archived', 'pinned']) {
      if (body[k] !== undefined && typeof body[k] !== 'boolean') return badRequest(res, `${k} must be true or false`);
    }
    if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
    if (body.archived === true) {
      const reason = ctx.askBusyReason(id);
      if (reason) return res.status(409).json({ error: CHAT_BUSY[reason], code: 'CHAT_BUSY', reason });
    }
    if (body.archived !== undefined) askSetArchived(id, body.archived);
    if (body.archived === true) { await ctx.closeChatTerminals(id, 'chat archived'); ctx.toolTabs.dropScope(tabScope('chat', id)); }
    if (body.pinned !== undefined) askSetPinned(id, body.pinned);
    return res.json({ thread: browserThread(askGetThread(id)) });
  }
  if (body.activeDesignId !== undefined) {
    if (Object.keys(body).some((k) => k !== 'activeDesignId')) return badRequest(res, 'activeDesignId is sent on its own');
    if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
    if (ctx.askInFlight(id)) return res.status(409).json({ error: 'Wait for the reply to finish, then switch designs.', code: 'TURN_IN_FLIGHT' });
    const pick = body.activeDesignId === null || body.activeDesignId === ''
      ? { ok: false, code: 'BAD_INPUT', error: 'activeDesignId must be a design of this chat' }
      : selectThreadDesign(id, body.activeDesignId);
    if (!pick.ok && pick.code === 'NOT_IN_CHAT') return res.status(404).json({ error: 'design not found in this chat', code: 'NOT_IN_CHAT' });
    if (!pick.ok) return res.status(400).json({ error: pick.error, code: 'BAD_INPUT' });
    askSetActiveDesign(id, pick.id);
    ctx.broadcastDesignAttached(id);
    return res.json({ thread: threadView(id, askGetThread(id)) });
  }
  const patch = {};
  const pick = body.model !== undefined || body.effort !== undefined;
  if (body.title !== undefined || (body.scope === undefined && body.mcpOff === undefined && body.agentMode === undefined && !pick)) {
    const raw = body.title;
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 120) {
      return badRequest(res, 'title must be a non-empty string of at most 120 characters');
    }
    patch.title = raw.trim();
  }
  if (body.mcpOff !== undefined) {
    const mo = validateMcpOff(body.mcpOff);
    if (!mo.ok) return badRequest(res, mo.error);
    patch.mcpOff = mo.value;
  }
  if (body.agentMode !== undefined) {
    if (typeof body.agentMode !== 'boolean') return badRequest(res, 'agentMode must be true or false');
    patch.agentMode = body.agentMode;
  }
  if (pick) {
    const mv = await validateModelEffort(body.model, body.effort, { engine: ctx.askChatEngine(id, askGetThread(id)) });
    if (!mv.ok) return badRequest(res, mv.error);
    patch.model = mv.model;
    patch.effort = mv.effort;
  }
  let scopeNext = null;
  if (body.scope !== undefined) {
    const sv = ctx.askValidateScope(body.scope);
    if (!sv.ok) return badRequest(res, sv.error);
    const cur = askGetThread(id);
    if (!cur) return res.status(404).json({ error: 'thread not found' });
    if (ctx.askInFlight(id)) return res.status(409).json({ error: ctx.ASK_SCOPE_BUSY, code: 'TURN_IN_FLIGHT' });
    scopeNext = { body: sv.scope, divider: !sameScope(chatScopeOf(cur.context), chatScopeOf(sv.scope)) && askListMessages(id).length > 0 };
  }
  if (scopeNext) { try { await ctx.switchThreadScope(id, scopeNext.body, { divider: scopeNext.divider }); } catch (err) { if (err.code === 'TURN_IN_FLIGHT') return res.status(409).json({ error: ctx.ASK_SCOPE_BUSY, code: 'TURN_IN_FLIGHT' }); throw err; } }
  const thread = Object.keys(patch).length ? askUpdateThread(id, patch) : askGetThread(id);
  if (!thread) return res.status(404).json({ error: 'thread not found' });
  res.json({ thread: browserThread(thread) });
});

app.delete('/api/ask/threads/:id', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const t = askGetThread(id);
  if (!t) return res.status(404).json({ error: 'thread not found' });
  const r = await ctx.deleteAskThreadFully(id);
  if (r.deleted) ctx.broadcast({ type: 'ask-thread-deleted', threadIds: [id] });
  if (t.groupId) ctx.emitChanged('ask-groups-changed', 'removed');
  res.json({ ok: true });
});

app.delete('/api/ask/threads/:id/worktrees/:wtId', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const wtId = ctx.askIdParam(res, req.params.wtId, 'worktree');
  if (!wtId) return;
  try {
    if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
    const out = await askRemoveWorktree({ threadId: id, wtId });
    ctx.emitAskWorktrees(id);
    res.json(out);
  } catch (err) {
    if (err && err.name === 'AskWorktreeError') return res.status(404).json({ error: err.message });
    sendError(res, err);
  }
});
app.get('/api/ask/threads/:id/attachments/:attId', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const attId = ctx.askIdParam(res, req.params.attId, 'attachment');
  if (!attId) return;
  if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
  const att = askGetAttachment(id, attId);
  const file = att ? askAttachmentPath(id, attId) : null;
  if (!file) return res.status(404).json({ error: 'attachment not found' });
  // Why: An agent may swap the file for a link after the check above: a plain open would hand out what it points to.
  const openBody = () => openArtifactUnder(askRoot(), path.relative(askRoot(), file));
  const download = att.kind !== 'text' && !isInlineServableMime(att.mime);
  const type = att.kind === 'text' ? 'text/plain; charset=utf-8' : (download ? 'application/octet-stream' : att.mime);
  if (req.query.as === 'text') {
    if (att.kind !== 'text') return res.status(415).json({ error: 'not a text attachment' });
    if (att.bytes > ASK_TEXT_PREVIEW_MAX) return res.status(413).json({ error: 'too large to preview' });
    const r = askReadAttachmentText(id, attId);
    if (!r) return res.status(404).json({ error: 'not found' });
    res.set('Cache-Control', 'private, no-store');
    return res.json({ text: r.text });
  }
  if (req.query.as === 'pdf') {
    if (att.kind === 'text' || !isOfficePath(att.name)) return res.status(415).json({ error: 'Only Office documents convert to PDF.', code: 'NOT_OFFICE' });
    return await ctx.sendOfficePdf(res, { name: att.name, open: openBody, notFound: 'attachment not found' });
  }
  const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': download ? attachmentDisposition(att.name) : 'inline' };
  if (att.mime === 'image/svg+xml') headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
  const fh = await openBody();
  if (!fh) return res.status(404).json({ error: 'attachment not found' });
  return await ctx.sendImmutableFile(res, fh, headers);
});
app.post('/api/ask/threads/:id/attachments/:attId/reveal', async (req, res) => {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const attId = ctx.askIdParam(res, req.params.attId, 'attachment');
  if (!attId) return;
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: 'Show in folder cannot be used from inside the container while agent isolation is on.', code: 'REVEAL_AGENT_BLOCKED' });
  if (ctx.REMOTE_MODE) return res.status(403).json({ error: 'Folders open on the machine worca runs on, so Show in folder is off on a hosted worca.', code: 'REVEAL_REMOTE' });
  if (!askGetThread(id)) return res.status(404).json({ error: 'thread not found' });
  if (!askGetAttachment(id, attId)) return res.status(404).json({ error: 'attachment not found' });
  let target;
  try { target = await askRevealTargetFor(id, attId); }
  catch (e) { return sendError(res, e); }
  if (!target) return res.status(409).json({ error: 'This file was not shown from a folder.', code: 'NO_SOURCE' });
  if (target.error) return res.status(409).json({ error: target.error, code: 'SOURCE_GONE' });
  const source = target.file;
  const dir = path.dirname(source);
  let l;
  try { l = revealLaunch(source, dir, ctx.builtins()); }
  catch (e) { return res.status(409).json({ error: e.message, code: e.code || 'NOT_AVAILABLE' }); }
  const r = await launchAndWatch(l, { spawn });
  if (!r.ok) return res.status(409).json({ error: `The file manager did not open: ${r.error}`, code: 'LAUNCH_FAILED' });
  res.json({ ok: true });
});
}
