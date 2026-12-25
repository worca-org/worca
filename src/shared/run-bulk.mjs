// src/shared/run-bulk.mjs — which runs a Runs-list bulk action applies to (runs redesign §3.2). Pure:
// the action bar's preview (ui/public/runs-selection.mjs) and the server (src/core/run-bulk.mjs) both use it, so the
// counts the bar shows are the runs the server acts on. A target is { id, title, state (run-model.mjs state id),
// status? (raw), prNeeds? (a finished run raised to Needs you by its PR, D31), unapplied? (its own folder has the only copy
// of its work: Folder changes nobody applied, or with noProject? the files of a run without a project), members? (a group) }.
import { plural } from './text.mjs';

const STOPPABLE = new Set(['starting', 'working', 'needs-you', 'paused']);
const ENDED = new Set(['failed', 'stopped', 'ready', 'in-review', 'merged']);
export const BULK_ACTIONS = Object.freeze(['stop', 'archive', 'delete', 'restore']);
/** What Archive and Delete may take for good, each under the name a yes to it goes by: `unapplied`, the only copy of a run's work,
 *  which the list knows of, and `uncommitted`, changes in its checkout, which only the server finds. */
export const LOST_KINDS = Object.freeze(['unapplied', 'uncommitted']);
/** The most targets and groups one POST /api/runs/bulk takes. The page sends more in parts (runs-selection.mjs bulkParts). */
export const BULK_MAX = 500;

/** The state the bulk table reads: a PR-raised Needs you run is a finished, in-review run (nothing to stop). */
const bulkState = (t) => (t && t.prNeeds ? 'in-review' : t && t.state);
/** An interrupted run is never stopped, but Archive and Delete take it, resumable or not. */
const interrupted = (t) => !!t && t.status === 'interrupted';
/** An interrupted run that could still resume: Archive / Delete ask first. Only an explicit `resumable: false` says it
 *  never can — a live run in memory carries no flag and stays resumable. */
const resumableInterrupted = (t) => interrupted(t) && t.resumable !== false;

/** 'apply' | 'cancel' (a waiting run's ticket is cancelled) | 'skip'. A run sequence's waiting member (`sequence`,
 *  set by the browser's rowTarget) is never cancelled here: its sequence owns its ticket (plan 04 D17), and the
 *  server refuses that cancel, so the bar must not count it. */
export function bulkVerdict(action, t, { inGroup = false } = {}) {
  const s = bulkState(t);
  if (t && t.sequence && s === 'waiting') return 'skip';
  if (action === 'stop') {
    if (t && t.status === 'interrupted') return 'skip';
    if (STOPPABLE.has(s)) return 'apply';
    return s === 'waiting' && inGroup ? 'cancel' : 'skip';
  }
  // A ticket that never became a run (canceled / skipped) has no record to archive or delete.
  const neverRan = !!(t && t.ticketId && !t.pipelineId);
  // Restore applies to any archived record: an archived paused row reads Paused and restorePipeline makes it interrupted.
  if (action === 'restore') return neverRan ? 'skip' : 'apply';
  const over = ENDED.has(s) || interrupted(t);
  if (action === 'archive') return over && !neverRan ? 'apply' : 'skip';
  if (action === 'delete') return s === 'waiting' ? 'cancel' : over && !neverRan ? 'apply' : 'skip';
  return 'skip';
}

export function skipReason(action, t) {
  if (t.sequence && t.state === 'waiting') return 'part of a run sequence';
  if (action === 'stop') return t.status === 'interrupted' ? 'interrupted; resume it first' : t.state === 'waiting' ? 'not started yet' : 'already finished';
  // A waiting member carries its ticketId too (rowTarget): say "not started yet" before "never started".
  if (t.state === 'waiting') return 'not started yet';
  if (t.ticketId && !t.pipelineId) return 'never started';
  if (action === 'delete') return 'still running; stop it first';
  return t.state === 'waiting' ? 'not started yet' : 'still running';
}

