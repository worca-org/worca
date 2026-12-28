import { findPipelineRowById } from '../runs/run-rows.mjs';
import { markReadOutside } from './store.mjs';
import { runRowFromOutside, threadReadOutside } from '../../shared/chat-run-start.mjs';

export function runFromOutside(id, { find = findPipelineRowById } = {}) {
  if (typeof id !== 'string' || !id.trim()) return false;
  try {
    const row = find(id);
    if (!row) return false;
    return runRowFromOutside(row, find);
  } catch {
    return true;
  }
}

export function chatReadOutside(thread, messages) {
  return threadReadOutside(thread, messages, { runFromOutside: (id) => runFromOutside(id) });
}

export function markIfRunFromOutside(threadId, pipelineId, { mark = markReadOutside, find = findPipelineRowById } = {}) {
  if (!runFromOutside(pipelineId, { find })) return false;
  try { mark(threadId); } catch {}
  return true;
}
