import { baseNotFetchedText } from '../../../src/shared/run-model.mjs';
import { MAX_FIX_RUNS } from '../../../src/shared/run-limits.mjs';

const ACTIVE = new Set(['starting', 'fixing', 'publishing']);
const REASONS = Object.freeze({
  cap: `gave up after ${MAX_FIX_RUNS} fix runs`,
  'fix-failed': 'the fix run failed',
  'fix-interrupted': 'the fix run was interrupted',
  'no-change': 'the fix run changed nothing',
  'remote-moved': 'the branch moved on the remote',
  'conflict-markers': 'conflict markers were left in',
  'base-not-merged': 'the base branch was not merged in',
  'push-refused': 'the push was refused',
  'start-refused': 'the fix run could not start',
  'launch-failed': 'the fix run failed to launch',
  'start-lost': 'the fix run never started',
  'branch-mismatch': "the pull request's branch is not the run's",
  'remote-missing': 'the branch is gone from the remote',
  'checkout-busy': 'the branch is checked out elsewhere',
  'checkout-foreign_holder': 'the branch is checked out in a folder that is not a run\'s local copy',
  diverged: 'the branch diverged from the remote',
  'fast-forward-failed': 'the branch could not be fast-forwarded',
  'origin-gone': 'the run that opened it is gone',
  'waiting-checkout': "the run's local copy is in use (an open terminal or a running action)",
  'waiting-run': 'a run is using the branch',
});

export function prWatchWaiting(view) {
  return !!view && view.status === 'watching' && String(view.reason || '').startsWith('waiting-');
}

export function prWatchReasonText(reason) {
  return baseNotFetchedText(reason) || REASONS[reason] || String(reason || 'unknown').replace(/-/g, ' ');
}

export function prWatchTooltip(number, view) {
  const head = `PR #${number}`;
  if (!view || typeof view !== 'object') return head;
  if (view.status === 'needs-person') return `${head} · watch stopped`;
  if (prWatchWaiting(view)) return `${head} · watch waiting`;
  return view.watching || ACTIVE.has(view.status) ? `${head} · watched` : head;
}

const STILL = Object.freeze({ checks: 'checks still failing', comments: 'review comments still open',
  changes: 'changes still requested', conflict: 'conflicts still there', behind: 'still behind the base' });

export function watchStoppedText(watch, kinds = []) {
  if (!watch || watch.status !== 'needs-person') return null;
  if (watch.reason === 'cap') {
    const still = (kinds || []).map((k) => STILL[k]).filter(Boolean);
    return `Watch stopped · ${watch.fixRuns || MAX_FIX_RUNS} fix runs${still.length ? `, ${still.join(' and ')}` : ''}`;
  }
  return `Watch stopped · ${prWatchReasonText(watch.reason)}`;
}

export function watchWaitingText(watch) {
  return prWatchWaiting(watch) ? `Watch waiting · ${prWatchReasonText(watch.reason)}` : null;
}

export function fixOutcomeText(outcome) {
  const o = outcome && typeof outcome === 'object' ? outcome : null;
  if (!o) return null;
  if (o.kind === 'pushed') {
    const stop = o.stopped === 'cap' ? ` · gave up after ${o.fixRuns || MAX_FIX_RUNS} fix runs`
      : o.stopped ? ` · watch stopped: ${prWatchReasonText(o.stopped)}` : '';
    return { text: `Pushed the fix${o.sha ? ` (${o.sha})` : ''}${stop}`, tone: 'ok' };
  }
  if (o.kind === 'ended') return { text: `Not pushed: the pull request was ${o.reason || 'closed'}`, tone: 'none' };
  return { text: `Not pushed: ${prWatchReasonText(o.reason)}`, tone: 'bad' };
}
