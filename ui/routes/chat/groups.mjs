import {
  addToChatGroup as askAddToChatGroup, chatGroupThreadIds as askChatGroupThreadIds, createChatGroup as askCreateChatGroup,
  deleteChatGroup as askDeleteChatGroup, firstUserText as askFirstUserText, getThread as askGetThread, listChatGroups as askListChatGroups,
  removeFromChatGroup as askRemoveFromChatGroup, renameChatGroup as askRenameChatGroup, restoreChatGroups as askRestoreChatGroups,
  setArchived as askSetArchived, snapshotChatGroups as askSnapshotChatGroups, ChatGroupError, ASK_ID_RE, getChatGroup as askGetChatGroup,
} from '../../../src/core/ask/store.mjs';
import { mockEnabled } from '../../../src/core/claude-runner.mjs';
import { budgetStatus, recordUtilityCost } from '../../../src/core/cost-budget.mjs';
import { actorOf } from '../../../src/core/identity.mjs';
import { suggestGroupName } from '../../../src/core/naming.mjs';
import { rememberUndo, takeUndo } from '../../../src/core/undo-tokens.mjs';
import { chatGroupBusyText } from '../../../src/shared/chat-busy.mjs';
import { badRequest, sendError } from '../http.mjs';
import { tabScope } from '../../../src/core/tool-tabs-mirror.mjs';

function chatGroupError(res, err) {
  if (err instanceof ChatGroupError) return res.status(err.status).json({ error: err.message, code: err.code });
  return sendError(res, err);
}

export function register(app, ctx) {
function askGroupThreads(req, res, raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200 || raw.some((x) => typeof x !== 'string' || !ASK_ID_RE.test(x))) {
    badRequest(res, 'threadIds must list 1 to 200 chat ids');
    return null;
  }
  const ids = [...new Set(raw)];
  for (const id of ids) {
    const t = askGetThread(id);
    // Why: No middleware guards these routes: without this check a person reaches another person's chats and groups.
    if (!t || !ctx.askThreadVisible(t, req)) { res.status(404).json({ error: 'thread not found' }); return null; }
  }
  return ids;
}
function askGroupFor(req, res) {
  const id = ctx.askIdParam(res, req.params.id, 'group');
  if (!id) return null;
  const g = askGetChatGroup(id);
  const viewer = ctx.askViewer(req);
  if (!g || (viewer && g.createdBy && g.createdBy !== viewer)) { res.status(404).json({ error: 'group not found' }); return null; }
  return g;
}


app.get('/api/ask/groups', (req, res) => {
  try { res.json({ groups: askListChatGroups({ visibleTo: ctx.askViewer(req) }) }); } catch (err) { chatGroupError(res, err); }
});

app.post('/api/ask/groups', (req, res) => {
  try {
    const b = req.body || {};
    const ids = askGroupThreads(req, res, b.threadIds);
    if (!ids) return;
    const snap = askSnapshotChatGroups(ids);
    const group = askCreateChatGroup({ name: b.name, nameSource: b.nameSource, threadIds: ids, createdBy: actorOf(req) });
    const undo = rememberUndo(() => askRestoreChatGroups({ ...snap, created: group.id }), { scope: 'ask-groups', by: actorOf(req) });
    ctx.emitChanged('ask-groups-changed', 'created');
    res.status(201).json({ group, undo });
  } catch (err) { chatGroupError(res, err); }
});

app.patch('/api/ask/groups/:id', (req, res) => {
  try {
    const g = askGroupFor(req, res);
    if (!g) return;
    const group = askRenameChatGroup(g.id, { name: req.body?.name, nameSource: req.body?.nameSource });
    ctx.emitChanged('ask-groups-changed', 'renamed');
    res.json({ group });
  } catch (err) { chatGroupError(res, err); }
});

app.post('/api/ask/groups/:id/threads', (req, res) => {
  try {
    const g = askGroupFor(req, res);
    if (!g) return;
    const ids = askGroupThreads(req, res, req.body?.threadIds);
    if (!ids) return;
    const snap = askSnapshotChatGroups(ids);
    const group = askAddToChatGroup(g.id, ids);
    const undo = rememberUndo(() => askRestoreChatGroups(snap), { scope: 'ask-groups', by: actorOf(req) });
    ctx.emitChanged('ask-groups-changed', 'moved');
    res.json({ group, undo });
  } catch (err) { chatGroupError(res, err); }
});

