import { getDb } from './db.mjs';
import { getTicket } from './scheduler.mjs';
import { projectKey } from './store.mjs';
import { LIVE_SET, PARKED_SET } from '../shared/run-status.mjs';

export const FINISHED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const FINISHED_MAX = 3;

export function finishedRunsFor({ projectDir = null, workspaceId = null, now = Date.now(), keepMs = FINISHED_KEEP_MS, max = FINISHED_MAX } = {}) {
  if (!projectDir && !workspaceId) return [];
  const where = workspaceId ? 'workspace_key = ?' : "project_key = ? AND target = 'project'";
  const rows = getDb().prepare(`SELECT id, title, COALESCE(finished_at, updated_at) AS fin FROM pipelines WHERE ${where}
    AND status = 'done' AND archived_at IS NULL AND is_test IS NULL
    ORDER BY COALESCE(finished_at, updated_at) DESC LIMIT 20`)
    .all(workspaceId || projectKey(projectDir));
  return rows
    .filter((r) => Date.parse(r.fin || '') >= now - keepMs)
    .slice(0, Math.max(0, max))
    .map((r) => ({ pipelineId: r.id, title: r.title || null, finishedAt: r.fin }));
}

const option = (kind, id, title, status) => ({
  kind, id, title: title || null, status, startsAt: null, waitsFor: null, row: null, finishedAt: null, branchGone: false,
});

const isLine = (members) => members.length >= 2 && members.every((m, i) => i === 0 || m.after === i);

export function afterOptions({ runs = [], tickets = [], finished = [], chains = [] } = {}) {
  const out = [];
  const byPipeline = new Map();
  const byTicket = new Map();
  const ticketById = new Map();
  for (const r of runs) {
    const o = option('pipeline', r.pipelineId, r.title, r.status);
    byPipeline.set(r.pipelineId, o);
    out.push(o);
  }
  for (const t of tickets) {
    const o = option('ticket', t.id, t.title, t.status);
    if (t.after) o.waitsFor = t.after.title || 'another run';
    else o.startsAt = t.runAt || null;
    byTicket.set(t.id, o);
    ticketById.set(t.id, t);
    out.push(o);
  }
  const optionOf = (m) => (m.pipelineId && byPipeline.get(m.pipelineId)) || (m.ticketId && byTicket.get(m.ticketId)) || null;
  const statusOf = new Map(runs.map((r) => [r.pipelineId, r.status]));
  const dropped = new Set();
  const inChain = new Set();
  for (const c of chains) {
    const members = Array.isArray(c && c.members) ? c.members : [];
    for (const m of members) if (m.pipelineId) inChain.add(m.pipelineId);
    if (!isLine(members)) continue;
    const end = optionOf(members[members.length - 1]);
    if (!end) continue;
    for (const m of members.slice(0, -1)) { const o = optionOf(m); if (o && o !== end) dropped.add(o); }
    const i = members.findIndex((m) => m.state === 'current');
    end.row = {
      size: members.length,
      current: i >= 0 ? i + 1 : null,
      currentStatus: i >= 0 ? (members[i].pipelineId && statusOf.get(members[i].pipelineId)) || 'running' : null,
    };
    const head = members[0];
    end.startsAt = null;
    end.waitsFor = null;
    if (head.state !== 'waiting') continue;
    if (head.waitsFor) { end.waitsFor = head.waitsFor.title || 'another run'; continue; }
    if (!head.ticketId) continue;
    const ht = ticketById.get(head.ticketId) || getTicket(head.ticketId);
    if (!ht) continue;
    if (ht.after) end.waitsFor = (ht.after.title) || 'another run';
    else end.startsAt = ht.runAt || null;
  }
  const kept = out.filter((o) => !dropped.has(o));
  let added = 0;
  for (const f of finished) {
    if (added >= FINISHED_MAX) break;
    if (inChain.has(f.pipelineId) || byPipeline.has(f.pipelineId)) continue;
    added += 1;
    const o = option('pipeline', f.pipelineId, f.title, 'done');
    o.finishedAt = f.finishedAt || null;
    kept.push(o);
  }
  const live = (o) => (o.row ? o.row.currentStatus : o.kind === 'pipeline' && !o.finishedAt ? o.status : null);
  const rank = (o) => {
    if (o.finishedAt) return 5;
    const s = live(o);
    if (LIVE_SET.has(s)) return 0;
    if (PARKED_SET.has(s)) return 1;
    if (o.startsAt) return 2;
    if (o.waitsFor) return 3;
    return 4;
  };
  const ranked = kept.map((o, i) => ({ o, i, r: rank(o) }));
  ranked.sort((a, b) => a.r - b.r
    || (a.r === 2 ? Date.parse(a.o.startsAt) - Date.parse(b.o.startsAt) : 0)
    || (a.r === 3 ? String(a.o.waitsFor).localeCompare(String(b.o.waitsFor)) : 0)
    || (a.r === 5 ? Date.parse(b.o.finishedAt) - Date.parse(a.o.finishedAt) : 0)
    || a.i - b.i);
  return ranked.map((x) => x.o);
}
