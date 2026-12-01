// src/shared/shape/stop-description.mjs — the one shared description of a run stop: its title ("Your turn: …"), its
// main button (named by its result), its "Then: …" line, at most one other button and, when the main button is off,
// the reason. Every surface that draws a stop (the chat card, the feature page, the run page and its side panel) reads
// these words here. A button names an option of the stop by `value`; the answer posted is always that option's own
// payload (run-stops.mjs), so this module never builds one. Pure and browser-safe.
//
// STOP_DESCRIBERS is the registry, key → { match(stop), describe(stop, ctx) }. It is also the test seam: a test may
// swap an entry and restore it in `finally`; production code never writes to it. A stop no describer matches gives
// null, and its card draws today's question.
//
// Slice 8: every run stop of brief D7 has its describer. The five question stops (a requirement change with and without
// a proposed text, the outline, a role's objection, the Implementer's concern) are `pendingQuestion.stop` objects; the
// held and the stopped run are not questions, so heldRunStop / stoppedRunStop build their stop-shaped input, whose
// option values are the feature action keys (`start`, `resume`, `replan`). A described stop also carries `body`: the
// stop's own question text drawn under its title (null when the title says it all).
import { OUTLINE_FINDINGS_LINE } from './run-stops.mjs';
import { resumeLabel, heldResumeTitle } from './run-status.mjs';
import { STEP_DESCRIBERS } from './step-stops.mjs';
import { VERIFIER_DESCRIBERS } from './verifier.mjs';
import { SHIP_DESCRIBERS } from './ship-stops.mjs';
import { criteriaWords } from './stored-words.mjs';

const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const hasOption = (stop, value) => Array.isArray(stop.options) && stop.options.some((o) => o && o.value === value);

const joinNames = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

const RUN_PREFIX = /^\s*Run \d+\s*[·:]\s*/;
const ID = String.raw`\bR-[a-z]+-\d+\b`;
const ID_THEN_SEP = new RegExp(`${ID}\\s*[,·:]\\s*`, 'g');
const SEP_THEN_ID = new RegExp(`\\s*[,·:]\\s*${ID}`, 'g');
const BARE_ID = new RegExp(ID, 'g');

/** A text without its requirement ids and their separators (a `Run N ·` prefix stays); '' when nothing is left. */
export function stripRequirementIds(text) {
  return String(text ?? '').replace(ID_THEN_SEP, '').replace(SEP_THEN_ID, '').replace(BARE_ID, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s,·:]+|[\s,·:]+$/g, '');
}

/** A run title in the plain register: no `Run N ·` prefix and no requirement id; '' when nothing is left. */
export function plainRunTitle(title) {
  const t = String(title ?? '').slice(0, 300).trim();
  if (!t || t === '(untitled)') return '';
  return stripRequirementIds(t.replace(RUN_PREFIX, ''));
}

const THEN_REPLAN = 'the Planner rewrites the plan, then the run builds.';

/** "Run: the plan check did not pass" (brief D7), plus the row for a check that could not run. */
function describePlanCheck(stop, { plain, runTitle, check }) {
  const n = stop.run;
  const name = plainRunTitle(runTitle);
  const ran = check != null && typeof check === 'object';
  const total = ran ? count(check.total) : 0;
  const failed = ran ? Math.max(0, total - count(check.passed)) : 0;
  let title; let main;
  if (!ran) {
    title = plain ? `Your turn: the plan check of ${name || 'this run'} could not run` : `Your turn: run ${n}'s plan check could not run`;
    main = plain ? 'Re-plan it' : `Re-plan run ${n}`;
  } else {
    const of = `${failed} of ${plural(total, 'check')}`;
    const fix = plural(failed, 'failed check');
    title = plain ? `Your turn: the plan of ${name || 'this run'} failed ${of}` : `Your turn: run ${n}'s plan failed ${of}`;
    main = plain ? `Re-plan it for the ${fix}` : `Re-plan run ${n} for the ${fix}`;
  }
  const other = plain ? 'Build the plan as it is' : `Build run ${n}'s plan as it is`;
  return {
    key: 'plan-check', title, body: null, main: { label: main, value: 'revise' }, then: THEN_REPLAN,
    other: { label: other, value: 'approve' }, offReason: null,
  };
}

