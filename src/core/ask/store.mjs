import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, lstatSync, realpathSync } from 'node:fs';
import { inRealFolderSync, removeFolderTreeSync } from '../real-folder.mjs';
import { basename, join, relative } from 'node:path';
import { readRegularBytesSync, readRegularTextSync, regularFileUnder } from '../regular-file.mjs';
import { getDb, prepare, tx } from '../db.mjs';
import { worcaHome } from '../projects.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { claimForAgent } from '../agent-user.mjs';
import { currentOwner } from '../billing.mjs';
import { extensionForAttachment } from './attachment-kind.mjs';
import { mergeContexts } from './contexts.mjs';
import { isSurfaceMode } from './thread-modes.mjs';
import { PATCHABLE_CARD_TYPES } from './proposal-kinds.mjs';
import { supersedeSafeBlock } from '../../shared/ask-merge-safe.mjs';
import { RUN_QUESTION_TYPE } from '../../shared/run-question.mjs';

export const ASK_ID_RE = /^[a-z]+_[0-9a-f]{8}$/;
const ROLES = new Set(['user', 'assistant', 'system']);

export function newAskId(prefix) { return `${prefix}_${randomBytes(4).toString('hex')}`; }
export function askRoot() { return join(worcaHome(), 'ask'); }
export function attachmentsDir(threadId) {
  if (typeof threadId !== 'string' || !ASK_ID_RE.test(threadId)) throw new Error('attachmentsDir: refusing a thread id the store never minted');
  return join(askRoot(), threadId, 'att');
}

export function askOutDir(threadId) {
  if (typeof threadId !== 'string' || !ASK_ID_RE.test(threadId)) throw new Error('askOutDir: refusing a thread id the store never minted');
  return join(askRoot(), threadId, 'out');
}
export function inThreadFolder(threadId, name, fn) {
  if (typeof threadId !== 'string' || !ASK_ID_RE.test(threadId)) throw new Error('inThreadFolder: refusing a thread id the store never minted');
  try { return inRealFolderSync(askRoot(), join(askRoot(), threadId, name), fn); }
  catch (err) {
    if (err?.code !== 'ENOTDIR') throw err;
    throw Object.assign(new Error(`this chat's "${name}" folder was replaced by a link, so nothing was saved or read there; start a new chat`), { code: 'CHAT_FOLDER' });
  }
}
export function threadFolder(threadId, name) {
  inThreadFolder(threadId, name, () => {});
  // Why: Resolve only the root: a link swapped in after the check would
  // decide which folder this chat may read and write.
  return join(realpathSync.native(askRoot()), threadId, name);
}
export function askOutRoot(threadId) {
  const dir = askOutDir(threadId);
  let isDir = false;
  try { isDir = lstatSync(dir).isDirectory(); } catch { isDir = false; }
  if (!isDir) return { error: 'This chat has saved no output files yet.', code: 'ROOT_GONE' };
  return { roots: [{ kind: 'dir', dir, root: 'out', member: null, label: 'Chat output' }], root: 'out', label: 'Chat output' };
}

export function claimThreadDir(threadId, owner = currentOwner()) {
  const id = agentIdentityFor(owner);
  if (!Number.isInteger(id?.runGid)) return;
  if (typeof threadId !== 'string' || !ASK_ID_RE.test(threadId)) throw new Error('claimThreadDir: refusing a thread id the store never minted');
  const dir = join(askRoot(), threadId);
  mkdirSync(askRoot(), { recursive: true });
  try { mkdirSync(dir); } catch (err) { if (err?.code !== 'EEXIST') throw err; }
  claimForAgent(dir, id);
}

const now = () => new Date().toISOString();
const parse = (v, fallback) => { if (v == null) return fallback; try { return JSON.parse(v); } catch { return fallback; } };
const str = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const emptyTotals = () => ({ costUsd: 0, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 0, agents: 0 });
const round6 = (n) => Math.round(n * 1e6) / 1e6;

function rowToThread(r) {
  const contexts = parse(r.contexts, null);
  return {
    id: r.id, title: r.title ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
    model: r.model ?? null, effort: r.effort ?? null, sessionId: r.session_id ?? null,
    context: parse(r.context, null),
    contexts: Array.isArray(contexts) ? contexts : [],
    totals: { ...emptyTotals(), ...(parse(r.totals, {}) || {}) },
    createdBy: r.created_by ?? null,
    mcpOff: parse(r.mcp_off, null),
    agentMode: r.agent_mode == null ? true : r.agent_mode !== 0,
    engine: r.engine ?? null,
    archivedAt: r.archived_at ?? null,
    pinnedAt: r.pinned_at ?? null,
    groupId: r.group_id ?? null,
    activeDesignId: r.active_design_id ?? null,
    readOutside: r.read_outside ?? null,
    ...(r.mode ? { mode: r.mode } : {}),
    ...(r.composer ? { composer: parse(r.composer, null) } : {}),
  };
}

function rowToMessage(r) {
  return {
    id: r.id, threadId: r.thread_id, seq: r.seq, role: r.role, text: r.text ?? '',
    blocks: parse(r.blocks, null), status: r.status ?? null, reason: r.reason ?? null,
    model: r.model ?? null, effort: r.effort ?? null, engine: r.engine ?? null, usage: parse(r.usage, null),
    costUsd: r.cost_usd ?? null, durationMs: r.duration_ms ?? null, createdAt: r.created_at,
    supersededBy: r.superseded_by ?? null,
    suggestion: r.suggestion ? r.suggestion : null,
  };
}
function rowToAttachment(r) {
  return {
    id: r.id, threadId: r.thread_id, messageId: r.message_id ?? null, name: r.name, bytes: r.bytes,
    kind: r.kind ?? 'text', mime: r.mime ?? null,
    hasSource: r.source_path != null,
    createdAt: r.created_at,
  };
}
function rowToRunLink(r) {
  return {
    threadId: r.thread_id, runId: r.run_id, pipelineId: r.pipeline_id ?? null, cardId: r.card_id ?? null,
    status: r.status ?? null, phase: r.phase ?? null,
    commentIds: parse(r.comment_ids, null) || [],
    origin: r.origin ?? 'track',
    createdAt: r.created_at,
  };
}

