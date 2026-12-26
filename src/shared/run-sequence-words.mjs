import { reviewReasonShown } from './reviewer-stop-words.mjs';

export const GROW_STOP_REASONS = Object.freeze(['open-plans', 'no-plans', 'too-many', 'refused']);

export function isGrowStop(stop) {
  return !!stop && GROW_STOP_REASONS.includes(stop.reason);
}

export const CHANGED_NOTHING_CLAUSE = 'finished without changing anything';

export function sequenceStopHead({ title, reason, reviewReason } = {}) {
  const t = `“${title ?? ''}”`;
  if (reason === 'stopped') {
    const why = reviewReasonShown(reviewReason);
    return why ? `${t} was stopped by the reviewer: ${why}` : `${t} was stopped`;
  }
  if (reason === 'not-started') return `${t} could not start`;
  if (reason === 'no-changes') return `${t} ${CHANGED_NOTHING_CLAUSE}`;
  if (reason === 'open-plans') return `${t} has plans with open points`;
  if (reason === 'no-plans') return `${t} wrote no plans`;
  if (reason === 'too-many') return `${t} wrote too many plans`;
  if (reason === 'refused') return `The plans of ${t} could not be queued`;
  return `${t} failed`;
}

export function growStopText(view) {
  const v = view && typeof view === 'object' ? view : {};
  const g = v.grow && typeof v.grow === 'object' ? v.grow : {};
  const stop = v.stop && typeof v.stop === 'object' ? v.stop : null;
  const reason = stop ? stop.reason : g.reason;
  if (!GROW_STOP_REASONS.includes(reason)) return '';
  const members = Array.isArray(v.members) ? v.members : [];
  const first = members.find((m) => m && m.plans) || members[0] || null;
  const t = `“${(stop && stop.title) ?? (first && first.title) ?? ''}”`;
  const text = typeof g.text === 'string' ? g.text : '';
  if (reason === 'open-plans') {
    const open = (Array.isArray(g.open) ? g.open : []).filter((p) => p && typeof p === 'object');
    const n = Number.isInteger(g.plans) && g.plans >= 0 ? g.plans : 0;
    return `${t} has ${n} plans. ${open.length} still have open points: ${open.map((p) => String(p.title ?? '')).join(', ')}. Build anyway, or plan again.`;
  }
  if (reason === 'no-plans') return `${t} wrote no plans: ${text}`;
  if (reason === 'too-many') return `${t}: ${text}`;
  return `The plans of ${t} could not be queued: ${text}`;
}

export function buildMembersOf(view) {
  const members = view && Array.isArray(view.members) ? view.members : [];
  return members.filter((m) => m && !m.plans);
}

export function memberRunNumber(view, member) {
  if (!member || member.plans) return null;
  const members = view && Array.isArray(view.members) ? view.members : [];
  if (!(view && view.grow) && !members.some((m) => m && m.plans)) return Number.isInteger(member.position) ? member.position : null;
  const k = buildMembersOf(view).indexOf(member);
  return k < 0 ? null : k + 1;
}

export function sequenceStopLine(waiting) {
  const n = Number.isInteger(waiting) && waiting > 0 ? waiting : 0;
  if (n === 0) return 'It was the last run.';
  if (n === 1) return '1 run after it is waiting.';
  return `${n} runs after it are waiting.`;
}

export function sequenceStopAlso(alsoSkips) {
  const titles = Array.isArray(alsoSkips) ? alsoSkips.filter((t) => typeof t === 'string' && t) : [];
  return titles.length ? `Skip also leaves out: ${titles.join(', ')}.` : '';
}

export const SEQUENCE_VERB_DONE = Object.freeze({ retry: 'Retried', skip: 'Skipped', cancel: 'Canceled the rest', build: 'Building anyway',
  none: 'No longer stopped' });

export function sequenceVerbWord(verb, { grow = false } = {}) {
  if (typeof verb !== 'string' || !Object.hasOwn(SEQUENCE_VERB_DONE, verb)) return null;
  return grow && verb === 'retry' ? 'Planning again' : SEQUENCE_VERB_DONE[verb];
}