const titleOf = (runTitle) => plainRunTitle(runTitle) || 'this run';
const described = (key, stop, { title, main, then, other = null, offReason = null, body = stop.text ?? null }) => ({
  key, title, body, main, then, other, offReason,
});

/** A requirement stop's ids: its proposed changes' ids, else the ids its head names; [] when it names none. */
export const requirementIds = (stop) => (Array.isArray(stop.change) && stop.change.length
  ? stop.change.map((c) => c.id) : String(stop.head || '').match(BARE_ID) || []);

/** Decision 5: where a proposed change lands, after the fold's own marked row (req-change.mjs MARKED_ROW). */
function changeThen(stop, ids, plain, criteria = false) {
  const n = stop.run;
  const to = Number.isInteger(stop.landsRun) ? stop.landsRun : null;
  const as = stop.landsAs || 'none';
  const lead = plain ? `the ${criteriaWords(criteria).one} changes now` : `${joinNames(ids)} ${ids.length === 1 ? 'changes' : 'change'} now`;
  const owner = plain || to === null ? 'the run that owns it' : `run ${to}`;
  let rest;
  if (as === 'none' || (as === 'waiting' && to === n)) rest = plain ? 'this run plans from the new text' : `run ${n} plans from the new text`;
  else if (as === 'running') rest = `${owner} stops and re-plans`;
  else if (as === 'finished') rest = plain || to === null ? 'one run is added' : `run ${to} is added`;
  else rest = `${owner} plans from the new text`;
  return `${lead}; ${rest}. No undo.`;
}

/** "A requirement would have to change", with a proposed text: Change it re-plans from the new text. */
function describeRequirementChange(stop, { plain, criteria }) {
  const n = stop.run;
  const ids = requirementIds(stop);
  return described('requirement-change', stop, {
    title: plain ? `Your turn: change the ${criteriaWords(criteria).one}?` : `Your turn: change ${joinNames(ids)}?`,
    main: { label: plain ? 'Change it and re-plan' : `Change ${joinNames(ids)} and re-plan run ${n}`, value: 'change' },
    then: changeThen(stop, ids, plain, criteria),
    other: { label: plain ? 'Keep it as agreed' : `Keep ${joinNames(ids)} as agreed`, value: 'keep' },
  });
}

/** The same with no proposed text: keep the requirement, or stop the run so it can change. */
function describeRequirementKeep(stop, { plain, criteria }) {
  const n = stop.run;
  const ids = requirementIds(stop);
  const one = criteriaWords(criteria).one;
  const req = ids.length ? joinNames(ids) : `the ${one}`;
  return described('requirement-keep', stop, {
    title: plain ? `Your turn: keep the ${one} or stop this run` : `Your turn: keep ${req} or stop run ${n}`,
    main: { label: plain ? 'Keep it and build' : `Keep ${req} and build run ${n}`, value: 'keep' },
    then: plain ? 'the run builds the plan as written.' : `run ${n} builds the plan as written.`,
    other: { label: plain ? 'Stop this run so it can change' : `Stop run ${n} so ${req} can change`, value: 'change' },
  });
}

/** The outline would have to change. */
function describeOutline(stop, { plain, runTitle }) {
  const n = stop.run;
  return described('outline', stop, {
    title: plain ? `Your turn: the outline does not fit ${titleOf(runTitle)}` : `Your turn: the outline does not fit run ${n}`,
    main: { label: plain ? 'Build it as outlined' : `Build run ${n} as outlined`, value: 'keep' },
    then: 'the plan is built as written.',
    other: { label: plain ? 'Stop this run' : `Stop run ${n}`, value: 'change' },
  });
}

/** A role still objects after the fix cycles. An older stop with no `who` / `open` reads them from its head and
 *  findings line; with no count the other button accepts "as is". */
