// src/shared/shape/log-rows.mjs — Shaper slice 5 (E1-E5): the model of a flag-started feature's Log tab. It turns
// featureView's `history` (its events only, never a decision: those are the Decisions tab's, decision-rows.mjs), its
// `logFacts` (the runs' stored start and finish times, the later rounds, the Verifier checks) and the re-plan state into
// one newest-first list of a stored time plus a plain sentence, under a top sentence and the shared waiting sentence.
// Pure and browser-safe: no DOM, no clock, no fetch; the page passes the run titles and the label of a stored time.
import { parseBaseLine, parsePrototypeLine } from './feature-log.mjs';
import { SKIP_ACCEPTED, SKIP_LINES } from './prototype.mjs';
import { stripRequirementIds, plainRunTitle } from './stop-description.mjs';
import { waitingOf } from './decision-rows.mjs';
import { criteriaWords, rewordStored } from './stored-words.mjs';

export const LOG_LEAD = 'What happened while this feature was built, the newest first. Nothing here needs you.';
/** The rows shown before "Show all {n}". */
export const LOG_CAP = 20;
/** The record sources whose `kind: 'event'` entries are rows. Every other source, and every decision, draws nothing. */
export const LOG_EVENT_SOURCES = Object.freeze(['base', 'asked', 'prototype']);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const joinRuns = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const BUILT_RE = /^Prototype (built by Design's agents|rebuilt with your remark) · (\d+) screens? · \$(\d+\.\d{2})$/;
const WORCA_SKIPS = SKIP_ACCEPTED.filter((v) => v !== SKIP_LINES.person);

/** The closed sentence table. `r` is the run's name ("run 3" or a plain title), `R` the same at a sentence start. */
export const LOG_WORDS = Object.freeze({
  base: ({ r, files }) => (!r ? 'The project changed meanwhile'
    : files > 0 ? `The project changed meanwhile; ${r} has conflicts with it in ${plural(files, 'file')}`
      : `The project changed meanwhile; ${r} starts from the newest version`),
  asked: ({ R }) => (R ? `${R} stopped to ask you` : 'The Verifier stopped to ask you'),
  built: ({ rebuilt, screens, cost }) => `Design ${rebuilt ? 'rebuilt the prototype with your remark' : 'built the prototype'} · ${plural(screens, 'screen')} · $${cost}`,
  replan: ({ runs, plain }) => (plain || !runs.length ? 'The rest is being planned again'
    : `The rest is being planned again (${runs.length === 1 ? `run ${runs[0]}` : `runs ${runs[0]}–${runs[runs.length - 1]}`})`),
  started: ({ R }) => `${R} started`,
  finished: ({ R, built, criteria }) => {
    const w = criteriaWords(criteria);
    return `${R} finished${built > 0 ? ` · ${plural(built, w.one, w.many)} built` : ''}`;
  },
  round: ({ R, round, request }) => `${R}: round ${round} of changes${request ? ` · ${request}` : ''}`,
  // `names`: the added runs' plain titles (plain wording); without it the runs are named by number.
  check: ({ state, held, total, gaps, added, names, criteria }) => (state === 'accepted' ? `The check ended with ${plural(gaps, 'gap')} open`
    : state === 'clean' ? `The Verifier checked the feature: ${total === 1 ? `the 1 ${criteriaWords(criteria).one} holds` : `all ${total} ${criteriaWords(criteria).many} hold`}`
      : `The Verifier checked the feature: ${held} of ${total} ${criteriaWords(criteria).many} hold${!added.length ? ''
        : names ? `; ${joinRuns(names)} ${names.length === 1 ? 'was' : 'were'} added`
          : added.length === 1 ? `; run ${added[0]} was added` : `; runs ${joinRuns(added)} were added`}`),
});

/** A prototype line's sentence, or null when it is a person's (a decision) or not a build or a Worca skip. `event`:
 *  a recorded Worca event, whose other prototype lines keep their stored words. `criteria`: a Worca skip saved in the
 *  old words is drawn in the new ones. */
function prototypeSentence(text, event, criteria) {
  const t = String(text || '').replace(/\.$/, '');
  const b = BUILT_RE.exec(t);
  if (b) return LOG_WORDS.built({ rebuilt: b[1].startsWith('rebuilt'), screens: Number(b[2]), cost: b[3] });
  if (WORCA_SKIPS.includes(t)) return criteria ? rewordStored(t) : t;
  if (event) return t || null;
  return null;
}

const listOf = (x) => (Array.isArray(x) ? x : []);
const timeAt = (at) => (typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : null);

/**
 * The tab's model; null without a feature.
 * @param {object} f the featureView
 * @param {{plain?: boolean, runTitleOf?: (n:number)=>string, timeOf?: (at:string)=>string,
 *   waiting?: {stops?: Array<{key:string, failed?:boolean}>, question?: 'verifier'|'replan'|null, ship?: boolean}}} ctx
 */
export function logTabModel(f, { plain = false, criteria = false, runTitleOf = () => '', timeOf = () => '', waiting = {} } = {}) {
  if (!f || typeof f !== 'object') return null;
  const isPlain = plain === true;
  const nameOf = (n, start) => {
    if (!Number.isInteger(n)) return '';
    const title = isPlain ? plainRunTitle(String(runTitleOf(n) ?? '')) : '';
    return title || `${start ? 'Run' : 'run'} ${n}`;
  };
  const words = (s) => (isPlain ? stripRequirementIds(s) : s);
  const slices = listOf(f.slices);
  const facts = f.logFacts && typeof f.logFacts === 'object' ? f.logFacts : {};

  const found = [];
  const add = (key, run, at, text) => { if (text) found.push({ key, run: Number.isInteger(run) ? run : null, at: timeAt(at), text: words(text) }); };

  for (const e of listOf(f.history)) {
    if (!e || typeof e !== 'object') continue;
    const run = Number.isInteger(e.run) ? e.run : null;
    const text = String(e.text ?? '');
    let source = null;
    if (e.kind) {
      if (e.kind !== 'event' || !LOG_EVENT_SOURCES.includes(e.source)) continue;
      source = e.source;
    } else if (parseBaseLine(text)) source = 'base';
    else if (parsePrototypeLine(text)) source = 'prototype';
    else continue;
    const at = e.kind ? e.at : null;
    if (source === 'base') {
      const b = parseBaseLine(text);
      add(e.key, run, at, LOG_WORDS.base({ r: nameOf(run, false), files: b ? b.files : 0 }));
    } else if (source === 'asked') add(e.key, run, at, LOG_WORDS.asked({ R: nameOf(run, true) }));
    else add(e.key, run, at, prototypeSentence(text, !!e.kind, criteria));
  }

  for (const r of listOf(facts.runs)) {
    if (!r || !Number.isInteger(r.run)) continue;
    const R = nameOf(r.run, true);
    add(`run-${r.run}-started`, r.run, r.startedAt, LOG_WORDS.started({ R }));
    const slice = slices.find((s) => s && s.index === r.run) || null;
    if (r.finishedAt != null || slice?.state === 'done') {
      const check = slice?.requirements?.check;
      const built = check && Number(check.total) > 0 ? Number(check.passed) || 0 : 0;
      add(`run-${r.run}-finished`, r.run, r.finishedAt, LOG_WORDS.finished({ R, built, criteria }));
    }
  }
  for (const r of listOf(facts.rounds)) {
    if (!r || !Number.isInteger(r.run) || !Number.isInteger(r.round)) continue;
    add(`round-${r.run}-${r.round}`, r.run, r.startedAt,
      LOG_WORDS.round({ R: nameOf(r.run, true), round: r.round, request: String(r.request ?? '').trim() }));
  }
  listOf(facts.checks).forEach((c, i) => {
    if (!c || !['clean', 'gaps', 'accepted'].includes(c.state)) return;
    const added = listOf(c.added).filter(Number.isInteger);
    add(`check-${c.round ?? i}`, null, c.at, LOG_WORDS.check({ state: c.state, held: Number(c.held) || 0, total: Number(c.total) || 0,
      gaps: Number(c.gaps) || 0, added, names: isPlain ? added.map((n) => nameOf(n, false)) : null, criteria }));
  });

  // Newest first: timed rows by time, a tie to the later source; then the untimed ones, the later source first.
  const timed = found.map((l, i) => [l, i]).filter(([l]) => l.at)
    .sort((a, b) => Date.parse(b[0].at) - Date.parse(a[0].at) || b[1] - a[1]).map(([l]) => l);
  const untimed = found.filter((l) => !l.at).reverse();
  const ordered = [...timed, ...untimed];

  // L18: while the rest is re-planned, the runs after the last done one (featureLog's rule), first and untimed.
  if (f.status === 'replanning' || f.status === 'replanned') {
    const lastDone = Math.max(0, ...slices.filter((s) => s && s.state === 'done').map((s) => s.index));
    const runs = slices.filter((s) => s && Number.isInteger(s.index) && s.index > lastDone).map((s) => s.index).sort((a, b) => a - b);
    if (runs.length) ordered.unshift({ key: 'replan', run: null, at: null, text: LOG_WORDS.replan({ runs, plain: isPlain }) });
  }

  const rows = ordered.map(({ key, run, at, text }) => ({ key, run, at, time: at ? String(timeOf(at) ?? '') : '', text }));
  return { lead: LOG_LEAD, waiting: waitingOf(waiting), rows, total: rows.length, cap: LOG_CAP };
}
