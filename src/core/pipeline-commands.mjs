import { hostname } from 'node:os';

import { getDb } from './db.mjs';

export const PIPELINE_COMMAND_ACTIONS = ['stop', 'pause'];

export const CONTROL_CHECK_INTERVAL_MS = 1000;

export function controlCheckIntervalMs(env = process.env) {
  const n = Number(env.WORCA_CONTROL_CHECK_MS);
  return Number.isFinite(n) && n >= 10 && n <= 60_000 ? n : CONTROL_CHECK_INTERVAL_MS;
}

const SETTLED_PIPELINE = ['done', 'stopped', 'paused', 'interrupted'];

const iso = (t) => new Date(t).toISOString();

export function enqueuePipelineCommand(pipelineId, action, { payload = null, by = 'local', now = Date.now() } = {}) {
  if (!PIPELINE_COMMAND_ACTIONS.includes(action)) throw new Error(`unknown command action: ${action}`);
  if (!pipelineId || typeof pipelineId !== 'string') throw new Error('pipelineId is required');
  const createdAt = iso(now);
  const res = getDb().prepare(
    'INSERT INTO pipeline_commands (pipeline_id, action, payload, by, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(pipelineId, action, payload == null ? null : JSON.stringify(payload), String(by || 'local'), createdAt);
  return { id: Number(res.lastInsertRowid), createdAt };
}

export function claimPipelineCommand(pipelineId, { now = Date.now(), by } = {}) {
  if (!pipelineId || typeof pipelineId !== 'string') return null;
  const claimedBy = by || `${process.pid}@${hostname()}`;
  const next = getDb().prepare(
    'SELECT id, action, payload, by, created_at FROM pipeline_commands WHERE pipeline_id = ? AND consumed_at IS NULL ORDER BY id LIMIT 1',
  ).get(pipelineId);
  if (!next) return null;
  // Why: Another process can claim this row after the SELECT: without the consumed_at check both run the command.
  const changed = getDb().prepare(
    // Why: Without consumed_at in this WHERE, two processes that read the same row would both run its command.
    'UPDATE pipeline_commands SET consumed_at = ?, consumed_by = ? WHERE id = ? AND pipeline_id = ? AND consumed_at IS NULL',
  ).run(iso(now), claimedBy, next.id, pipelineId).changes;
  if (changed !== 1) return null;
  let payload = null;
  try { payload = next.payload ? JSON.parse(next.payload) : null; } catch {}
  return { id: next.id, action: next.action, payload, by: next.by, createdAt: next.created_at };
}

export function discardPendingPipelineCommands(pipelineId) {
  if (!pipelineId || typeof pipelineId !== 'string') return 0;
  return getDb().prepare(
    'DELETE FROM pipeline_commands WHERE pipeline_id = ? AND consumed_at IS NULL',
  ).run(pipelineId).changes;
}

export function reapPipelineCommands({ now = Date.now() } = {}) {
  const marks = SETTLED_PIPELINE.map(() => '?').join(', ');
  return getDb().prepare(`
    DELETE FROM pipeline_commands WHERE pipeline_id IN (
      SELECT id FROM pipelines WHERE status IN (${marks})
    )
  `).run(...SETTLED_PIPELINE).changes;
}