function describeObjection(stop, { plain, runTitle }) {
  const n = stop.run;
  const head = String(stop.head || '');
  const who = (typeof stop.who === 'string' && stop.who) || head.replace(RUN_PREFIX, '').replace(/\s+objects?$/, '').trim() || 'Code review';
  const many = head ? /\sobject$/.test(head) : / and /.test(who);
  const parsed = /^(\d+) findings? open$/.exec(String(stop.findingsLine || ''));
  const k = Number.isInteger(stop.open) ? stop.open : parsed ? Number(parsed[1]) : null;
  const subject = plain ? 'it' : `run ${n}`;
  return described('objection', stop, {
    title: `Your turn: ${who} ${many ? 'object' : 'objects'} ${plain ? `on ${titleOf(runTitle)}` : `in run ${n}`}`,
    main: { label: `Run one more fix cycle for ${who}`, value: 'another' },
    then: 'fixers and reviewers run once more. It can be paused.',
    other: { label: k === null ? `Accept ${subject} as is` : `Accept ${subject} with ${plural(k, 'finding')} open`, value: 'continue' },
  });
}

/** The Implementer still objects to the plan after a re-plan. */
function describeImplementer(stop, { plain, runTitle }) {
  const n = stop.run;
  return described('implementer', stop, {
    title: plain ? `Your turn: the Implementer objects to the plan of ${titleOf(runTitle)}` : `Your turn: the Implementer objects to run ${n}'s plan`,
    main: { label: plain ? 'Build the plan as written' : `Build run ${n}'s plan as written`, value: 'approve' },
    then: 'the run builds the plan as written.',
    other: { label: plain ? 'Re-plan it for this concern' : `Re-plan run ${n} for this concern`, value: 'revise' },
  });
}

/** A run held because the runs it builds on clash, or by "Ask before each run". It has no other button. */
function describeHeld(stop, { plain, runTitle }) {
  const n = stop.run;
  if (stop.clash) {
    const runs = Array.isArray(stop.clash.runs) ? stop.clash.runs.filter(Number.isInteger) : [];
    const on = runs.length ? `${runs.length === 1 ? 'run' : 'runs'} ${joinNames(runs)}` : 'the runs it builds on';
    return described('held', stop, {
      title: plain ? `Your turn: settle a clash before ${titleOf(runTitle)}` : `Your turn: settle the clash in run ${n}`,
      main: { label: plain ? 'Start it after settling the clash' : `Start run ${n} after settling the clash`, value: 'start' },
      then: plain ? `it starts once ${runs.length === 2 ? 'the two' : 'the runs it builds on'} no longer clash.` : `run ${n} starts once ${on} no longer clash.`,
    });
  }
  return described('held', stop, {
    title: plain ? `Your turn: start ${titleOf(runTitle)}` : `Your turn: start run ${n}`,
    main: { label: plain ? 'Start it now' : `Start run ${n} now`, value: 'start' },
    then: plain ? 'it starts and the rest follow.' : `run ${n} starts and the rest follow.`,
  });
}

/** A run that stopped (stopped, error or failed). Held for its turn, its Resume is off with the reason. */
function describeStopped(stop, { plain, runTitle }) {
  const n = stop.run;
  const held = Number.isInteger(stop.resumeHeld);
  const label = held || Number.isInteger(stop.resumeAfter)
    ? resumeLabel(stop.resumeAfter, held ? { heldAfter: stop.resumeHeld } : {})
    : plain ? 'Resume the run' : `Resume run ${n}`;
  return described('stopped', stop, {
    title: plain ? `Your turn: ${titleOf(runTitle)} stopped` : `Your turn: run ${n} stopped`,
    body: null,
    main: { label, value: 'resume' },
    then: held ? null : plain ? 'the run goes on and takes in finished work first.' : `run ${n} goes on and takes in finished work first.`,
    other: hasOption(stop, 'replan') ? { label: 'Re-plan the rest', value: 'replan' } : null,
    offReason: held ? heldResumeTitle(stop.resumeHeld) : null,
  });
}

const isRequirement = (stop) => stop.reason === 'requirement';

