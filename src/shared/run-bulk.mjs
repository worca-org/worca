import { plural } from './text.mjs';

const STOPPABLE = new Set(['starting', 'working', 'needs-you', 'paused']);
const ENDED = new Set(['failed', 'stopped', 'ready', 'in-review', 'merged']);
export const BULK_ACTIONS = Object.freeze(['stop', 'archive', 'delete', 'restore']);
export const LOST_KINDS = Object.freeze(['unapplied', 'uncommitted']);
export const BULK_MAX = 500;

const bulkState = (t) => (t && t.prNeeds ? 'in-review' : t && t.state);
const interrupted = (t) => !!t && t.status === 'interrupted';
const resumableInterrupted = (t) => interrupted(t) && t.resumable !== false;

export function bulkVerdict(action, t, { inGroup = false } = {}) {
  const s = bulkState(t);
  if (t && t.sequence && s === 'waiting') return 'skip';
  if (action === 'stop') {
    if (t && t.status === 'interrupted') return 'skip';
    if (STOPPABLE.has(s)) return 'apply';
    return s === 'waiting' && inGroup ? 'cancel' : 'skip';
  }
  const neverRan = !!(t && t.ticketId && !t.pipelineId);
  if (action === 'restore') return neverRan ? 'skip' : 'apply';
  const over = ENDED.has(s) || interrupted(t);
  if (action === 'archive') return over && !neverRan ? 'apply' : 'skip';
  if (action === 'delete') return s === 'waiting' ? 'cancel' : over && !neverRan ? 'apply' : 'skip';
  return 'skip';
}

export function skipReason(action, t) {
  if (t.sequence && t.state === 'waiting') return 'part of a run sequence';
  if (action === 'stop') return t.status === 'interrupted' ? 'interrupted; resume it first' : t.state === 'waiting' ? 'not started yet' : 'already finished';
  if (t.state === 'waiting') return 'not started yet';
  if (t.ticketId && !t.pipelineId) return 'never started';
  if (action === 'delete') return 'still running; stop it first';
  return t.state === 'waiting' ? 'not started yet' : 'still running';
}

export function planBulk(action, targets) {
  const plan = { action, apply: [], cancel: [], skip: [] };
  const seen = new Set();
  const visit = (t, inGroup) => {
    if (Array.isArray(t.members)) { for (const m of t.members) visit(m, true); return; }
    if (seen.has(t.id)) return;
    seen.add(t.id);
    const v = bulkVerdict(action, t, { inGroup });
    if (v === 'skip') plan.skip.push({ ...t, reason: skipReason(action, t) });
    else plan[v].push(t);
  };
  for (const t of targets || []) visit(t, false);
  return plan;
}

const runs = (n) => plural(n, 'run');
const names = (list) => list.slice(0, 3).map((t) => t.title).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');

function byReason(list) {
  const by = new Map();
  for (const t of list) by.set(t.reason, [...(by.get(t.reason) || []), t]);
  return [...by];
}

export const skipText = (plan) => byReason(plan.skip).map(([reason, list]) => `Skipped ${list.length} ${reason}: ${names(list)}.`).join(' ');

export function leftAloneText(list) {
  const groups = byReason(list.map((t) => (t.lost?.length ? { ...t, reason: 'work that may be nowhere else' } : t)));
  const more = groups.slice(3).flatMap(([, of]) => of).length;
  return `Skipped ${list.length}: ${groups.slice(0, 3).map(([reason, of]) => `${names(of)} (${reason})`).join(', ')}${more ? ` and ${more} more` : ''}.`;
}

export function bulkConfirm(action, plan) {
  const skipped = skipText(plan);
  const parked = plan.apply.filter(resumableInterrupted);
  const unapplied = plan.apply.filter((t) => t.unapplied && !t.noProject);
  const files = plan.apply.filter((t) => t.unapplied && t.noProject);
  const hold = (list) => `${runs(list.length)} hold${list.length === 1 ? 's' : ''}`;
  const lost = [parked.length ? `${parked.length} interrupted run${parked.length === 1 ? '' : 's'} can't be resumed afterwards: ${names(parked)}.` : '',
    unapplied.length ? `${hold(unapplied)} changes that were not applied to your folder; they are deleted for good: ${names(unapplied)}.` : '',
    files.length ? `${hold(files)} files that are nowhere else; they are deleted for good: ${names(files)}.` : ''].filter(Boolean).join(' ');
  if (action === 'restore') return null;
  if (action === 'archive') {
    return lost ? { title: `Archive ${runs(plan.apply.length)}?`, confirmLabel: 'Archive', danger: true, focus: 'cancel', message: [lost, skipped].filter(Boolean).join(' ') } : null;
  }
  if (action === 'stop') {
    const c = plan.cancel.length;
    return { title: `Stop ${runs(plan.apply.length + c)}?`, confirmLabel: 'Stop', danger: true,
      message: [c ? `${c} waiting run${c === 1 ? ' is' : 's are'} cancelled: ${names(plan.cancel)}.` : '', skipped, 'Stopping cannot be undone.'].filter(Boolean).join(' ') };
  }
  return { title: `Delete ${runs(plan.apply.length + plan.cancel.length)} permanently?`, confirmLabel: 'Delete', danger: true, focus: 'cancel',
    message: ['Deletes the run records, their files and local branches.',
      'Keeps remote branches, pull requests and their cost in Statistics (as "deleted run").', lost, skipped, 'There is no undo.'].filter(Boolean).join(' ') };
}

export function heldConfirm(action, held, gone = 0) {
  const verb = action === 'delete' ? 'Delete' : 'Archive';
  const n = held.length;
  return { title: `${verb} ${plural(n, gone ? 'more run' : 'run')}?`, confirmLabel: verb, danger: true, focus: 'cancel',
    message: [`${gone ? `${runs(gone)} ${gone === 1 ? 'is' : 'are'} ${verb.toLowerCase()}d. ` : ''}${runs(n)} ${n === 1 ? 'has or may have' : 'have or may have'} work that is nowhere else. It is deleted for good:`,
      ...held.map((t) => `${t.title}: ${t.reason}`)].join('\n') };
}

export const branchWent = (br) => !!(br?.archiveBranch?.gone || br?.archiveBranch?.deleting);

export const deletedBranches = (records) => records.filter((br) => branchWent(br) && br.archiveBranch.tip)
  .map((br) => ({ name: br.feature, tip: br.archiveBranch.tip }));

export function leftBehindText(done) {
  const left = done.filter((d) => d.warnings?.length);
  return [...left.slice(0, 3).flatMap((d) => d.warnings.map((w) => `${d.title}: ${w}.`)),
    ...(left.length > 3 ? [`Something was left in place for ${names(left.slice(3))} too.`] : [])].join(' ');
}
