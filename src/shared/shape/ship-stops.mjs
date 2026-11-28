// src/shared/shape/ship-stops.mjs — the Ship step of a marked feature (brief D7) as a stop of the one shared description
// (stop-description.mjs describeStop): marks open, notes open, or ready. Its main button is the Ship card's Create PR,
// off with the reason while anything is open; `summary` is the main the status head names. The rows carry no run number
// or requirement id, so both wordings read the same. This module never builds a payload. Pure and browser-safe.

const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);

/** The Ship step as a stop-shaped input: `marks` requirements to mark, `notes` to answer, `prs` the PRs it creates. */
export function shipStop({ marks = 0, notes = 0, prs = 1 } = {}) {
  return { reason: 'ship', marks: count(marks), notes: count(notes), prs: count(prs) || 1, options: [{ value: 'create' }] };
}

function describeShip(stop) {
  const { marks, notes, prs } = stop;
  const create = { label: prs > 1 ? `Create ${prs} PRs` : 'Create PR', value: 'create' };
  const row = (title, offReason, summary, then = null) => ({ key: 'ship', title, body: null, main: create, then, other: null, offReason, summary });
  if (marks) {
    return row(`Your turn: mark ${plural(marks, 'requirement')}`, `Blocked: ${marks} to mark${notes ? `, ${plural(notes, 'note')} to answer` : ''}`,
      { label: `Mark ${plural(marks, 'requirement')}`, value: 'mark' });
  }
  if (notes) {
    return row(`Your turn: answer ${plural(notes, 'note')}`, `Blocked: ${plural(notes, 'note')} to answer`,
      { label: `Answer ${plural(notes, 'note')}`, value: 'answer' });
  }
  return row(prs > 1 ? `Your turn: create ${prs} PRs` : 'Your turn: create the PR', null, create,
    prs > 1 ? `the branches are pushed and ${prs} stacked PRs open. No agents run.` : 'the branch is pushed and one PR opens. No agents run.');
}

/** The registry entry stop-description.mjs spreads into STOP_DESCRIBERS, after the steps. */
export const SHIP_DESCRIBERS = [['ship', { match: (stop) => !!stop && stop.reason === 'ship', describe: describeShip }]];
