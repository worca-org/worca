import { randomBytes } from 'node:crypto';
import { getDb, prepare, tx } from './db.mjs';
import { resolveAnchor, AnchorError } from './diff-anchor.mjs';

export const DC_ID_RE = /^dc_[0-9a-f]{8}$/;
export const COMMENT_BODY_MAX = 4000;
export const COMMENT_AUTHORS = Object.freeze(['user', 'ask']);

const newCommentId = () => `dc_${randomBytes(4).toString('hex')}`;
const now = () => new Date().toISOString();

export class DiffCommentError extends Error {
  constructor(message) { super(message); this.name = 'DiffCommentError'; }
}

function authorNameOf(author, name) {
  if (author !== 'user' || typeof name !== 'string') return null;
  const t = name.trim();
  return t && t.length <= 200 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(t) ? t : null;
}

function rowToComment(r) {
  return {
    id: r.id, storeKey: r.store_key, pipelineId: r.pipeline_id,
    projectKey: r.project_key ?? null, path: r.path, oldPath: r.old_path ?? null,
    side: r.side, line: r.line_no, lineText: r.line_text ?? '',
    body: r.body, author: r.author,
    authorName: r.author_name ?? null,
    resolved: !!r.resolved, resolvedAt: r.resolved_at ?? null,
    sentRunId: r.sent_run_id ?? null, createdAt: r.created_at,
    parentId: r.parent_id ?? null,
  };
}

const listeners = new Set();

export function onDiffCommentsChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(storeKey, pipelineId) {
  for (const fn of listeners) {
    try { fn({ storeKey, pipelineId }); } catch {}
  }
}

export function getDiffComment(id) {
  if (typeof id !== 'string' || !DC_ID_RE.test(id)) return null;
  getDb();
  const r = prepare('SELECT * FROM diff_comments WHERE id = ?').get(id);
  return r ? rowToComment(r) : null;
}

export function listDiffComments(storeKey, pipelineId, { status = 'all', path = null } = {}) {
  getDb();
  const where = ['store_key = ?', 'pipeline_id = ?'];
  const vals = [String(storeKey ?? ''), String(pipelineId ?? '')];
  if (status === 'unresolved') where.push('resolved = 0');
  else if (status === 'resolved') where.push('resolved = 1');
  if (path) { where.push('path = ?'); vals.push(String(path)); }
  return prepare(`SELECT * FROM diff_comments WHERE ${where.join(' AND ')}
                  ORDER BY path, line_no, rowid`).all(...vals).map(rowToComment);
}

export function unresolvedCounts() {
  getDb();
  const out = {};
  for (const r of prepare(`SELECT store_key, pipeline_id, count(*) AS n, max(rowid) AS last
                           FROM diff_comments WHERE resolved = 0 AND parent_id IS NULL
                           GROUP BY store_key, pipeline_id
                           ORDER BY last DESC LIMIT 5000`).all()) {
    out[`${r.store_key}/${r.pipeline_id}`] = r.n;
  }
  return out;
}

function cleanBody(body) {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) throw new DiffCommentError('body is required');
  if (text.length > COMMENT_BODY_MAX) throw new DiffCommentError(`body exceeds ${COMMENT_BODY_MAX} characters`);
  return text;
}

export function addDiffComment({
  storeKey, pipelineId, patchText, project = null, path, side, line, body, author, authorName = null,
} = {}) {
  if (patchText == null || String(patchText) === '') {
    throw new DiffCommentError('this run has no stored diff; comments cannot be created on it');
  }
  if (!COMMENT_AUTHORS.includes(author)) throw new DiffCommentError('author must be "user" or "ask"');
  const text = cleanBody(body);

  let anchor;
  try {
    anchor = resolveAnchor(patchText, { project, path, side, line });
  } catch (err) {
    throw err instanceof AnchorError ? new DiffCommentError(err.message) : err;
  }

  const id = newCommentId();
  const ts = now();
  getDb();
  prepare(`INSERT INTO diff_comments
    (id, store_key, pipeline_id, project_key, path, old_path, side, line_no, line_text,
     body, author, resolved, resolved_at, sent_run_id, source, external_url, created_at, author_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, NULL, ?, ?)`)
    .run(id, String(storeKey), String(pipelineId), anchor.project, anchor.path, anchor.oldPath,
      anchor.side, anchor.line, anchor.lineText, text, author, ts, authorNameOf(author, authorName));
  notify(String(storeKey), String(pipelineId));
  return getDiffComment(id);
}

