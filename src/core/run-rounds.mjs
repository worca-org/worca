import { getDb, ROUND_OF_EXPR } from './db.mjs';
import { roundHead } from '../shared/run-landing.mjs';

const j = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };

export function roundsOf(pipelineIds) {
  const ids = [...new Set((pipelineIds || []).filter(Boolean).map(String))];
  const out = new Map();
  if (!ids.length) return out;
  const rows = getDb().prepare(`SELECT id, status, branch FROM pipelines
    WHERE ${ROUND_OF_EXPR} IN (${ids.map(() => '?').join(', ')})`).all(...ids);
  for (const r of rows) {
    const m = j(r.branch)?.roundOf;
    if (!m || !Number.isInteger(m.round)) continue;
    const list = out.get(m.pipelineId) || [];
    list.push({ round: m.round, pipelineId: r.id, status: String(r.status || ''), request: String(m.request || ''),
      ...(m.by === 'watch' ? { by: 'watch', kinds: Array.isArray(m.kinds) ? m.kinds : [] } : m.by === 'resolve' ? { by: 'resolve' } : {}),
      ...(m.outcome ? { outcome: m.outcome } : {}) });
    out.set(m.pipelineId, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.round - b.round);
  return out;
}

export function roundOrigin(pipelineId) {
  const row = getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(String(pipelineId));
  return j(row && row.branch)?.roundOf?.pipelineId || String(pipelineId);
}

const RESERVED_MS = 5 * 60 * 1000;
const reserved = new Map();

export function nextRound(origin, now = Date.now()) {
  const key = String(origin);
  const list = roundsOf([key]).get(key) || [];
  const held = reserved.get(key) || new Map();
  for (const [n, until] of held) if (until <= now) held.delete(n);
  const n = Math.max(list.reduce((m, r) => Math.max(m, r.round), 1), ...held.keys()) + 1;
  held.set(n, now + RESERVED_MS);
  reserved.set(key, held);
  return n;
}

export function isConflictFixText(text) {
  const t = String(text || '').slice(0, 4000);
  return /\bconflict(s|ed|ing)?\b/i.test(t) && /\b(merg\w*|rebas\w*|resolv\w*)\b/i.test(t);
}

export function continuedRoundOf({ projectKey, head, baseBranch, text, now = Date.now() }) {
  if (typeof projectKey !== 'string' || typeof head !== 'string' || !head || head === baseBranch || !isConflictFixText(text)) return null;
  try {
    const rows = getDb().prepare(`SELECT id, branch FROM pipelines
      WHERE project_key = ? AND target = 'project' AND archived_at IS NULL AND is_test IS NULL
      ORDER BY started_at DESC LIMIT 50`).all(projectKey);
    const branches = rows.map((r) => ({ id: r.id, b: j(r.branch) }));
    if (branches.some(({ b }) => b && !b.sameAsSource && b.source === head)) return null;
    const hit = branches.find(({ b }) => b && roundHead(b) === head && !b.branchDeleted);
    if (!hit) return null;
    const origin = roundOrigin(hit.id);
    const first = String(text).trim().split('\n').find(Boolean) || '';
    return { pipelineId: origin, round: nextRound(origin, now), request: first.slice(0, 200) || 'Resolve conflicts', by: 'resolve' };
  } catch { return null; }
}

export function releaseRound(origin, round) {
  const held = reserved.get(String(origin));
  if (held) held.delete(round);
}

export function _resetRounds() { reserved.clear(); }

const OUTCOME_KINDS = new Set(['pushed', 'ended', 'failed']);
export function cleanOutcome(o) {
  if (!o || typeof o !== 'object' || !OUTCOME_KINDS.has(o.kind)) return null;
  return { kind: o.kind, ...(o.sha ? { sha: String(o.sha).slice(0, 7) } : {}),
    ...(o.reason ? { reason: String(o.reason).slice(0, 60) } : {}), ...(o.stopped ? { stopped: String(o.stopped).slice(0, 60) } : {}) };
}

export function setRoundOutcome(pipelineId, outcome) {
  const o = cleanOutcome(outcome);
  if (!pipelineId || !o) return false;
  // Why: SQLite may check either condition first, and json_extract throws on a branch that is not JSON.
  const safe = 'CASE WHEN json_valid(branch) THEN branch END';
  const r = getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.roundOf.outcome', json(?))
    WHERE id = ? AND ${ROUND_OF_EXPR} IS NOT NULL AND json_extract(${safe}, '$.roundOf.outcome') IS NULL`)
    .run(JSON.stringify(o), String(pipelineId));
  return r.changes > 0;
}