export function createThread({ title = null, model = null, effort = null, createdBy = null, mode = null } = {}) {
  getDb();
  const id = newAskId('ask');
  claimThreadDir(id);
  const t = now();
  prepare('INSERT INTO ask_threads (id, title, created_at, updated_at, model, effort, totals, created_by, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, title, t, t, model, effort, JSON.stringify(emptyTotals()), createdBy || null, isSurfaceMode(mode) ? mode : null);
  return getThread(id);
}

export function getThread(id) {
  getDb();
  const r = prepare('SELECT * FROM ask_threads WHERE id = ?').get(id);
  return r ? rowToThread(r) : null;
}

const likeContains = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
const searchText = (query) => (typeof query === 'string' ? query.trim() : '');
const SEARCHED_MESSAGE = `NOT (m.role = 'user' AND COALESCE(m.blocks, '') LIKE '%"synthetic":true%') AND m.superseded_by IS NULL`;

function listWhere(visibleTo, mode, alias, query, { show = null, ids = null, designs = false } = {}) {
  const where = [];
  const args = [];
  if (visibleTo) { where.push(`(${alias}created_by IS NULL OR ${alias}created_by = ?)`); args.push(visibleTo); }
  if (mode !== 'any') {
    if (isSurfaceMode(mode)) { where.push(`${alias}mode = ?`); args.push(mode); }
    else where.push(`${alias}mode IS NULL`);
  }
  if (show === 'all') where.push(`${alias}archived_at IS NULL`);
  else if (show === 'archived') where.push(`${alias}archived_at IS NOT NULL`);
  if (designs) where.push(`EXISTS (SELECT 1 FROM designs d WHERE d.thread_id = ${alias}id)`);
  if (Array.isArray(ids)) {
    if (!ids.length) where.push('0');
    else { where.push(`${alias}id IN (${ids.map(() => '?').join(', ')})`); args.push(...ids); }
  }
  const q = searchText(query);
  if (q) {
    where.push(`(${alias}title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM ask_messages m WHERE m.thread_id = ${alias}id AND m.text LIKE ? ESCAPE '\\' AND ${SEARCHED_MESSAGE})`
      + ` OR EXISTS (SELECT 1 FROM ask_chat_groups g WHERE g.id = ${alias}group_id AND g.name LIKE ? ESCAPE '\\'))`);
    args.push(likeContains(q), likeContains(q), likeContains(q));
  }
  return { sql: where.length ? ` WHERE ${where.join(' AND ')}` : '', args };
}

const EXCERPT_BEFORE = 30;
const EXCERPT_CHARS = 90;
function excerptAround(text, q) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(q.replace(/\s+/g, ' ').toLowerCase());
  const from = Math.max(0, Math.min(at < 0 ? 0 : at - EXCERPT_BEFORE, flat.length - EXCERPT_CHARS));
  const to = Math.min(flat.length, from + EXCERPT_CHARS);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to)}${to < flat.length ? '…' : ''}`;
}

export const linkStartedByChat = (l) => !!l && (!!l.cardId || l.origin === 'sequence');
const STARTED_LINK_SQL = "(l.card_id IS NOT NULL OR l.origin IS 'sequence')";

const STARTED_REFS_MAX = 50;

const LIST_FACTS_SQL = `(SELECT count(*) FROM ask_run_links l WHERE l.thread_id = t.id) AS run_links,
           (SELECT count(*) FROM ask_run_links l WHERE l.thread_id = t.id AND ${STARTED_LINK_SQL}) AS started_runs,
           (SELECT count(*) FROM ask_run_links l WHERE l.thread_id = t.id AND NOT ${STARTED_LINK_SQL}) AS tracked_runs,
           (SELECT json_group_array(json_array(s.run_id, s.pipeline_id)) FROM (SELECT l.run_id, l.pipeline_id FROM ask_run_links l
              WHERE l.thread_id = t.id AND ${STARTED_LINK_SQL} ORDER BY l.created_at, l.run_id LIMIT ${STARTED_REFS_MAX}) s) AS started_refs,
           EXISTS (SELECT 1 FROM ask_messages m, json_each(CASE WHEN json_valid(m.blocks) THEN m.blocks END) b
                   WHERE m.thread_id = t.id AND m.blocks LIKE '%"type":"workflow%' AND json_extract(b.value, '$.kind') = 'card'
                     AND json_extract(b.value, '$.card.type') IN ('workflow', 'workflow-build')) AS workflow_card,
           (SELECT count(*) FROM ask_worktrees w WHERE w.thread_id = t.id) AS worktrees,
           COALESCE((SELECT d.id FROM designs d WHERE d.id = t.active_design_id AND d.thread_id = t.id),
                    (SELECT d.id FROM designs d WHERE d.thread_id = t.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1)) AS design_id`;

export function browserThread(t) {
  if (!t || typeof t !== 'object') return t;
  const { readOutside: _outside, ...rest } = t;
  return rest;
}

function toListRow(r, q) {
  const { composer: _canvas, readOutside: _outside, ...t } = rowToThread(r);
  const match = !q || r.title_hit ? {}
    : r.group_hit != null ? { match: { group: r.group_hit } }
    : r.hit_text != null ? { match: { snippet: excerptAround(r.hit_text, q) } } : {};
  const refs = parse(r.started_refs, []);
  return { ...t, runLinks: r.run_links, startedRuns: r.started_runs, trackedRuns: r.tracked_runs, hasWorkflowCard: !!r.workflow_card,
    startedRunRefs: Array.isArray(refs) ? refs.map(([runId, pipelineId]) => ({ runId, pipelineId: pipelineId ?? null })) : [],
    worktrees: r.worktrees, ...(r.design_id ? { designId: r.design_id } : {}), ...match };
}

export function listThreads({ limit = 50, visibleTo = null, mode = null, query = '' } = {}) {
  getDb();
  const n = Number.isInteger(limit) && limit > 0 ? limit : 50;
  const q = searchText(query);
  const w = listWhere(visibleTo, mode, 't.', q);
  const hit = q ? `,
           (t.title LIKE ? ESCAPE '\\') AS title_hit,
           (SELECT m.text FROM ask_messages m WHERE m.thread_id = t.id AND m.text LIKE ? ESCAPE '\\' AND ${SEARCHED_MESSAGE} ORDER BY m.seq LIMIT 1) AS hit_text,
           (SELECT g.name FROM ask_chat_groups g WHERE g.id = t.group_id AND g.name LIKE ? ESCAPE '\\') AS group_hit` : '';
  const rows = prepare(`
    SELECT t.*, ${LIST_FACTS_SQL}${hit}
    FROM ask_threads t${w.sql} ORDER BY t.updated_at DESC, t.id LIMIT ?
  `).all(...(q ? [likeContains(q), likeContains(q), likeContains(q)] : []), ...w.args, n);
  return rows.map((r) => toListRow(r, q));
}

const THREAD_SORT_SQL = Object.freeze({
  activity: { expr: 't.updated_at', desc: true },
  created: { expr: 't.created_at', desc: true },
  title: { expr: "lower(COALESCE(t.title, ''))", desc: false },
  cost: { expr: "COALESCE(json_extract(t.totals, '$.costUsd'), 0)", desc: true },
});
export const THREAD_SORTS = Object.freeze(Object.keys(THREAD_SORT_SQL));

const badCursor = () => Object.assign(new Error('invalid cursor'), { code: 'BAD_CURSOR' });
const encodeCursor = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function decodeCursor(s, sort) {
  let o = null;
  try { o = JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8')); } catch { throw badCursor(); }
  const keyOk = typeof o?.k === 'string' || typeof o?.k === 'number';
  if (!o || o.s !== sort || (o.p !== 0 && o.p !== 1) || typeof o.id !== 'string' || !keyOk) throw badCursor();
  return o;
}

export function listThreadsPage({ limit = 50, visibleTo = null, mode = null, query = '', show = null, sort = 'activity', cursor = null, ids = null, designs = false } = {}) {
  getDb();
  const s = THREAD_SORT_SQL[sort] ? sort : 'activity';
  const { expr, desc } = THREAD_SORT_SQL[s];
  const n = Number.isInteger(limit) && limit > 0 ? limit : 50;
  const q = searchText(query);
  const w = listWhere(visibleTo, mode, 't.', q, { show, ids, designs });
  const after = cursor ? decodeCursor(cursor, s) : null;
  const keyset = after
    ? `${w.sql ? ' AND' : ' WHERE'} ((t.pinned_at IS NULL) > ? OR ((t.pinned_at IS NULL) = ? AND (${expr} ${desc ? '<' : '>'} ? OR (${expr} = ? AND t.id > ?))))`
    : '';
  const hit = q ? `,
           (t.title LIKE ? ESCAPE '\\') AS title_hit,
           (SELECT m.text FROM ask_messages m WHERE m.thread_id = t.id AND m.text LIKE ? ESCAPE '\\' AND ${SEARCHED_MESSAGE} ORDER BY m.seq LIMIT 1) AS hit_text,
           (SELECT g.name FROM ask_chat_groups g WHERE g.id = t.group_id AND g.name LIKE ? ESCAPE '\\') AS group_hit` : '';
  const rows = prepare(`
    SELECT t.*, ${LIST_FACTS_SQL},
           ${expr} AS sort_key, (t.pinned_at IS NULL) AS unpinned${hit}
    FROM ask_threads t${w.sql}${keyset}
    ORDER BY (t.pinned_at IS NULL), ${expr} ${desc ? 'DESC' : 'ASC'}, t.id LIMIT ?
  `).all(...(q ? [likeContains(q), likeContains(q), likeContains(q)] : []), ...w.args,
    ...(after ? [after.p, after.p, after.k, after.k, after.id] : []), n + 1);
  const page = rows.slice(0, n);
  const last = page.at(-1);
  return {
    threads: page.map((r) => toListRow(r, q)),
    cursor: rows.length > n && last ? encodeCursor({ s, p: Number(last.unpinned), k: last.sort_key, id: last.id }) : null,
  };
}

export function setArchived(id, on) {
  getDb();
  const info = on
    ? prepare('UPDATE ask_threads SET archived_at = COALESCE(archived_at, ?) WHERE id = ?').run(now(), id)
    : prepare('UPDATE ask_threads SET archived_at = NULL WHERE id = ?').run(id);
  return info.changes ? getThread(id) : null;
}

export function markReadOutside(threadId) {
  getDb();
  const info = prepare('UPDATE ask_threads SET read_outside = COALESCE(read_outside, ?) WHERE id = ?').run(now(), threadId);
  return info.changes ? getThread(threadId) : null;
}

export function setPinned(id, on) {
  getDb();
  const info = on
    ? prepare('UPDATE ask_threads SET pinned_at = COALESCE(pinned_at, ?) WHERE id = ?').run(now(), id)
    : prepare('UPDATE ask_threads SET pinned_at = NULL WHERE id = ?').run(id);
  return info.changes ? getThread(id) : null;
}

export function setActiveDesign(threadId, designId) {
  getDb();
  return prepare('UPDATE ask_threads SET active_design_id = ? WHERE id = ?').run(typeof designId === 'string' ? designId : null, threadId).changes > 0;
}

export function clearActiveDesign(designId) {
  getDb();
  return Number(prepare('UPDATE ask_threads SET active_design_id = NULL WHERE active_design_id = ?').run(designId).changes);
}

export class ChatGroupError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
export const CHAT_GROUP_NAME_MAX = 120;
const NAME_SOURCES = new Set(['suggested', 'user']);

function rowToGroup(r) {
  return { id: r.id, name: r.name, nameSource: r.name_source, createdBy: r.created_by ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at, ...(r.n != null ? { count: Number(r.n) } : {}) };
}
function groupName(name) {
  const s = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > CHAT_GROUP_NAME_MAX) throw new ChatGroupError('BAD_NAME', `a group name is 1 to ${CHAT_GROUP_NAME_MAX} characters`);
  return s;
}
function nameSourceOf(src) {
  if (src === undefined || src === null) return 'user';
  if (!NAME_SOURCES.has(src)) throw new ChatGroupError('BAD_NAME_SOURCE', "nameSource is 'suggested' or 'user'");
  return src;
}
function dropIfEmpty(groupId) {
  if (groupId) prepare('DELETE FROM ask_chat_groups WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ask_threads WHERE group_id = ?)').run(groupId, groupId);
}
function moveRows(groupId, ids) {
  const left = new Set();
  for (const tid of ids) {
    const r = prepare('SELECT group_id FROM ask_threads WHERE id = ?').get(tid);
    if (!r) throw new ChatGroupError('NO_THREAD', 'thread not found', 404);
    if (r.group_id && r.group_id !== groupId) left.add(r.group_id);
    prepare('UPDATE ask_threads SET group_id = ? WHERE id = ?').run(groupId, tid);
  }
  for (const g of left) dropIfEmpty(g);
}
const uniqueIds = (ids) => [...new Set(Array.isArray(ids) ? ids : [])];

export function getChatGroup(id) {
  getDb();
  const r = prepare('SELECT * FROM ask_chat_groups WHERE id = ?').get(id);
  return r ? rowToGroup(r) : null;
}

export function listChatGroups({ visibleTo = null } = {}) {
  getDb();
  const own = visibleTo ? ' WHERE (g.created_by IS NULL OR g.created_by = ?)' : '';
  return prepare(`SELECT g.*,
      (SELECT count(*) FROM ask_threads t WHERE t.group_id = g.id AND t.archived_at IS NULL) AS n,
      (SELECT count(*) FROM ask_threads t WHERE t.group_id = g.id) AS n_all
    FROM ask_chat_groups g${own} ORDER BY g.created_at, g.id`).all(...(visibleTo ? [visibleTo] : []))
    .map((r) => ({ ...rowToGroup(r), total: Number(r.n_all) }));
}

export function createChatGroup({ name, nameSource, threadIds, createdBy = null } = {}) {
  const n = groupName(name);
  const src = nameSourceOf(nameSource);
  const ids = uniqueIds(threadIds);
  if (!ids.length) throw new ChatGroupError('NO_CHATS', 'a group starts with at least one chat');
  getDb();
  const id = newAskId('askg');
  const t = now();
  tx(() => {
    prepare('INSERT INTO ask_chat_groups (id, name, name_source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, n, src, createdBy || null, t, t);
    moveRows(id, ids);
  });
  return getChatGroup(id);
}

export function renameChatGroup(id, { name, nameSource } = {}) {
  const n = groupName(name);
  const src = nameSourceOf(nameSource);
  getDb();
  const info = prepare('UPDATE ask_chat_groups SET name = ?, name_source = ?, updated_at = ? WHERE id = ?').run(n, src, now(), id);
  return info.changes ? getChatGroup(id) : null;
}

export function addToChatGroup(groupId, threadIds) {
  const ids = uniqueIds(threadIds);
  if (!ids.length) throw new ChatGroupError('NO_CHATS', 'name at least one chat');
  if (!getChatGroup(groupId)) throw new ChatGroupError('NOT_FOUND', 'group not found', 404);
  tx(() => moveRows(groupId, ids));
  return getChatGroup(groupId);
}

export function snapshotChatGroups(threadIds) {
  getDb();
  const rows = uniqueIds(threadIds).map((id) => ({ id, groupId: prepare('SELECT group_id FROM ask_threads WHERE id = ?').get(id)?.group_id || null }));
  const gids = [...new Set(rows.map((r) => r.groupId).filter(Boolean))];
  return { rows, groups: gids.map((g) => prepare('SELECT * FROM ask_chat_groups WHERE id = ?').get(g)).filter(Boolean).map((g) => ({ ...g })), created: null };
}

export function restoreChatGroups(snap) {
  getDb();
  tx(() => {
    for (const g of snap.groups) {
      prepare('INSERT OR IGNORE INTO ask_chat_groups (id, name, name_source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(g.id, g.name, g.name_source, g.created_by, g.created_at, g.updated_at);
    }
    const touched = new Set(snap.created ? [snap.created] : []);
    for (const r of snap.rows) {
      const cur = prepare('SELECT group_id FROM ask_threads WHERE id = ?').get(r.id);
      if (!cur) continue;
      if (cur.group_id) touched.add(cur.group_id);
      prepare('UPDATE ask_threads SET group_id = ? WHERE id = ?').run(r.groupId, r.id);
    }
    for (const g of touched) dropIfEmpty(g);
  });
}

export function removeFromChatGroup(threadId) {
  getDb();
  return tx(() => {
    const r = prepare('SELECT group_id FROM ask_threads WHERE id = ?').get(threadId);
    if (!r || !r.group_id) return null;
    prepare('UPDATE ask_threads SET group_id = NULL WHERE id = ?').run(threadId);
    dropIfEmpty(r.group_id);
    return { groupId: r.group_id, deleted: !prepare('SELECT 1 FROM ask_chat_groups WHERE id = ?').get(r.group_id) };
  });
}

export function chatGroupThreadIds(groupId) {
  getDb();
  return prepare('SELECT id FROM ask_threads WHERE group_id = ? ORDER BY updated_at DESC, id').all(groupId).map((r) => r.id);
}

export function deleteChatGroup(id) {
  getDb();
  return tx(() => {
    const threadIds = prepare('SELECT id FROM ask_threads WHERE group_id = ?').all(id).map((r) => r.id);
    prepare('UPDATE ask_threads SET group_id = NULL WHERE group_id = ?').run(id);
    const deleted = prepare('DELETE FROM ask_chat_groups WHERE id = ?').run(id).changes > 0;
    return { deleted, threadIds };
  });
}

export function firstUserText(threadId) {
  getDb();
  const r = prepare(`SELECT m.text FROM ask_messages m WHERE m.thread_id = ? AND m.role = 'user' AND ${SEARCHED_MESSAGE}
    ORDER BY m.seq LIMIT 1`).get(threadId);
  return r ? String(r.text || '') : '';
}

export function countThreads({ visibleTo = null, mode = null, query = '', show = null, ids = null, designs = false } = {}) {
  getDb();
  const w = listWhere(visibleTo, mode, 't.', query, { show, ids, designs });
  const row = prepare(`SELECT count(*) AS n FROM ask_threads t${w.sql}`).get(...w.args);
  return row ? Number(row.n) : 0;
}

export function listThreadIds({ ownedBy = null } = {}) {
  getDb();
  if (ownedBy) return prepare('SELECT id FROM ask_threads WHERE created_by = ? ORDER BY updated_at, id').all(ownedBy).map((r) => r.id);
  return prepare('SELECT id FROM ask_threads ORDER BY updated_at, id').all().map((r) => r.id);
}

export function countWorktrees() {
  getDb();
  const row = prepare('SELECT count(*) AS n FROM ask_worktrees').get();
  return row ? Number(row.n) : 0;
}

export function countAttachments() {
  getDb();
  const row = prepare('SELECT count(*) AS n FROM ask_attachments').get();
  return row ? Number(row.n) : 0;
}

const THREAD_PATCH_COLS = { title: 'title', model: 'model', effort: 'effort', sessionId: 'session_id', context: 'context', mcpOff: 'mcp_off', agentMode: 'agent_mode', engine: 'engine', composer: 'composer' };
const JSON_PATCH_KEYS = new Set(['context', 'mcpOff', 'composer']);

export function updateThread(id, patch = {}) {
  const db = getDb();
  const sets = [];
  const vals = [];
  for (const [k, col] of Object.entries(THREAD_PATCH_COLS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
    sets.push(`${col} = ?`);
    // Why: Older Node versions throw when a boolean is bound in SQLite, so it is stored as one or zero.
    vals.push(JSON_PATCH_KEYS.has(k) ? str(patch[k])
      : k === 'agentMode' ? (patch[k] == null ? null : (patch[k] ? 1 : 0))
        : (patch[k] ?? null));
  }
  sets.push('updated_at = ?');
  vals.push(now(), id);
  const info = db.prepare(`UPDATE ask_threads SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return info.changes ? getThread(id) : null;
}

