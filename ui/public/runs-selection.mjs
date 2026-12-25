// ui/public/runs-selection.mjs — Runs list selection (runs redesign §3.2, §5a.4): the ticked keys, the keys that drive
// them, and the action bar's counts from the shared eligibility table (src/shared/run-bulk.mjs), so the bar counts
// what the server will do.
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

/** Shift-click (spec §3.2): every visible key between `anchor` and `key`, inclusive, in list order. A missing anchor
 *  selects just `key`; a key outside `visible` selects nothing (the caller falls back to a toggle). */
export function rangeKeys(visible, anchor, key) {
  const a = visible.indexOf(anchor);
  const b = visible.indexOf(key);
  if (b < 0) return [];
  if (a < 0) return [key];
  return visible.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** 'toggle' | 'all' | 'clear' | null — the selection keys only (list-keys.mjs has the whole table). */
export function runsKeyAction(e, { size = 0 } = {}) {
  const a = listKeyAction(e, { size, list: 'runs' });
  return a === 'toggle' || a === 'all' || a === 'clear' ? a : null;
}

/** A list row as a bulk target (members for a group row). */
export function rowTarget(r) {
  const one = (x) => ({ id: x.pipelineId || x.ticketId || x.runId || x.key, title: x.title, state: x.model.state, prNeeds: !!x.model.prNeeds,
    status: x.run ? x.run.status : x.status, resumable: x.resumable !== false, pipelineId: x.pipelineId || null, runId: x.runId || null,
    ticketId: x.ticketId || (x.kind === 'sched' ? x.key.slice('sched:'.length) : null),
    labels: Array.isArray(x.labels) ? x.labels : [],
    // Plan 04 D17: a run sequence's waiting member is canceled only from its sequence (the server skips it too).
    ...(x.run && x.run.ticket && x.run.ticket.sequence ? { sequence: true } : {}) });
  if (r.kind !== 'chain') return one(r);
  return { id: r.key, title: r.title, state: r.model.state, groupId: r.groupId, groupKind: r.groupKind, members: r.members.map(one) };
}

/** The Label action's runs: every selected pipeline (a chain's members), deduped; rows without a pipeline id are skipped. */
export function labelTargets(targets) {
  const out = new Map();
  for (const t of targets) for (const x of (t.members || [t])) if (x.pipelineId && !out.has(x.pipelineId)) out.set(x.pipelineId, { pipelineId: x.pipelineId, labels: x.labels || [] });
  return [...out.values()];
}

/** The bar: label and, per action, how many it applies to, the title naming what it skips, and the plan. */
export function barModel(targets) {
  const act = (a) => {
    const plan = planBulk(a, targets);
    return { count: plan.apply.length + plan.cancel.length, title: skipText(plan), plan };
  };
  return { label: `${targets.length} selected`, stop: act('stop'), archive: act('archive'), delete: act('delete') };
}

/** The request body (D15): every group in `groups`, so the server treats its members as group members — feature /
 *  user groups by id (the server expands them), a plain chain with its member refs (it has no server id). */
const ref = ({ pipelineId = null, runId = null, ticketId = null }) => ({ pipelineId, runId, ticketId });
export function bulkBody(action, targets) {
  const groups = targets.filter((t) => t.members).map((t) => (t.groupKind === 'chain'
    ? { id: t.groupId, kind: 'chain', title: t.title, members: t.members.map(ref) }
    : { id: t.groupId, kind: t.groupKind, title: t.title }));
  return { action, targets: targets.filter((t) => !t.members).map(ref), groups };
}

/** The body of Archive and Delete: just the runs of the plan the person was asked about. One it skips is not sent, for it can
 *  have ended since. `unapplied`: those whose only copy of their work the confirm named; the server leaves any other that holds one.
 *  The waiting ones come first, as in the server's own order: none may start off a run that a part before it took away. */
export const planBody = ({ action, apply, cancel }) => ({ action, targets: [...cancel, ...apply].map(ref), groups: [],
  unapplied: apply.filter((t) => t.unapplied).map((t) => t.pipelineId) });
/** The body that sends `held` again, the runs the server left alone when it got `sent`: with a yes to the kinds of work it said
 *  they would lose, and to what the first confirm named. The yes is for a kind, not for the folder that was named: changes that
 *  appear in another checkout of the run while the question is open go too. A kind that nobody named is refused once more. */
export const heldBody = (sent, held) => ({ action: sent.action, targets: held.map((t) => ({ pipelineId: t.id })), groups: [],
  ...Object.fromEntries(LOST_KINDS.map((kind) => [kind, held.filter((t) => t.lost.includes(kind) || sent[kind]?.includes(t.id)).map((t) => t.id)])) });

/** `list` in the parts a bulk request takes, BULK_MAX each; an empty one is one part. */
export const inParts = (list) => Array.from({ length: Math.max(1, Math.ceil(list.length / BULK_MAX)) }, (_, i) => list.slice(i * BULK_MAX, (i + 1) * BULK_MAX));
/** `body` as the bodies the server takes. */
export function bulkParts(body) {
  return inParts([...body.groups.map((g) => ['groups', g]), ...body.targets.map((t) => ['targets', t])]).map((part) => {
    const of = (what) => part.filter(([k]) => k === what).map(([, x]) => x);
    const targets = of('targets');
    const ids = new Set(targets.map((t) => t.pipelineId));
    return { ...body, targets, groups: of('groups'), ...Object.fromEntries(LOST_KINDS.filter((kind) => body[kind]).map((kind) => [kind, body[kind].filter((id) => ids.has(id))])) };
  });
}

/** Group N's runs: every selected pipeline (a group row's members), deduped, with its title. */
export function pipelineTargets(targets) {
  const out = new Map();
  for (const t of targets) for (const x of (t.members || [t])) if (x.pipelineId && !out.has(x.pipelineId)) out.set(x.pipelineId, { pipelineId: x.pipelineId, title: x.title || '' });
  return [...out.values()];
}
