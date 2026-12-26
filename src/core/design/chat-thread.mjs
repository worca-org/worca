import { getDb, tx } from '../db.mjs';
import { createThread, getThread, updateThread, setActiveDesign } from '../ask/store.mjs';
import { resolveDesignModel } from './spawn-options.mjs';
import { getDesign, latestBuild, updateDesign, OPEN_BUILD_STATUSES } from './store.mjs';
import { DESIGN_ID_RE } from './ids.mjs';
import { existsSync } from 'node:fs';
import { designWorkDir } from './paths.mjs';

export function createDesignThread({ design, by = null, titled = true }) {
  const thread = createThread({ title: titled ? String(design.title).slice(0, 120) : null, createdBy: by });
  const context = design.projectKey ? { pinned: true, projectKey: design.projectKey } : { pinned: false };
  return updateThread(thread.id, { context });
}

export function designIdForThread(threadId) {
  if (typeof threadId !== 'string' || !threadId) return null;
  return getDb().prepare(`SELECT COALESCE(
      (SELECT d.id FROM designs d JOIN ask_threads t ON t.active_design_id = d.id WHERE t.id = ? AND d.thread_id = ?),
      (SELECT d.id FROM designs d WHERE d.thread_id = ? ORDER BY d.created_at DESC, d.id DESC LIMIT 1)) AS id`)
    .get(threadId, threadId, threadId)?.id ?? null;
}

export function designIdsForThread(threadId) {
  return designsForThread(threadId).map((d) => d.id);
}

export function designsForThread(threadId) {
  if (typeof threadId !== 'string' || !threadId) return [];
  return getDb().prepare('SELECT id, title, kind FROM designs WHERE thread_id = ? ORDER BY created_at, id').all(threadId)
    .map((r) => ({ id: r.id, title: r.title, kind: r.kind }));
}

export function selectThreadDesign(threadId, designId) {
  if (designId === undefined || designId === null || designId === '') {
    const id = designIdForThread(threadId);
    return id ? { ok: true, id } : { ok: false, code: 'NO_DESIGN', error: 'this chat has no design' };
  }
  if (typeof designId !== 'string' || !DESIGN_ID_RE.test(designId)) {
    return { ok: false, code: 'BAD_INPUT', error: 'designId must be a design id (d_ and 12 hex digits)' };
  }
  if (!designIdsForThread(threadId).includes(designId)) {
    return { ok: false, code: 'NOT_IN_CHAT', error: `design ${designId} is not a design of this chat` };
  }
  return { ok: true, id: designId };
}

export function openBuildInThread(threadId, { exceptDesignId } = {}) {
  for (const d of designsForThread(threadId)) {
    if (d.id === exceptDesignId) continue;
    const build = latestBuild(d.id);
    if (build && OPEN_BUILD_STATUSES.includes(build.status)) return { designId: d.id, title: d.title, build };
  }
  return null;
}

export function attachDesignToThread(designId, threadId) {
  return tx(() => {
    const design = updateDesign(designId, { threadId });
    if (!setActiveDesign(threadId, designId)) throw new Error('thread not found');
    return design;
  });
}

export function designToolFolder(threadId) {
  const id = designIdForThread(threadId);
  const d = id ? getDesign(id) : null;
  const dir = d ? designWorkDir(id) : '';
  return dir && existsSync(dir) ? { dir, label: `Design · ${d.title || 'Untitled'}`, projectKey: null, worktree: false, design: true } : null;
}

export function chatSpendUsd(threadId) {
  return threadId ? getThread(threadId)?.totals.costUsd ?? 0 : 0;
}

export function designBuildModels(design) {
  const engine = design?.engine ?? 'claude';
  return [...new Set(['lead', 'builder'].map((r) => resolveDesignModel(r, { engine, design }).model).filter(Boolean))];
}
