// src/shared/shape/step-stops.mjs — the four feature steps of a marked run (Start, Requirements, Prototype, Split) as
// stops of the one shared description (stop-description.mjs describeStop): their title, main button, "Then: …" line,
// at most one other button and the reason a button is off (brief D7). Each card builds its stop-shaped input with one
// builder here; a button names an option of that stop by `value`, and the card posts that option's own answer, so this
// module never builds a payload. Pure and browser-safe.
import { applyOutlineEdits, splitBlockers } from './slices.mjs';
import { careStory } from './story.mjs';
import { criteriaCount, criteriaWords } from './stored-words.mjs';

const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const whole = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
const step = (name, facts, values) => ({ reason: 'step', step: name, ...facts, options: values.map((value) => ({ value })) });
const ASK_FOR_CHANGES = 'Ask for changes';
const askFor = (stop) => (stop.options.some((o) => o.value === 'revise') ? { label: ASK_FOR_CHANGES, value: 'revise' } : null);
const row = (key, { title, main = null, then = null, other = null, offReason = null }) => ({ key, title, body: null, main, then, other, offReason });

/** The Start step (the Care ask): the requirement count the roles are about to write, and whether it shows a story. */
export function careStepStop(pq) {
  const facts = (pq && pq.care && pq.care.facts) || {};
  return step('start', { requirements: whole(facts.requirements), story: !!careStory(pq) }, ['start']);
}

/** The Requirements step. `agreed` / `failing` are the card's row counts, `agreeOff` the app's own reason Agree is off
 *  ('' when it is on), `waiting` the decisions not on screen yet. Null with no row to agree or fix. */
export function requirementsStepStop({ agreed = 0, failing = 0, revisable = false, prototypeNext = false, agreeOff = '', waiting = false } = {}) {
  if (!count(agreed) && !count(failing)) return null;
  return step('requirements', { agreed: count(agreed), failing: count(failing), revisable: revisable === true, prototypeNext: prototypeNext === true,
    agreeOff: typeof agreeOff === 'string' ? agreeOff : '', waiting: waiting === true }, ['approve', ...(revisable === true ? ['revise'] : [])]);
}

const PROTOTYPE_OPTIONS = { offered: ['build', 'skip'], failed: ['build', 'skip'], built: ['confirm'], remark: ['change', 'keep'] };

/** The Prototype step's answerable moments (the ask's `prototype`); null for the working ones. Lean is the ask's own
 *  offer: Skip first. */
export function prototypeStepStop(p) {
  const v = p || {};
  const moment = v.moment || v.state || '';
  if (!PROTOTYPE_OPTIONS[moment]) return null;
  const remarkId = v.remark && typeof v.remark.id === 'string' && v.remark.id ? v.remark.id : null;
  return step('prototype', { moment, lean: !!(v.offer && v.offer.primary === 'skip'), screens: Array.isArray(v.screens) ? v.screens.length : 0, remarkId },
    PROTOTYPE_OPTIONS[moment]);
}

/** The Split step: `n` runs after the card's edits, `refused` a rule nobody can waive fails, `objections` still open. */
export function splitStepStop({ n = 0, refused = false, objections = 0, revisable = false } = {}) {
  return step('split', { n: Number.isInteger(n) && n >= 0 ? n : 0, refused: refused === true, objections: count(objections) },
    ['approve', ...(revisable === true ? ['revise'] : [])]);
}

/** The edits a small-runs Split re-ask opens with: the carried merge, remove and confirm edits (plan.edits, L5) when
 *  they apply to the asked outline, else none. The Split card, the planning row and the server all read it. */
export function splitOpenedEdits(plan) {
  const asked = plan && plan.outline;
  const carried = plan && Array.isArray(plan.edits) ? plan.edits.filter((e) => e && typeof e.id === 'string' && ['merge', 'remove', 'confirm'].includes(e.op)) : [];
  return carried.length && asked && applyOutlineEdits(asked, carried).ok ? carried : [];
}

/** A marked Split ask's stop as the card opens it (slice 21, D1): the asked outline plus the carried edits, refused when
 *  a rule nobody can waive fails, the open objections, Ask for changes when revisable. Null without an outline. The
 *  caller gates on the marker and catches a malformed outline. */
export function splitAskStop(plan) {
  if (!plan || typeof plan !== 'object' || !plan.outline || !Array.isArray(plan.outline.slices)) return null;
  const edits = splitOpenedEdits(plan);
  const opened = edits.length ? applyOutlineEdits(plan.outline, edits).outline : plan.outline;
  return splitStepStop({ n: opened.slices.length, refused: !splitBlockers(opened, [], { smallRuns: true, care: plan.care }).ok,
    objections: (plan.challenge && plan.challenge.open) || 0, revisable: plan.revisable === true });
}