app.delete('/api/ask/groups/:id/threads/:threadId', (req, res) => {
  try {
    const g = askGroupFor(req, res);
    if (!g) return;
    const tid = ctx.askIdParam(res, req.params.threadId, 'thread');
    if (!tid) return;
    const t = askGetThread(tid);
    if (!t || t.groupId !== g.id || !ctx.askThreadVisible(t, req)) return res.status(404).json({ error: 'thread not found' });
    const r = askRemoveFromChatGroup(tid);
    ctx.emitChanged('ask-groups-changed', 'removed');
    res.json({ ok: true, ...r });
  } catch (err) { chatGroupError(res, err); }
});

app.post('/api/ask/groups/:id/archive', (req, res) => {
  try {
    const g = askGroupFor(req, res);
    if (!g) return;
    const archived = req.body?.archived;
    if (typeof archived !== 'boolean') return badRequest(res, 'archived must be true or false');
    const ids = askChatGroupThreadIds(g.id).filter((id) => !!askGetThread(id)?.archivedAt !== archived);
    // Why: Check and write in one go: after an await a chat could start a turn and be archived while it runs.
    if (archived) {
      for (const id of ids) {
        const reason = ctx.askBusyReason(id);
        if (reason) return res.status(409).json({ error: chatGroupBusyText(askGetThread(id)?.title), code: 'CHAT_BUSY', reason, threadId: id });
      }
    }
    for (const id of ids) askSetArchived(id, archived);
    if (archived) for (const id of ids) { void ctx.closeChatTerminals(id, 'chat archived'); ctx.toolTabs.dropScope(tabScope('chat', id)); }
    ctx.emitChanged('ask-groups-changed', archived ? 'archived' : 'restored');
    res.json({ ok: true, threadIds: ids });
  } catch (err) { chatGroupError(res, err); }
});

app.delete('/api/ask/groups/:id', async (req, res) => {
  try {
    const g = askGroupFor(req, res);
    if (!g) return;
    const deleteChats = req.query.deleteChats === 'true';
    const ids = askChatGroupThreadIds(g.id);
    const gone = [];
    if (deleteChats) for (const id of ids) { const r = await ctx.deleteAskThreadFully(id); if (r.deleted) gone.push(id); }
    askDeleteChatGroup(g.id);
    if (gone.length) ctx.broadcast({ type: 'ask-thread-deleted', threadIds: gone });
    ctx.emitChanged('ask-groups-changed', deleteChats ? 'deleted' : 'ungrouped');
    res.json({ ok: true, threadIds: ids, deleted: gone.length });
  } catch (err) { if (!res.headersSent) chatGroupError(res, err); }
});

app.post('/api/ask/groups/undo', (req, res) => {
  try {
    const run = takeUndo(req.body?.token, { scope: 'ask-groups', by: actorOf(req) });
    if (!run) return res.status(410).json({ error: 'That can no longer be undone.', code: 'UNDO_GONE' });
    run();
    ctx.emitChanged('ask-groups-changed', 'undone');
    res.json({ ok: true });
  } catch (err) { chatGroupError(res, err); }
});

app.post('/api/ask/groups/suggest-name', ctx.namingOn, async (req, res) => {
  try {
    const ids = askGroupThreads(req, res, req.body?.threadIds);
    if (!ids) return;
    if (!ctx.namingBucket.tryConsume()) return res.status(429).json({ error: 'too many suggestions, try again in a moment' });
    if (budgetStatus().blocked) return res.json({ source: 'fallback', error: 'total cost limit reached' });
    if (mockEnabled({})) return res.json({ source: 'model', name: 'Mock group' });
    const chats = ids.map((id) => ({ title: askGetThread(id)?.title || '', firstMessage: askFirstUserText(id) }));
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const pick = await ctx.namingPick();
    const r = await suggestGroupName({ chats, signal: ac.signal },
      { pickModel: () => pick, onCost: (c) => { try { recordUtilityCost('naming', c); } catch {} } });
    res.json(r.source === 'model' ? { source: 'model', name: r.name } : { source: 'fallback', error: r.error });
  } catch (err) { if (!res.headersSent) res.status(500).json({ error: 'suggestion failed' }); }
});
}