export function setThreadTitle(id, title, { onlyIf } = {}) {
  getDb();
  const info = onlyIf === undefined
    ? prepare('UPDATE ask_threads SET title = ?, updated_at = ? WHERE id = ?').run(title, now(), id)
    : prepare('UPDATE ask_threads SET title = ?, updated_at = ? WHERE id = ? AND title IS ?').run(title, now(), id, onlyIf);
  return info.changes > 0;
}

export function addThreadTotals(id, { costUsd = null, usage = null, agents = 0, sessionCost = null } = {}) {
  return tx(() => {
    const row = prepare('SELECT totals FROM ask_threads WHERE id = ?').get(id);
    if (!row) return null;
    const t = { ...emptyTotals(), ...(parse(row.totals, {}) || {}) };
    t.costUsd = round6(t.costUsd + (typeof costUsd === 'number' && Number.isFinite(costUsd) ? costUsd : 0));
    for (const k of ['input', 'output', 'cacheRead', 'cacheCreation']) t[k] += Number(usage?.[k]) || 0;
    if (Number.isFinite(usage?.ctx)) t.ctx = usage.ctx;
    if (Number.isInteger(usage?.ctxWindow) && usage.ctxWindow > 0) t.ctxWindow = usage.ctxWindow;
    if (typeof sessionCost?.sessionId === 'string' && sessionCost.sessionId && typeof sessionCost.usd === 'number' && Number.isFinite(sessionCost.usd)) {
      t.sessionCost = { sessionId: sessionCost.sessionId, usd: sessionCost.usd };
    }
    t.turns += 1;
    t.agents += Number.isInteger(agents) && agents > 0 ? agents : 0;
    prepare('UPDATE ask_threads SET totals = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(t), now(), id);
    return t;
  });
}

export function addThreadContexts(id, entries) {
  return tx(() => {
    const row = prepare('SELECT contexts FROM ask_threads WHERE id = ?').get(id);
    if (!row) return null;
    const cur = parse(row.contexts, []);
    const next = mergeContexts(cur, entries);
    if (JSON.stringify(next) !== JSON.stringify(Array.isArray(cur) ? cur : [])) {
      prepare('UPDATE ask_threads SET contexts = ? WHERE id = ?').run(JSON.stringify(next), id);
    }
    return next;
  });
}

export function deleteThread(id) {
  if (typeof id !== 'string' || !ASK_ID_RE.test(id)) return false;
  const removed = tx(() => {
    const gid = prepare('SELECT group_id FROM ask_threads WHERE id = ?').get(id)?.group_id || null;
    prepare(`DELETE FROM ask_card_comments WHERE card_id IN (
               SELECT json_extract(b.value, '$.id') FROM ask_messages m, json_each(m.blocks) b
               WHERE m.thread_id = ? AND json_valid(m.blocks) AND json_extract(b.value, '$.kind') = 'card')`).run(id);
    const gone = prepare('DELETE FROM ask_threads WHERE id = ?').run(id).changes > 0;
    if (gone) dropIfEmpty(gid);
    return gone;
  });
  if (removed) removeFolderTreeSync(askRoot(), join(askRoot(), id));
  return removed;
}

export function sweepEmptyThreads({ olderThanMs = 24 * 60 * 60 * 1000, now: nowMs = Date.now() } = {}) {
  getDb();
  const cutoff = new Date(nowMs - olderThanMs).toISOString();
  const ids = prepare(`
    SELECT t.id FROM ask_threads t
    WHERE t.created_at < ? AND NOT EXISTS (SELECT 1 FROM ask_messages m WHERE m.thread_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.ask_thread_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM designs d WHERE d.thread_id = t.id)
  `).all(cutoff).map((r) => r.id);
  let removed = 0;
  for (const id of ids) if (deleteThread(id)) removed += 1;
  return removed;
}

function insertMessage(threadId, { role, text = '', blocks = null, status = null, model = null, effort = null, engine = null }, t) {
  const { next } = prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM ask_messages WHERE thread_id = ?').get(threadId);
  const id = newAskId('askm');
  prepare(`INSERT INTO ask_messages (id, thread_id, seq, role, text, blocks, status, model, effort, engine, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, threadId, next, role, String(text ?? ''), str(blocks), status, model, effort, engine, t);
  return id;
}

export function appendMessage(threadId, { role, text = '', blocks = null, status = null, model = null, effort = null, engine = null } = {}) {
  if (!ROLES.has(role)) throw new Error(`appendMessage: invalid role ${JSON.stringify(role)}`);
  return tx(() => {
    if (!prepare('SELECT 1 FROM ask_threads WHERE id = ?').get(threadId)) {
      throw new Error(`appendMessage: unknown thread ${threadId}`);
    }
    const t = now();
    const id = insertMessage(threadId, { role, text, blocks, status, model, effort, engine }, t);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(t, threadId);
    return getMessage(id);
  });
}

export function switchThreadEngine(threadId, { engine, model, effort, text, blocks }) {
  return tx(() => {
    const t = now();
    const row = prepare('SELECT totals FROM ask_threads WHERE id = ?').get(threadId);
    if (!row) throw new Error(`switchThreadEngine: unknown thread ${threadId}`);
    const totals = { ...emptyTotals(), ...(parse(row.totals, {}) || {}) };
    delete totals.ctx;
    delete totals.ctxWindow;
    delete totals.sessionCost;
    prepare('UPDATE ask_threads SET engine = ?, model = ?, effort = ?, session_id = NULL, totals = ?, updated_at = ? WHERE id = ?')
      .run(engine, model, effort, JSON.stringify(totals), t, threadId);
    const id = insertMessage(threadId, { role: 'system', text, blocks }, t);
    return { thread: getThread(threadId), message: getMessage(id) };
  });
}

export const SUPERSEDE_MAX_AGE_MS = 120_000;
const SUPERSEDE_ERROR = 'the earlier message cannot be replaced';

function supersedeCheck(threadId, userMessageId, nowMs) {
  const refuse = (reason) => ({ code: 'supersede-refused', error: `${SUPERSEDE_ERROR}: ${reason}` });
  const r = prepare('SELECT * FROM ask_messages WHERE id = ?').get(userMessageId);
  if (!r || r.thread_id !== threadId) return refuse('it is not a message of this chat');
  const m = rowToMessage(r);
  if (m.role !== 'user') return refuse('it is not a user message');
  if (Array.isArray(m.blocks) && m.blocks.some((b) => b && b.kind === 'notice' && b.synthetic === true)) return refuse('it is an event, not a message');
  if (m.supersededBy) return refuse('it was already replaced');
  if ((Array.isArray(m.blocks) && m.blocks.some((b) => !b || b.kind !== 'where')) || /^>( |$)/.test(m.text || '')) return refuse('it carried a file or a quote');
  const at = Date.parse(m.createdAt);
  if (!Number.isFinite(at) || nowMs - at > SUPERSEDE_MAX_AGE_MS) return refuse('it is too old');
  const later = prepare('SELECT * FROM ask_messages WHERE thread_id = ? AND seq > ? AND superseded_by IS NULL ORDER BY seq')
    .all(threadId, m.seq).map(rowToMessage);
  for (const x of later) {
    if (x.role === 'user') return refuse('it is not the newest message');
    if (x.role !== 'assistant') return refuse('something happened in the chat after it');
    if (x.status === 'streaming') return refuse('its reply is still running');
    if ((x.blocks || []).some((b) => !supersedeSafeBlock(b))) return refuse('its reply changed something or is waiting on a card');
  }
  return null;
}

export function supersedeRefusal(threadId, userMessageId, { now: nowMs = Date.now() } = {}) {
  getDb();
  return supersedeCheck(threadId, userMessageId, nowMs);
}

export function appendSupersedingMessage(threadId, { role = 'user', text = '', blocks = null } = {}, supersedesId = null, { now: nowMs = Date.now() } = {}) {
  if (!supersedesId) return { message: appendMessage(threadId, { role, text, blocks }), superseded: [] };
  return tx(() => {
    const why = supersedeCheck(threadId, supersedesId, nowMs);
    if (why) { const err = new Error(why.error); err.code = why.code; throw err; }
    const from = prepare('SELECT seq FROM ask_messages WHERE id = ?').get(supersedesId).seq;
    const t = now();
    const id = insertMessage(threadId, { role, text, blocks }, t);
    const to = prepare('SELECT seq FROM ask_messages WHERE id = ?').get(id).seq;
    const superseded = prepare('SELECT id FROM ask_messages WHERE thread_id = ? AND seq >= ? AND seq < ? AND superseded_by IS NULL ORDER BY seq')
      .all(threadId, from, to).map((x) => x.id);
    prepare('UPDATE ask_messages SET superseded_by = ? WHERE thread_id = ? AND seq >= ? AND seq < ? AND superseded_by IS NULL')
      .run(id, threadId, from, to);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(t, threadId);
    return { message: getMessage(id), superseded };
  });
}

export function getMessage(id) {
  getDb();
  const r = prepare('SELECT * FROM ask_messages WHERE id = ?').get(id);
  return r ? rowToMessage(r) : null;
}

export function listMessages(threadId) {
  getDb();
  return prepare('SELECT * FROM ask_messages WHERE thread_id = ? ORDER BY seq').all(threadId).map(rowToMessage);
}

export function finishMessage(id, { text, blocks, status, reason = null, usage = null, costUsd = null, durationMs = null } = {}) {
  getDb();
  const info = prepare(`UPDATE ask_messages SET text = ?, blocks = ?, status = ?, reason = ?, usage = ?, cost_usd = ?, duration_ms = ?,
                          suggestion = ?
                        WHERE id = ?`)
    .run(String(text ?? ''), str(blocks), status ?? null, reason, str(usage), costUsd, durationMs, status === 'done' ? '' : null, id);
  if (!info.changes) return null;
  const m = getMessage(id);
  prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(now(), m.threadId);
  return m;
}

export function setMessageBlocks(id, blocks) {
  getDb();
  const info = prepare('UPDATE ask_messages SET blocks = ?, suggestion = NULL WHERE id = ?').run(str(blocks), id);
  return info.changes ? getMessage(id) : null;
}

export function storeSuggestion(threadId, messageId, text) {
  if (typeof text !== 'string' || !text) return false;
  getDb();
  const info = prepare(`UPDATE ask_messages SET suggestion = ?
                        WHERE id = ? AND thread_id = ? AND status = 'done' AND suggestion = ''
                          AND seq = (SELECT MAX(seq) FROM ask_messages WHERE thread_id = ?)`)
    .run(text, messageId, threadId, threadId);
  return info.changes > 0;
}

export function findCard(threadId, cardId) {
  for (const message of listMessages(threadId)) {
    if (!Array.isArray(message.blocks)) continue;
    const block = message.blocks.find((b) => b && b.kind === 'card' && b.id === cardId);
    if (block) return { message, block };
  }
  return null;
}

function cardsMentioning(needle) {
  getDb();
  if (typeof needle !== 'string' || !needle) return [];
  const out = [];
  const rows = prepare('SELECT thread_id, blocks FROM ask_messages WHERE blocks IS NOT NULL AND instr(blocks, ?) > 0 ORDER BY thread_id, seq').all(needle);
  for (const r of rows) {
    const blocks = parse(r.blocks, null);
    if (!Array.isArray(blocks)) continue;
    for (const b of blocks) if (b && b.kind === 'card' && b.card && typeof b.card === 'object') out.push({ threadId: r.thread_id, block: b });
  }
  return out;
}

export function findPullRequestCards(prUrl) {
  const out = [];
  for (const { threadId, block } of cardsMentioning(prUrl)) {
    const c = block.card;
    if (c.type !== 'pull-request' || block.state !== 'applied' || !c.result || typeof c.result !== 'object') continue;
    const member = Array.isArray(c.result.members) ? c.result.members.find((m) => m && m.url === prUrl) || null : null;
    if (!member && c.result.url !== prUrl) continue;
    out.push({ threadId, cardId: block.id, pipelineId: c.pipelineId || null, projectKey: c.projectKey || null,
      workspaceId: c.workspaceId || null, memberKey: (member && member.memberKey) || null });
  }
  return out;
}

export function findFixRunCards(runId) {
  return cardsMentioning(runId).filter(({ block }) => block.card.type === 'progress' && !!block.card.fix && block.card.runId === runId);
}

export function findRunQuestionCards(pipelineId, questionId) {
  return cardsMentioning(pipelineId).filter(({ block }) => block.card.type === RUN_QUESTION_TYPE
    && block.card.run === pipelineId && block.card.questionId === String(questionId ?? ''));
}

const CARD_PATCH_KEYS = ['state', 'runId', 'error', 'workflowId', 'scheduledFor', 'scheduleId', 'sentence', 'after', 'supersededBy', 'sequenceId',
  'starting', 'held'];

const takesCardPatch = (card) => !!card && (PATCHABLE_CARD_TYPES.has(card.type) || (card.type === 'progress' && !!card.fix));

export function updateCardBlock(threadId, cardId, patch = {}) {
  return tx(() => {
    const found = findCard(threadId, cardId);
    if (!found) return null;
    const allowed = {};
    for (const k of CARD_PATCH_KEYS) if (Object.prototype.hasOwnProperty.call(patch, k)) allowed[k] = patch[k];
    const sub = patch.card && typeof patch.card === 'object' && !Array.isArray(patch.card) ? patch.card : null;
    const blocks = found.message.blocks.map((b) => {
      if (!(b && b.kind === 'card' && b.id === cardId)) return b;
      return { ...b, ...allowed, ...(sub && takesCardPatch(b.card) ? { card: { ...b.card, ...sub } } : {}) };
    });
    prepare('UPDATE ask_messages SET blocks = ?, suggestion = NULL WHERE id = ?').run(JSON.stringify(blocks), found.message.id);
    return blocks.find((b) => b && b.kind === 'card' && b.id === cardId);
  });
}

function sweepCards(likeNeedle, mapBlock) {
  return tx(() => {
    let n = 0;
    for (const r of prepare('SELECT id, thread_id, blocks FROM ask_messages WHERE blocks LIKE ?').all(`%${likeNeedle}%`)) {
      const prev = parse(r.blocks, []);
      if (!Array.isArray(prev)) continue;
      const before = n;
      const blocks = prev.map((b) => {
        const next = b && b.kind === 'card' ? mapBlock(b, r.thread_id) : b;
        if (next !== b) n += 1;
        return next;
      });
      if (n > before) prepare('UPDATE ask_messages SET blocks = ?, suggestion = NULL WHERE id = ?').run(JSON.stringify(blocks), r.id);
    }
    return n;
  });
}

export function sweepCloningCards({ text = 'interrupted by a restart; the clone did not finish' } = {}) {
  return sweepCards('"state":"cloning"', (b) => (b.state === 'cloning' && b.card && b.card.type === 'clone'
    ? { ...b, state: 'failed', error: text, card: { ...b.card, result: { ok: false, code: 'failed', error: text } } } : b));
}

const RESTARTED_HELD = Object.freeze({ code: 'refused', why: 'Not started by itself: Worca restarted. Look at Runs before you press Start.' });

export function sweepStartingCards({ swept = null } = {}) {
  return sweepCards('"starting":true', (b, threadId) => {
    if (!b.starting) return b;
    const block = { ...b, starting: null, ...(b.state === 'proposed' ? { held: { ...RESTARTED_HELD } } : {}) };
    if (Array.isArray(swept)) swept.push({ threadId, block });
    return block;
  });
}

export function sweepRunQuestionCards() {
  return sweepCards(`"type":"${RUN_QUESTION_TYPE}"`, (b) => (b.state === 'proposed' && b.card && b.card.type === RUN_QUESTION_TYPE
    ? { ...b, state: 'closed', card: { ...b.card, reason: 'restart' } } : b));
}

export function sweepDesignRoundCards(stateOfBuild) {
  return sweepCards('"type":"design-round"', (b) => {
    if ((b.state !== 'running' && b.state !== 'paused') || !b.card || b.card.type !== 'design-round') return b;
    const state = stateOfBuild(b.card.buildId);
    return typeof state === 'string' && state !== b.state ? { ...b, state } : b;
  });
}

export function sweepStreamingMessages({ text = 'interrupted by restart' } = {}) {
  return tx(() => {
    const rows = prepare("SELECT id, blocks FROM ask_messages WHERE status = 'streaming'").all();
    for (const r of rows) {
      const prev = parse(r.blocks, []);
      const blocks = (Array.isArray(prev) ? prev : [])
        .map((b) => (b && b.kind === 'card' && b.state === 'building' ? { ...b, state: 'failed', error: text } : b));
      blocks.push({ kind: 'notice', text });
      prepare("UPDATE ask_messages SET status = 'error', blocks = ?, suggestion = NULL WHERE id = ?").run(JSON.stringify(blocks), r.id);
    }
    return rows.length;
  });
}

export function addAttachment(threadId, messageId, { name, text, kind = 'text', mime = null, data = null, sourcePath = null, sourceOrigin = null } = {}) {
  getDb();
  if (!prepare('SELECT 1 FROM ask_threads WHERE id = ?').get(threadId)) {
    throw new Error(`addAttachment: unknown thread ${threadId}`);
  }
  const id = newAskId('att');
  const safeName = (basename(String(name ?? '')).slice(0, 255)) || 'attachment.txt';
  let bytes;
  const store = (file, body) => inThreadFolder(threadId, 'att', (at) => writeFileSync(at(file), body, { flag: 'wx' }));
  if (kind === 'text') {
    const body = String(text ?? '');
    bytes = Buffer.byteLength(body, 'utf8');
    store(`${id}.txt`, body);
  } else {
    if (!Buffer.isBuffer(data)) throw new Error('addAttachment: a non-text attachment needs a Buffer body');
    bytes = data.length;
    store(`${id}${extensionForAttachment(kind, mime, safeName)}`, data);
  }
  const src = typeof sourcePath === 'string' && sourcePath ? sourcePath : null;
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const o = src && str(sourceOrigin?.projectKey) && str(sourceOrigin?.rel) ? sourceOrigin : null;
  prepare('INSERT INTO ask_attachments (id, thread_id, message_id, name, bytes, kind, mime, source_path, source_run_id, source_project_key, source_rel, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, threadId, messageId ?? null, safeName, bytes, kind, mime, src, o ? str(o.runId) : null, o ? o.projectKey : null, o ? o.rel : null, now());
  return getAttachment(threadId, id);
}

export function listAttachments(threadId) {
  getDb();
  return prepare('SELECT * FROM ask_attachments WHERE thread_id = ? ORDER BY created_at, id').all(threadId).map(rowToAttachment);
}

export function getAttachment(threadId, id) {
  getDb();
  const r = prepare('SELECT * FROM ask_attachments WHERE thread_id = ? AND id = ?').get(threadId, id);
  return r ? rowToAttachment(r) : null;
}

export function readAttachmentText(threadId, id) {
  const a = getAttachment(threadId, id);
  if (!a || !ASK_ID_RE.test(a.id) || a.kind !== 'text') return null;
  try {
    const path = realBodyPath(threadId, `${a.id}.txt`);
    return path && { ...a, text: readRegularTextSync(path) };
  } catch {
    return null;
  }
}

export function attachmentPath(threadId, id) {
  const a = getAttachment(threadId, id);
  if (!a || !ASK_ID_RE.test(a.id)) return null;
  return realBodyPath(threadId, `${a.id}${extensionForAttachment(a.kind, a.mime, a.name)}`);
}

function realBodyPath(threadId, file) {
  const path = join(attachmentsDir(threadId), file);
  return regularFileUnder(askRoot(), relative(askRoot(), path)) ? path : null;
}

export function attachmentSourcePath(threadId, id) {
  getDb();
  const r = prepare('SELECT source_path FROM ask_attachments WHERE thread_id = ? AND id = ?').get(threadId, id);
  return r && typeof r.source_path === 'string' && r.source_path ? r.source_path : null;
}

export function attachmentSourceOrigin(threadId, id) {
  getDb();
  const r = prepare('SELECT source_run_id, source_project_key, source_rel FROM ask_attachments WHERE thread_id = ? AND id = ?').get(threadId, id);
  if (!r || !r.source_project_key || !r.source_rel) return null;
  return { runId: r.source_run_id ?? null, projectKey: r.source_project_key, rel: r.source_rel };
}

export function readAttachmentRaw(threadId, id) {
  const a = getAttachment(threadId, id);
  const path = attachmentPath(threadId, id);
  if (!a || !path) return null;
  try {
    return { ...a, buffer: readRegularBytesSync(path) };
  } catch {
    return null;
  }
}

export const RUN_LINK_ORIGINS = Object.freeze(['card', 'sequence', 'track', 'feature', 'fix']);

export function linkRun(threadId, { runId, cardId = null, pipelineId = null, status = null, phase = null, origin = 'track' } = {}) {
  if (!RUN_LINK_ORIGINS.includes(origin)) throw new TypeError(`linkRun: unknown origin "${origin}"`);
  getDb();
  prepare('INSERT INTO ask_run_links (thread_id, run_id, pipeline_id, card_id, status, phase, created_at, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(threadId, runId, pipelineId, cardId, status, phase, now(), origin);
  return getRunLink(threadId, runId);
}

export function getRunLink(threadId, runId) {
  const r = prepare('SELECT * FROM ask_run_links WHERE thread_id = ? AND run_id = ?').get(threadId, runId);
  return r ? rowToRunLink(r) : null;
}

const LINK_PATCH_COLS = { runId: 'run_id', pipelineId: 'pipeline_id', status: 'status', phase: 'phase', commentIds: 'comment_ids' };

export function updateRunLink(threadId, runId, patch = {}) {
  const db = getDb();
  const sets = [];
  const vals = [];
  for (const [k, col] of Object.entries(LINK_PATCH_COLS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
    sets.push(`${col} = ?`);
    vals.push(k === 'commentIds' ? (Array.isArray(patch[k]) && patch[k].length ? str(patch[k]) : null) : (patch[k] ?? null));
  }
  if (!sets.length) return getRunLink(threadId, runId);
  vals.push(threadId, runId);
  const info = db.prepare(`UPDATE ask_run_links SET ${sets.join(', ')} WHERE thread_id = ? AND run_id = ?`).run(...vals);
  return info.changes ? getRunLink(threadId, Object.prototype.hasOwnProperty.call(patch, 'runId') ? patch.runId : runId) : null;
}

export function findRunLinksByPipeline(pipelineId) {
  getDb();
  if (typeof pipelineId !== 'string' || !pipelineId) return [];
  return prepare('SELECT * FROM ask_run_links WHERE pipeline_id = ? ORDER BY created_at DESC, run_id').all(pipelineId).map(rowToRunLink);
}

export function runLinkTarget(runId) {
  getDb();
  if (typeof runId !== 'string' || !runId) return null;
  const r = prepare(`SELECT p.id, p.target, p.project_key, p.workspace_key FROM ask_run_links l
    JOIN pipelines p ON p.id = l.pipeline_id
    WHERE l.run_id = ? AND p.deleted_at IS NULL ORDER BY l.created_at DESC LIMIT 1`).get(runId);
  if (!r) return null;
  const historyKey = r.target === 'workspace' && r.workspace_key ? `workspaces/${r.workspace_key}` : r.project_key || null;
  return historyKey ? { pipelineId: r.id, historyKey } : null;
}

export function listRunLinks(threadId) {
  getDb();
  return prepare('SELECT * FROM ask_run_links WHERE thread_id = ? ORDER BY created_at DESC, run_id').all(threadId).map(rowToRunLink);
}