/** The words beside the first step's Effort indicator (the Effort cannot change once Start is pressed). */
export const START_FIXED = 'fixed after Start';

function describeStart(stop, { criteria } = {}) {
  const w = criteriaWords(criteria);
  return row('start', {
    title: stop.story ? 'Your turn: check the story and start' : 'Your turn: pick the effort',
    main: { label: w.start, value: 'start' },
    then: `the roles write the ${w.many}.`,
  });
}

function describeRequirements(stop, { criteria } = {}) {
  const { agreed, failing } = stop;
  const agree = { label: `Agree ${criteriaCount(agreed, criteria)}`, value: 'approve' };
  const revise = askFor(stop);
  if (failing) {
    const off = stop.agreeOff || `${failing} to fix`;
    const title = `Your turn: fix ${criteriaCount(failing, criteria)}`;
    // Not revisable: the off Agree is the only button, so it is the main one and the row has no Then line.
    if (!revise) return row('requirements-fix', { title, main: agree, offReason: off });
    return row('requirements-fix', { title, main: { label: `Ask for changes to ${criteriaCount(failing, criteria)}`, value: 'revise' },
      then: 'the roles write another round.', other: { ...agree, offReason: off } });
  }
  return row('requirements', {
    title: `Your turn: agree ${criteriaCount(agreed, criteria)}`, main: agree,
    then: `${stop.prototypeNext ? 'the prototype is offered' : 'the runs are proposed'}. ${criteria ? 'A criterion can still change later' : 'A requirement can still change later'}.`,
    other: revise, offReason: stop.agreeOff || null,
  });
}

const BUILD = { label: 'Build the prototype', value: 'build' };
const SKIP = { label: 'Skip the prototype', value: 'skip' };

function describePrototype(stop, { plain, criteria }) {
  switch (stop.moment) {
    case 'offered': return stop.lean
      ? row('prototype-offered-lean', { title: 'Your turn: skip the prototype?', main: SKIP, then: 'the split follows now. Cannot be undone.', other: BUILD })
      : row('prototype-offered', { title: 'Your turn: prototype the screens first?', main: BUILD,
        then: "Design's agents build the screens; you confirm before the split.", other: SKIP });
    case 'failed': return row('prototype-failed', { title: 'Your turn: the prototype did not build',
      main: { label: 'Build the prototype again', value: 'build' }, then: 'Design starts a fresh build.', other: SKIP });
    case 'built': return row('prototype-built', { title: 'Your turn: confirm the prototype',
      main: { label: stop.screens ? `Confirm the prototype of ${plural(stop.screens, 'screen')}` : 'Confirm the prototype', value: 'confirm' },
      then: 'this version becomes the reference; the split follows. No undo.' });
    default: {
      const id = plain ? null : stop.remarkId;
      return row('prototype-remark', {
        title: `Your turn: change ${id || `the ${criteriaWords(criteria).one}`}?`,
        main: { label: `Change ${id || 'it'} and rebuild its screens`, value: 'change' },
        then: `the ${criteriaWords(criteria).one} is rewritten and Design rebuilds its screens.`,
        other: { label: `Keep ${id || 'it'} as it is`, value: 'keep' },
      });
    }
  }
}

/** Precedence: refused, then one run left, then objections open, then approve. */
function describeSplit(stop) {
  const { n, objections: k } = stop;
  const other = askFor(stop);
  if (stop.refused) return row('split-refused', { title: 'Your turn: fix the split', other });
  if (n < 2) return row('split-one', { title: 'Your turn: plan it as one?', main: { label: 'Plan it as one', value: 'approve' },
    then: 'the whole task is planned as one run.', other });
  if (k) return row('split-objections', { title: `Your turn: ${plural(k, 'objection')} ${k === 1 ? 'is' : 'are'} open`,
    main: { label: `Start ${plural(n, 'run')} and keep the split`, value: 'approve' }, then: `run 1 starts now. Recorded as ${plural(k, 'objection')} kept.`, other });
  return row('split', { title: `Your turn: approve ${plural(n, 'run')}`, main: { label: `Start ${plural(n, 'run')}, one after another`, value: 'approve' },
    then: 'run 1 starts now, the rest follow. Pause and Stop stay.', other });
}

const isStep = (key) => (stop) => !!stop && stop.reason === 'step' && stop.step === key;

/** The registry entries stop-description.mjs spreads into STOP_DESCRIBERS, after the run stops. */
export const STEP_DESCRIBERS = [
  ['start', { match: isStep('start'), describe: describeStart }],
  ['requirements', { match: isStep('requirements'), describe: describeRequirements }],
  ['prototype', { match: isStep('prototype'), describe: describePrototype }],
  ['split', { match: isStep('split'), describe: describeSplit }],
];
