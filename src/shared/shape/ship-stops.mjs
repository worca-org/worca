// src/shared/shape/ship-stops.mjs — the Ship step of a marked feature (brief D7) as a stop of the one shared description
// (stop-description.mjs describeStop): marks open, notes open, fix runs to add (slice 16), or ready. Its main button is
// the Ship card's Create PR (or, slice 16, the add of the fix runs), off with the reason while anything else is open;
// `summary` is the main the status head names. The rows carry no run number
// or requirement id, so both wordings read the same. This module never builds a payload. Pure and browser-safe.

import { fixRunPending } from './note-answers.mjs';
import { criteriaCount } from './stored-words.mjs';

const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
const OPEN_MARKS = new Set(['waiting', 'needs-reason']);

/** The Ship counts of featureView's ship.smallRuns: `marks` the waiting and needs-reason rows, `notes` the open
 *  findings with no answer, `prs` the PRs it creates (`newPrs`, else the order's length). Slice 16 (D9): `fixToAdd` the
 *  Fix now notes whose run is still to add (open, but not to answer), `fixAdded` those whose run is added. The status
 *  head and the card both read it. */
export function shipCounts(sr) {
  if (!sr) return { marks: 0, notes: 0, fixToAdd: 0, fixAdded: 0, prs: 0 };
  const marks = (Array.isArray(sr.confirmed) ? sr.confirmed : []).filter((r) => r && OPEN_MARKS.has(r.state)).length;
  const items = Array.isArray(sr.findings?.items) ? sr.findings.items.filter(Boolean) : [];
  const fixToAdd = items.filter(fixRunPending).length;
  const fixAdded = items.filter((f) => f.answer === 'fix' && Number.isInteger(f.run)).length;
  const notes = Math.max(0, (sr.findings?.open ?? 0) - fixToAdd);
  const prs = Number.isInteger(sr.newPrs) ? sr.newPrs : Array.isArray(sr.order) ? sr.order.length : 0;
  return { marks, notes, fixToAdd, fixAdded, prs };
}

/** The Ship card's count line (R-ux-3): the non-zero parts in a fixed order, or "Everything is marked and answered". */
export function shipCountLine({ marks = 0, notes = 0, fixToAdd = 0, fixAdded = 0, followUps = 0 } = {}) {
  const parts = [];
  if (count(marks)) parts.push(`${marks} to mark`);
  if (count(notes)) parts.push(`${plural(notes, 'note')} to answer`);
  if (count(fixToAdd)) parts.push(`${plural(fixToAdd, 'fix run')} to add`);
  if (count(fixAdded)) parts.push(`${plural(fixAdded, 'fix run')} added`);
  if (count(followUps)) parts.push(plural(followUps, 'follow-up'));
  return parts.length ? parts.join(' · ') : 'Everything is marked and answered';
}

/** A Ship section's count: 'mark' and 'note' read "{left} left" or "all {total} marked|answered"; 'checked' the total. */
export function shipSectionCount(kind, left, total) {
  if (kind === 'checked') return String(total);
  if (left > 0) return `${left} left`;
  return `all ${total} ${kind === 'note' ? 'answered' : 'marked'}`;
}

/** The Ship step as a stop-shaped input: `marks` requirements to mark, `notes` to answer, `fixToAdd` fix runs to add,
 *  `followUps` the notes on Follow up later (J5), `prs` the PRs it creates. */
export function shipStop({ marks = 0, notes = 0, fixToAdd = 0, followUps = 0, prs = 1 } = {}) {
  return { reason: 'ship', marks: count(marks), notes: count(notes), fixToAdd: count(fixToAdd), followUps: count(followUps), prs: count(prs) || 1, options: [{ value: 'create' }] };
}

function describeShip(stop, { criteria = false } = {}) {
  const { marks, notes, prs } = stop;
  const fixToAdd = count(stop.fixToAdd);
  const followUps = count(stop.followUps);
  const create = { label: prs > 1 ? `Create ${prs} PRs` : 'Create PR', value: 'create' };
  // Slice 16 (D9): while a fix run is to add, the main adds it, even while it is off for the marks or the notes.
  const fix = fixToAdd ? { label: `Add ${plural(fixToAdd, 'fix run')}, then check again`, value: 'fix-runs' } : null;
  const row = (title, offReason, summary, then = null) => ({ key: 'ship', title, body: null, main: fix || create, then, other: null, offReason, summary });
  if (marks) {
    return row(`Your turn: mark ${criteriaCount(marks, criteria)}`, `Blocked: ${marks} to mark${notes ? `, ${plural(notes, 'note')} to answer` : ''}`,
      { label: `Mark ${criteriaCount(marks, criteria)}`, value: 'mark' });
  }
  if (notes) {
    return row(`Your turn: answer ${plural(notes, 'note')}`, `Blocked: ${plural(notes, 'note')} to answer`,
      { label: `Answer ${plural(notes, 'note')}`, value: 'answer' });
  }
  if (fix) {
    // J5 (D12): the Then line names what the picks will do.
    const later = followUps ? `; ${plural(followUps, 'note')} ${followUps === 1 ? 'goes' : 'go'} into the pull request` : '';
    return row(`Your turn: add ${plural(fixToAdd, 'fix run')}`, null, fix,
      `${plural(fixToAdd, 'fix run')} ${fixToAdd === 1 ? 'starts' : 'start'} and the Verifier checks again${later}.`);
  }
  const listed = followUps ? ` ${plural(followUps, 'follow-up')} ${followUps === 1 ? 'is' : 'are'} listed in it.` : '';
  return row(prs > 1 ? `Your turn: create ${prs} PRs` : 'Your turn: create the PR', null, create,
    `${prs > 1 ? `the branches are pushed and ${prs} stacked PRs open. No agents run.` : 'the branch is pushed and one PR opens. No agents run.'}${listed}`);
}

/** The registry entry stop-description.mjs spreads into STOP_DESCRIBERS, after the steps. */
export const SHIP_DESCRIBERS = [['ship', { match: (stop) => !!stop && stop.reason === 'ship', describe: describeShip }]];