export function addDiffCommentReply({ parentId, body, author, authorName = null } = {}) {
  const parent = getDiffComment(parentId);
  if (!parent) throw new DiffCommentError('comment not found');
  if (parent.parentId) throw new DiffCommentError('replies cannot be nested; reply to the thread\'s first comment');
  if (!COMMENT_AUTHORS.includes(author)) throw new DiffCommentError('author must be "user" or "ask"');
  const text = cleanBody(body);
  const id = newCommentId();
  const ts = now();
  getDb();
  prepare(`INSERT INTO diff_comments
    (id, store_key, pipeline_id, project_key, path, old_path, side, line_no, line_text,
     body, author, resolved, resolved_at, sent_run_id, source, external_url, created_at, parent_id, author_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`)
    .run(id, parent.storeKey, parent.pipelineId, parent.projectKey, parent.path, parent.oldPath,
      parent.side, parent.line, parent.lineText, text, author,
      parent.resolved ? 1 : 0, parent.resolvedAt, ts, parent.id, authorNameOf(author, authorName));
  notify(parent.storeKey, parent.pipelineId);
  return getDiffComment(id);
}

export function setDiffCommentResolved(id, resolved = true) {
  const before = getDiffComment(id);
  if (!before) return null;
  if (before.parentId) throw new DiffCommentError('replies cannot be resolved on their own; resolve the thread\'s first comment');
  const on = resolved !== false;
  getDb();
  prepare('UPDATE diff_comments SET resolved = ?, resolved_at = ? WHERE id = ? OR parent_id = ?')
    .run(on ? 1 : 0, on ? now() : null, id, id);
  notify(before.storeKey, before.pipelineId);
  return getDiffComment(id);
}

export function deleteDiffComment(id) {
  const before = getDiffComment(id);
  if (!before) return false;
  getDb();
  const info = prepare('DELETE FROM diff_comments WHERE id = ?').run(id);
  if (!info.changes) return false;
  notify(before.storeKey, before.pipelineId);
  return true;
}

export function stampSentRunId(commentIds, pipelineId) {
  const ids = (Array.isArray(commentIds) ? commentIds : []).filter((s) => typeof s === 'string' && DC_ID_RE.test(s));
  const pid = typeof pipelineId === 'string' ? pipelineId : '';
  if (!ids.length || !pid) return 0;
  getDb();
  const { n, storeKey: sk, targets } = tx(() => {
    const run = getDb().prepare('SELECT project_key, workspace_key, target FROM pipelines WHERE id = ?').get(pid);
    if (!run) return { n: 0, storeKey: null, targets: [] };
    const storeKey = (run.target === 'workspace' && run.workspace_key) ? `workspaces/${run.workspace_key}` : run.project_key;
    const stmt = getDb().prepare('UPDATE diff_comments SET sent_run_id = ? WHERE id = ? AND store_key = ?');
    const read = getDb().prepare('SELECT pipeline_id FROM diff_comments WHERE id = ?');
    const runs = new Set();
    let hits = 0;
    for (const id of ids) {
      if (!stmt.run(pid, id, storeKey).changes) continue;
      hits += 1;
      const r = read.get(id);
      if (r) runs.add(r.pipeline_id);
    }
    return { n: hits, storeKey, targets: [...runs] };
  });
  for (const runId of targets) notify(sk, runId);
  return n;
}

export function deleteCommentsForRun(pipelineId) {
  getDb();
  return getDb().prepare('DELETE FROM diff_comments WHERE pipeline_id = ?').run(String(pipelineId)).changes;
}

export function setPendingCardComments(cardId, commentIds) {
  const card = typeof cardId === 'string' ? cardId.trim() : '';
  const ids = (Array.isArray(commentIds) ? commentIds : []).filter((s) => typeof s === 'string' && DC_ID_RE.test(s));
  if (!card || !ids.length) return 0;
  getDb();
  return tx(() => {
    const stmt = getDb().prepare('INSERT OR IGNORE INTO ask_card_comments (card_id, comment_id, created_at) VALUES (?, ?, ?)');
    const known = getDb().prepare('SELECT 1 AS ok FROM diff_comments WHERE id = ?');
    const ts = now();
    let n = 0;
    for (const id of ids) {
      if (!known.get(id)) continue;
      n += stmt.run(card, id, ts).changes;
    }
    return n;
  });
}

export function peekPendingCardComments(cardId) {
  const card = typeof cardId === 'string' ? cardId.trim() : '';
  if (!card) return [];
  getDb();
  return getDb().prepare('SELECT comment_id FROM ask_card_comments WHERE card_id = ? ORDER BY rowid')
    .all(card).map((r) => r.comment_id);
}

export function clearPendingCardComments(cardId) {
  const card = typeof cardId === 'string' ? cardId.trim() : '';
  if (!card) return 0;
  getDb();
  return getDb().prepare('DELETE FROM ask_card_comments WHERE card_id = ?').run(card).changes;
}
