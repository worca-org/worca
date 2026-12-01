// src/shared/shape/working-run.mjs — Shaper small runs, slice 7 (G1-G6): the one description of a working run, its
// stage, then what it does ("Review · fixing 1 finding"). Pure and browser-safe, with no markup: the Runs list rows, the
// Chat card and feature page rows and the run page head all read it, so one step reads the same on every surface. It
// imports only the stage labels: run-status.mjs, run-agents.mjs and stop-description.mjs import each other in a chain
// that ends here, so importing any of them would make a cycle.
import { STAGE_LABEL } from '../run-progress.mjs';

/** The stages a run works in; `ready` (and anything else) is not a working stage. */
export const WORKING_STAGES = Object.freeze(['plan', 'build', 'review']);

/** The steps of each stage that say what they do; any other step of the stage says nothing the bar does not. */
const PLAN_WRITERS = new Set(['n_plan', 'n_refine']);
/** The steps that run in the Review stage as review steps; any other step there is a fix. */
const REVIEW_STEPS = new Set(['n_review', 'n_check', 'n_webui']);

const isObj = (x) => !!x && typeof x === 'object';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "A", "A and B", "A, B and C" (role-review.mjs joinLabels' rule). */
const joinLabels = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const countOf = (d) => (Number.isInteger(d.fixing) && d.fixing > 0 ? d.fixing : null);
const fixing = (n) => (n == null ? 'fixing' : `fixing ${plural(n, 'finding')}`);

/** Slice 9 (G7): the one sentence every surface says while the Verifier checks a feature. */
export const VERIFIER_CHECKING = 'The Verifier is checking the result against the story criteria';

/**
 * A Verifier round's fact: `round 1`, from round 2 with the fix runs of the round before (`round 2 · after 4 fix runs`).
 * An unknown or 0 count reads the round alone; a round that is not an integer >= 1 gives null.
 * @param {number} round @param {number|null} [fixRuns] @returns {string|null}
 */
export function verifierRoundText(round, fixRuns) {
  if (!Number.isInteger(round) || round < 1) return null;
  const k = round >= 2 && Number.isInteger(fixRuns) && fixRuns >= 1 ? fixRuns : 0;
  return k ? `round ${round} · after ${plural(k, 'fix run')}` : `round ${round}`;
}

/** What the step does, under its stage: '' when the stage bar already says all there is. */
function detailOf(stage, step, d) {
  const n = countOf(d);
  if (stage === 'plan') {
    if (step === 'n_roles') return `reviewing the plan${Number.isInteger(d.roleRound) && d.roleRound >= 2 ? `, round ${d.roleRound}` : ''}`;
    if (step === 'n_refine' && n != null) return fixing(n);
    return PLAN_WRITERS.has(step) ? 'writing the plan' : '';
  }
  if (stage === 'build') return step === 'n_tests' ? 'writing tests' : '';
  // Review: a review step says nothing more than the bar; a node of an earlier stage running again is a fix.
  return !step || REVIEW_STEPS.has(step) ? '' : fixing(n);
}

/**
 * The description of a working run. Null when `input` is not an object, the run is held (`held === true`: slice 8
 * words it), `verifierRound` is an integer below 1, or `stage` is not a working stage: the caller then keeps today's
 * words. An integer `verifierRound >= 1` is a Verifier round (slice 9): the one checking sentence and its round, the
 * same in both wordings. Never throws.
 * @param {{stage: string, step?: string|null, detail?: {fixing?: number|null, fixingBy?: string[], roleRound?: number|null},
 *   held?: boolean, verifierRound?: number|null, fixRuns?: number|null, form?: 'technical'|'plain',
 *   run?: {index?: number|null, title?: string}}} input
 * @returns {{stage: string, stageLabel: string, detail: string, line: string, featureLine: string, sentence: string}|null}
 */
export function describeWorkingRun(input) {
  if (!isObj(input) || input.held === true) return null;
  if (Number.isInteger(input.verifierRound)) {
    const detail = verifierRoundText(input.verifierRound, input.fixRuns);
    if (!detail) return null;
    const line = `${VERIFIER_CHECKING} · ${detail}`;
    return { stage: 'verify', stageLabel: 'Verifier', detail, line, featureLine: line, sentence: VERIFIER_CHECKING };
  }
  const { stage } = input;
  if (!WORKING_STAGES.includes(stage)) return null;
  const d = isObj(input.detail) ? input.detail : {};
  const run = isObj(input.run) ? input.run : {};
  const stageLabel = STAGE_LABEL[stage];
  const detail = detailOf(stage, input.step || null, d);
  const line = detail ? `${stageLabel} · ${detail}` : stageLabel;
  const title = typeof run.title === 'string' ? run.title : '';
  const featureLine = input.form === 'plain'
    ? (title ? `${title} · ${line}` : line)
    : (Number.isInteger(run.index) ? `Run ${run.index} · ${line}` : line);
  const by = Array.isArray(d.fixingBy) ? [...new Set(d.fixingBy.filter((x) => typeof x === 'string' && x))] : [];
  const n = countOf(d);
  const sentence = detail.startsWith('fixing') && n != null && by.length
    ? `Fixing ${plural(n, 'finding')} from ${joinLabels(by)}`
    : detail ? detail.charAt(0).toUpperCase() + detail.slice(1) : '';
  return { stage, stageLabel, detail, line, featureLine, sentence };
}