export const STOP_DESCRIBERS = new Map([
  ['plan-check', {
    match: (stop) => stop.reason === 'check' && !stop.form && stop.node !== 'n_verify'
      && hasOption(stop, 'revise') && hasOption(stop, 'approve'),
    describe: describePlanCheck,
  }],
  ['requirement-change', {
    match: (stop) => isRequirement(stop) && Array.isArray(stop.change),
    describe: describeRequirementChange,
  }],
  ['outline', {
    match: (stop) => isRequirement(stop) && !stop.change && stop.findingsLine === OUTLINE_FINDINGS_LINE,
    describe: describeOutline,
  }],
  ['requirement-keep', {
    match: isRequirement,
    describe: describeRequirementKeep,
  }],
  ['objection', {
    match: (stop) => stop.reason === 'objection' && hasOption(stop, 'another') && hasOption(stop, 'continue'),
    describe: describeObjection,
  }],
  ['implementer', {
    match: (stop) => stop.reason === 'objection' && hasOption(stop, 'revise') && hasOption(stop, 'approve'),
    describe: describeImplementer,
  }],
  ['held', {
    match: (stop) => stop.reason === 'held' && Number.isInteger(stop.run),
    describe: describeHeld,
  }],
  ['stopped', {
    match: (stop) => stop.reason === 'stopped' && Number.isInteger(stop.run),
    describe: describeStopped,
  }],
  // Run 10: the Verifier's gaps question and its stopped check (verifier.mjs).
  ...VERIFIER_DESCRIBERS,
  // Slice 9: the Start, Requirements, Prototype and Split steps (step-stops.mjs).
  ...STEP_DESCRIBERS,
  // Run 10: the Ship rows (ship-stops.mjs); the Ship card adopts them in a later run.
  ...SHIP_DESCRIBERS,
]);

const STOPPED_STATES = new Set(['stopped', 'error', 'failed']);

/** The held run (featureView.held, as featureCardModel's controls carry it) as a stop; null with no run number. */
export function heldRunStop(held) {
  if (!held || !Number.isInteger(held.index)) return null;
  const { index, reason, runs } = held;
  return { reason: 'held', run: index, clash: reason ? { runs: Array.isArray(runs) ? runs : [] } : null,
    text: reason ? `Run ${index} is held: ${reason}` : null, options: [{ value: 'start' }] };
}

/** The halted run ({index, state}) as a stop, with the controls' `resumeAfter`, `resumeHeld` and `rest`. Null for a
 *  paused run (brief E6: not a stop), any other state, or no run number. */
export function stoppedRunStop(halted, { resumeAfter = null, resumeHeld = null, rest = false } = {}) {
  if (!halted || !Number.isInteger(halted.index) || !STOPPED_STATES.has(halted.state)) return null;
  return { reason: 'stopped', run: halted.index, state: halted.state,
    resumeAfter: Number.isInteger(resumeAfter) ? resumeAfter : null, resumeHeld: Number.isInteger(resumeHeld) ? resumeHeld : null,
    options: [{ value: 'resume' }, ...(rest ? [{ value: 'replan' }] : [])] };
}

/**
 * The stop's description for a reader: `plain` for a plain-register lead, `runTitle` the run's own title, `check` the
 * plan check the stop was made from (null: it could not run), `picks` the Verifier gaps' picks (gap id → {answer, text};
 * null: Worca's pick for every gap). Null for a non-object stop or one no describer matches.
 * @returns {{key:string, title:string, body:string|null, main:{label:string,value:string}|null, then:string|null,
 *   other:{label:string,value:string,offReason?:string}|null, offReason:string|null}|null}
 */
export function describeStop(stop, { plain = false, runTitle = '', check = null, picks = null, criteria = false } = {}) {
  if (!stop || typeof stop !== 'object') return null;
  for (const [, d] of STOP_DESCRIBERS) {
    if (d.match(stop)) return d.describe(stop, { plain: plain === true, runTitle, check, picks, criteria: criteria === true });
  }
  return null;
}

// ── Shaper slice 4 (D4): the sentence of an answered stop, for the feature page's Decisions tab ───────────────────────
/** The words of an answered stop with no stored requirement text, by the answer's short word (one family with the
 *  stop card's own "Keep it as agreed"). Closed: an unknown short reads `answered`. */
