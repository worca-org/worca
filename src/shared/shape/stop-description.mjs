// src/shared/shape/stop-description.mjs — the one shared description of a run stop: its title ("Your turn: …"), its
// main button (named by its result), its "Then: …" line, at most one other button and, when the main button is off,
// the reason. Every surface that draws a stop (the chat card, the feature page, the run page and its side panel) reads
// these words here. A button names an option of the stop by `value`; the answer posted is always that option's own
// payload (run-stops.mjs), so this module never builds one. Pure and browser-safe.
//
// STOP_DESCRIBERS is the registry, key → { match(stop), describe(stop, ctx) }. It is also the test seam: a test may
// swap an entry and restore it in `finally`; production code never writes to it. A stop no describer matches gives
// null, and its card draws today's question.

const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const hasOption = (stop, value) => Array.isArray(stop.options) && stop.options.some((o) => o && o.value === value);

const RUN_PREFIX = /^\s*Run \d+\s*[·:]\s*/;
const ID = String.raw`\bR-[a-z]+-\d+\b`;
const ID_THEN_SEP = new RegExp(`${ID}\\s*[,·:]\\s*`, 'g');
const SEP_THEN_ID = new RegExp(`\\s*[,·:]\\s*${ID}`, 'g');
const BARE_ID = new RegExp(ID, 'g');

/** A run title in the plain register: no `Run N ·` prefix and no requirement id; '' when nothing is left. */
function plainRunTitle(title) {
  const t = String(title ?? '').slice(0, 300).trim();
  if (!t || t === '(untitled)') return '';
  return t.replace(RUN_PREFIX, '').replace(ID_THEN_SEP, '').replace(SEP_THEN_ID, '').replace(BARE_ID, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s,·:]+|[\s,·:]+$/g, '');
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
    key: 'plan-check', title, main: { label: main, value: 'revise' }, then: THEN_REPLAN,
    other: { label: other, value: 'approve' }, offReason: null,
  };
}

export const STOP_DESCRIBERS = new Map([
  ['plan-check', {
    match: (stop) => stop.reason === 'check' && !stop.form && stop.node !== 'n_verify'
      && hasOption(stop, 'revise') && hasOption(stop, 'approve'),
    describe: describePlanCheck,
  }],
]);

/**
 * The stop's description for a reader: `plain` for a plain-register lead, `runTitle` the run's own title, `check` the
 * plan check the stop was made from (null: it could not run). Null for a non-object stop or one no describer matches.
 * @returns {{key:string, title:string, main:{label:string,value:string}|null, then:string,
 *   other:{label:string,value:string}|null, offReason:string|null}|null}
 */
export function describeStop(stop, { plain = false, runTitle = '', check = null } = {}) {
  if (!stop || typeof stop !== 'object') return null;
  for (const [, d] of STOP_DESCRIBERS) {
    if (d.match(stop)) return d.describe(stop, { plain: plain === true, runTitle, check });
  }
  return null;
}