/** Expand groups, dedupe by id, sort each target into apply / cancel / skip. */
export function planBulk(action, targets) {
  const plan = { action, apply: [], cancel: [], skip: [] };
  const seen = new Set();
  const visit = (t, inGroup) => {
    // A group whose members all failed to resolve (deleted) adds nothing, never a bogus "group:…" skip.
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

/** `list` ([{ reason }]) as [reason, its runs] each, in first-seen order. */
function byReason(list) {
  const by = new Map();
  for (const t of list) by.set(t.reason, [...(by.get(t.reason) || []), t]);
  return [...by];
}

/** "Skipped 1 still running: Fix login." per reason. */
export const skipText = (plan) => byReason(plan.skip).map(([reason, list]) => `Skipped ${list.length} ${reason}: ${names(list)}.`).join(' ');

/** Which runs an action left alone and why ([{ title, reason, lost? }]), for a toast. A toast does not scroll: three reasons, with
 *  three runs each, and of work that would be lost no folder (the question before it names all of them). */
export function leftAloneText(list) {
  const groups = byReason(list.map((t) => (t.lost?.length ? { ...t, reason: 'work that may be nowhere else' } : t)));
  const more = groups.slice(3).flatMap(([, of]) => of).length;
  return `Skipped ${list.length}: ${groups.slice(0, 3).map(([reason, of]) => `${names(of)} (${reason})`).join(', ')}${more ? ` and ${more} more` : ''}.`;
}

/** The one confirm for Stop and Delete (§3.2, §5a.3). Restore has none. Archive has none (it shows Undo, null here) unless it takes an
 *  interrupted run that could still resume, or the only copy of a run's work: Undo brings back the record, never the
 *  resume point or the files. */
export function bulkConfirm(action, plan) {
  const skipped = skipText(plan);
  const parked = plan.apply.filter(resumableInterrupted);
  const unapplied = plan.apply.filter((t) => t.unapplied && !t.noProject);
  const files = plan.apply.filter((t) => t.unapplied && t.noProject);
  const hold = (list) => `${runs(list.length)} hold${list.length === 1 ? 's' : ''}`;
  const lost = [parked.length ? `${parked.length} interrupted run${parked.length === 1 ? '' : 's'} can't be resumed afterwards: ${names(parked)}.` : '',
    unapplied.length ? `${hold(unapplied)} changes that were not applied to your folder; they are deleted for good: ${names(unapplied)}.` : '',
    files.length ? `${hold(files)} files that are nowhere else; they are deleted for good: ${names(files)}.` : ''].filter(Boolean).join(' ');
  if (action === 'restore') return null;   // Restore brings a record back: nothing to lose, nothing to ask
  if (action === 'archive') {
    return lost ? { title: `Archive ${runs(plan.apply.length)}?`, confirmLabel: 'Archive', danger: true, focus: 'cancel', message: [lost, skipped].filter(Boolean).join(' ') } : null;
  }
  if (action === 'stop') {
    const c = plan.cancel.length;
    // The headline counts what the bar and the result toast count: the stopped runs and the cancelled waiting ones.
    return { title: `Stop ${runs(plan.apply.length + c)}?`, confirmLabel: 'Stop', danger: true,
      message: [c ? `${c} waiting run${c === 1 ? ' is' : 's are'} cancelled: ${names(plan.cancel)}.` : '', skipped, 'Stopping cannot be undone.'].filter(Boolean).join(' ') };
  }
  // Issue #948: the Delete confirm opens on Cancel, as Archive's does, so a stray Enter keeps the runs.
  return { title: `Delete ${runs(plan.apply.length + plan.cancel.length)} permanently?`, confirmLabel: 'Delete', danger: true, focus: 'cancel',
    message: ['Deletes the run records, their files and local branches.',
      'Keeps remote branches, pull requests and their cost in Statistics (as "deleted run").', lost, skipped, 'There is no undo.'].filter(Boolean).join(' ') };
}

/** The second confirm of Archive and Delete: `held`, the runs the server left alone because they have, or may have, work that is
 *  nowhere else ([{ title, reason }]). No list knows of changes that were never committed: they show once the run is to go.
 *  `gone`: how many runs went before this question. */
export function heldConfirm(action, held, gone = 0) {
  const verb = action === 'delete' ? 'Delete' : 'Archive';
  const n = held.length;
  // All of them by name, however many: nothing else on the page tells which runs these are.
  return { title: `${verb} ${plural(n, gone ? 'more run' : 'run')}?`, confirmLabel: verb, danger: true, focus: 'cancel',
    message: [`${gone ? `${runs(gone)} ${gone === 1 ? 'is' : 'are'} ${verb.toLowerCase()}d. ` : ''}${runs(n)} ${n === 1 ? 'has or may have' : 'have or may have'} work that is nowhere else. It is deleted for good:`,
      ...held.map((t) => `${t.title}: ${t.reason}`)].join('\n') };
}

/** Whether Archive deleted the local branch of this branch record, or was deleting it when Worca stopped, and nobody can tell
 *  whether it went. What has that name now can be a person's. */
export const branchWent = (br) => !!(br?.archiveBranch?.gone || br?.archiveBranch?.deleting);

/** Those branches, from a run's branch records: [{ name, tip }]. `tip` is the commit a branch was at, the way back to what was on
 *  it for as long as git keeps that. */
export const deletedBranches = (records) => records.filter((br) => branchWent(br) && br.archiveBranch.tip)
  .map((br) => ({ name: br.feature, tip: br.archiveBranch.tip }));

/** What stayed behind of the runs that went ([{ title, warnings? }]), such as a branch that Archive kept: one text for a toast,
 *  which does not scroll, so in full of three runs. */
export function leftBehindText(done) {
  const left = done.filter((d) => d.warnings?.length);
  return [...left.slice(0, 3).flatMap((d) => d.warnings.map((w) => `${d.title}: ${w}.`)),
    ...(left.length > 3 ? [`Something was left in place for ${names(left.slice(3))} too.`] : [])].join(' ');
}
