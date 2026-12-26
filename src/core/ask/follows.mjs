import { ENDED_SET } from '../../shared/run-status.mjs';

export const FOLLOWS_ENDED_KEPT = 3;
export const FOLLOWS_MAX = 12;

const ENDED_SEQUENCE = new Set(['done', 'canceled']);
const ENDED_MEMBER = new Set(['done', 'failed', 'stopped', 'skipped', 'canceled']);
export const memberKey = (sequenceId, position) => `seq:${sequenceId}:${position}`;

const str = (v) => (typeof v === 'string' ? v : '');
const atMs = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
};

export function followsOf({ links = [], sequences = [], runOf = () => null, isLive = () => false } = {}) {
  const out = [];
  const rowOf = (l) => {
    try { return runOf(l) || null; } catch { return null; }
  };
  for (const l of Array.isArray(links) ? links : []) {
    if (!l || typeof l !== 'object' || l.origin === 'sequence') continue;
    const cardId = str(l.cardId) || null;
    const run = str(l.pipelineId) || null;
    const liveId = str(l.runId) || null;
    const key = cardId ? `card:${cardId}` : `run:${run || liveId || ''}`;
    const row = rowOf(l);
    if (row && row.gone === true) continue;
    const live = !!isLive({ id: liveId, pipelineId: run });
    const ended = row ? !live && ENDED_SET.has(str(row.status)) : ENDED_SET.has(str(l.status)) || !live;
    out.push({ key, kind: 'run', run, liveId, sequence: null, title: str(row && row.title) || 'Run',
      project: (row && str(row.project)) || null, origin: str(l.origin) || 'track', cardId, ended, at: str(l.createdAt) });
  }
  for (const v of Array.isArray(sequences) ? sequences : []) {
    if (!v || typeof v !== 'object' || !str(v.id)) continue;
    const members = (Array.isArray(v.members) ? v.members : []).filter((m) => m && typeof m === 'object' && Number.isInteger(m.position))
      .sort((a, b) => a.position - b.position);
    const over = ENDED_SEQUENCE.has(str(v.state));
    const held = !over && v.stop && typeof v.stop === 'object' ? v.stop.position : null;
    const none = !members.some((m) => str(m.run));
    members.forEach((m, i) => {
      if (!str(m.run) && !(none && i === 0 && !over)) return;
      if (str(m.run)) { const row = rowOf({ pipelineId: str(m.run) }); if (row && row.gone === true) return; }
      out.push({ key: memberKey(v.id, m.position), kind: 'run', run: str(m.run) || null, liveId: null, sequence: v.id,
        title: str(m.title) || str(v.title), project: str(v.project) || null, origin: 'sequence', cardId: str(v.askCardId) || null,
        ended: str(m.run) ? ENDED_MEMBER.has(str(m.state)) && m.position !== held : false, at: str(v.createdAt), pos: m.position,
        ...(m.plans === true ? { plans: true } : {}) });
    });
  }
  const byAt = (a, b) => atMs(a.at) - atMs(b.at) || (a.pos || 0) - (b.pos || 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const going = out.filter((f) => !f.ended).sort(byAt);
  const ended = out.filter((f) => f.ended).sort((a, b) => byAt(b, a)).slice(0, FOLLOWS_ENDED_KEPT);
  return [...going, ...ended].slice(0, FOLLOWS_MAX).map(({ pos, ...f }) => f);
}
