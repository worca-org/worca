import { BULK_MAX, LOST_KINDS, planBulk, skipText } from '../../src/shared/run-bulk.mjs';
import { listKeyAction } from './list-keys.mjs';

export function createRunsSelection() {
  const set = new Set();
  return {
    has: (k) => set.has(k),
    toggle(k) { if (set.has(k)) set.delete(k); else set.add(k); },
    selectAll(keys) { for (const k of keys) set.add(k); },
    prune(present) { for (const k of [...set]) if (!present.has(k)) set.delete(k); },
    clear() { set.clear(); },
    keys: () => set.values(),
    get size() { return set.size; },
  };
}

export function rangeKeys(visible, anchor, key) {
  const a = visible.indexOf(anchor);
  const b = visible.indexOf(key);
  if (b < 0) return [];
  if (a < 0) return [key];
  return visible.slice(Math.min(a, b), Math.max(a, b) + 1);
}

export function runsKeyAction(e, { size = 0 } = {}) {
  const a = listKeyAction(e, { size, list: 'runs' });
  return a === 'toggle' || a === 'all' || a === 'clear' ? a : null;
}

export function rowTarget(r) {
  const one = (x) => ({ id: x.pipelineId || x.ticketId || x.runId || x.key, title: x.title, state: x.model.state, prNeeds: !!x.model.prNeeds,
    status: x.run ? x.run.status : x.status, resumable: x.resumable !== false, pipelineId: x.pipelineId || null, runId: x.runId || null,
    ticketId: x.ticketId || (x.kind === 'sched' ? x.key.slice('sched:'.length) : null),
    labels: Array.isArray(x.labels) ? x.labels : [],
    ...(x.run && x.run.ticket && x.run.ticket.sequence ? { sequence: true } : {}) });
  if (r.kind !== 'chain') return one(r);
  return { id: r.key, title: r.title, state: r.model.state, groupId: r.groupId, groupKind: r.groupKind, members: r.members.map(one) };
}

export function labelTargets(targets) {
  const out = new Map();
  for (const t of targets) for (const x of (t.members || [t])) if (x.pipelineId && !out.has(x.pipelineId)) out.set(x.pipelineId, { pipelineId: x.pipelineId, labels: x.labels || [] });
  return [...out.values()];
}

export function barModel(targets) {
  const act = (a) => {
    const plan = planBulk(a, targets);
    return { count: plan.apply.length + plan.cancel.length, title: skipText(plan), plan };
  };
  return { label: `${targets.length} selected`, stop: act('stop'), archive: act('archive'), delete: act('delete') };
}

const ref = ({ pipelineId = null, runId = null, ticketId = null }) => ({ pipelineId, runId, ticketId });
export function bulkBody(action, targets) {
  const groups = targets.filter((t) => t.members).map((t) => (t.groupKind === 'chain'
    ? { id: t.groupId, kind: 'chain', title: t.title, members: t.members.map(ref) }
    : { id: t.groupId, kind: t.groupKind, title: t.title }));
  return { action, targets: targets.filter((t) => !t.members).map(ref), groups };
}

export const planBody = ({ action, apply, cancel }) => ({ action, targets: [...cancel, ...apply].map(ref), groups: [],
  unapplied: apply.filter((t) => t.unapplied).map((t) => t.pipelineId) });
export const heldBody = (sent, held) => ({ action: sent.action, targets: held.map((t) => ({ pipelineId: t.id })), groups: [],
  ...Object.fromEntries(LOST_KINDS.map((kind) => [kind, held.filter((t) => t.lost.includes(kind) || sent[kind]?.includes(t.id)).map((t) => t.id)])) });

export const inParts = (list) => Array.from({ length: Math.max(1, Math.ceil(list.length / BULK_MAX)) }, (_, i) => list.slice(i * BULK_MAX, (i + 1) * BULK_MAX));
export function bulkParts(body) {
  return inParts([...body.groups.map((g) => ['groups', g]), ...body.targets.map((t) => ['targets', t])]).map((part) => {
    const of = (what) => part.filter(([k]) => k === what).map(([, x]) => x);
    const targets = of('targets');
    const ids = new Set(targets.map((t) => t.pipelineId));
    return { ...body, targets, groups: of('groups'), ...Object.fromEntries(LOST_KINDS.filter((kind) => body[kind]).map((kind) => [kind, body[kind].filter((id) => ids.has(id))])) };
  });
}

export function pipelineTargets(targets) {
  const out = new Map();
  for (const t of targets) for (const x of (t.members || [t])) if (x.pipelineId && !out.has(x.pipelineId)) out.set(x.pipelineId, { pipelineId: x.pipelineId, title: x.title || '' });
  return [...out.values()];
}