export const GENERIC_STOP_WORDS = Object.freeze({
  keep: 'Kept a requirement as agreed',
  change: 'Changed a requirement',
  'another cycle': 'Started another review cycle',
  'accepted as is': 'Accepted the review as it is',
  're-plan': 'Sent the plan back to be re-planned',
  'approved as is': 'The plan was approved as written',
  'build the plan': 'The plan was built as it is',
  answered: 'Answered the run\'s question',
});

/** A requirement's text inside a sentence: no trailing full stop; its first letter lowered only before a lowercase one. */
const quoted = (text) => {
  const t = text.trim().replace(/\.$/, '');
  return /^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
};

/**
 * The sentence of an answered stop, read only from its record's facts ({short, reason, plan, ids, text}), so a later
 * edit of the requirement never rewrites it. A requirement stop names its one requirement's answer-time text
 * (technical: " · R-ux-4") or counts several; any other answer reads the generic words. Never throws.
 */
export function stopAnswerSentence(facts, { plain = false, criteria = false } = {}) {
  const w = criteriaWords(criteria === true);
  const f = facts && typeof facts === 'object' ? facts : {};
  const ids = Array.isArray(f.ids) ? f.ids.filter((x) => typeof x === 'string') : [];
  const short = typeof f.short === 'string' ? f.short : '';
  if (f.reason === 'requirement' && (short === 'keep' || short === 'change')) {
    const verb = short === 'keep' ? 'Kept' : 'Changed';
    if (ids.length === 1 && typeof f.text === 'string' && f.text.trim()) {
      return `${verb} ${quoted(f.text)}${plain === true ? '' : ` · ${ids[0]}`}`;
    }
    if (ids.length > 1) return short === 'keep' ? `Kept ${ids.length} ${w.many} as agreed` : `Changed ${ids.length} ${w.many}`;
  }
  if (f.plan === 'approve' && !(f.reason === 'requirement' && (short === 'keep' || short === 'change'))) return 'The plan was approved as written';
  if (criteria === true && (short === 'keep' || short === 'change')) return short === 'keep' ? `Kept a ${w.one} as agreed` : `Changed a ${w.one}`;
  return Object.hasOwn(GENERIC_STOP_WORDS, short) ? GENERIC_STOP_WORDS[short] : GENERIC_STOP_WORDS.answered;
}

// ── Shaper small runs slice 8 (R-po-5, D3, D4): plain run names, and the receipt of a held answer ─────────────────────
/** Each run's plain title by its position (else its index); empty and `(untitled)` titles are skipped. */
export function plainRunNames(items) {
  const names = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    const run = Number.isInteger(it.position) ? it.position : it.index;
    const name = Number.isInteger(run) ? plainRunTitle(it.title) : '';
    if (name) names.set(run, name);
  }
  return names;
}

/**
 * The receipt of a held answer: the Decisions row's sentence (stopAnswerSentence), built from the open stop and the
 * held option `value` as the orchestrator records them once the answer is delivered. '' when `value` is not one of
 * the stop's options. `kind` is the ask's kind ('plan', 'concern', 'gate', …).
 */
export function heldReceiptSentence(stop, value, { plain = false, kind = null, criteria = false } = {}) {
  const o = stop && Array.isArray(stop.options) ? stop.options.find((x) => x && x.value === value) : null;
  if (!o || value == null || value === '') return '';
  const d = o.payload && typeof o.payload === 'object' ? o.payload['decision'] : null;
  const ids = requirementIds(stop);
  const one = ids.length === 1 && Array.isArray(stop.change) && stop.change.length === 1 ? stop.change[0].from : null;
  const facts = { short: o.short || 'answered', reason: typeof stop.reason === 'string' ? stop.reason : null,
    plan: (kind === 'plan' || kind === 'concern') && (d === 'revise' || d === 'approve') ? d : null,
    ids, ...(typeof one === 'string' && one.trim() ? { text: one } : {}) };
  return stopAnswerSentence(facts, { plain: plain === true, criteria: criteria === true });
}
