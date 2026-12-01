// src/shared/shape/decision-rows.mjs — Shaper slice 4 (D1-D6, D8): the model of a flag-started feature's Decisions tab.
// It turns featureView's `history` (the D7 record, src/shared/shape/feature-log.mjs buildFeatureHistory) plus the Start
// and Story facts of the small-runs ledger into the tab: a top sentence, the waiting sentence, two groups ("Decided for
// you by Worca", then "Decided by you") of one plain sentence per decision, and the fold of plans approved without
// changes. Events never draw a row. Pure and browser-safe: no DOM, no clock, no fetch; the page passes the run titles,
// the run pages, the HH:MM of a stored time and what waits.
import { parseDecisionLine, parsePrototypeLine, parseBaseLine, notNowText, parseVerifierAnswerLine, parseClarifyEntryText } from './feature-log.mjs';
import { stopAnswerSentence, stripRequirementIds, plainRunTitle, GENERIC_STOP_WORDS } from './stop-description.mjs';
import { STOP_DONE_RE } from './run-stops.mjs';
import { CARE_LABELS } from './feature-record.mjs';
import { noteDecisionSentence } from './note-answers.mjs';
import { rewordStored, rewordGoal } from './stored-words.mjs';

export const WAITING_LEAD = 'Every choice made while this feature was built. Nothing here needs you.';
export const GROUP_HEADS = Object.freeze({ worca: 'Decided for you by Worca', you: 'Decided by you' });
export const AWAY_HEAD_TIP = 'Includes the answers Away mode gave';
/** The record sources whose `kind: 'decision'` entries are rows. Every other source draws nothing. */
export const DECISION_SOURCES = Object.freeze(['clarify', 'care', 'requirements', 'attached', 'requirement-picks', 'outline',
  'plan', 'gate', 'concern', 'stop', 'settled', 'verifier', 'note', 'change', 'prototype', 'not-now', 'workflow', 'recovery']);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const isText = (s) => typeof s === 'string' && s.trim() !== '';
/** A criteria pick that can draw a row: it stores the question and the chosen answer (slice 13; older picks do not). */
const pickRows = (facts) => (Array.isArray(facts?.picks) ? facts.picks : [])
  .filter((p) => p && typeof p === 'object' && isText(p.question) && isText(p.label));

/** "1 decision is waiting for you" or "{n} decisions are waiting for you"; '' for none. Slice 5's Log tab reuses it. */
export const waitingText = (n) => (!(n > 0) ? '' : n === 1 ? '1 decision is waiting for you' : `${n} decisions are waiting for you`);

/** The Start row's sentence: "Effort is Balanced, as Worca suggested" or "Effort is Thorough; Worca suggested Balanced". */
export function careSentence(care, label = 'Effort') {
  const c = care && typeof care === 'object' ? care : {};
  const pos = CARE_LABELS[c.position] || CARE_LABELS.balanced;
  const pick = CARE_LABELS[c.worcaPick] || null;
  if (c.chosenBy === 'person' && pick && c.position !== c.worcaPick) return `${label} is ${pos}; Worca suggested ${pick}`;
  return `${label} is ${pos}, as Worca suggested`;
}

const NOT_NOW_RE = /^Chat: (.+) · not now$/;
// Slice 15: under the criteria gate the req-change card is named for what it acts on; the saved audit line is unchanged.
const NOT_NOW_CRITERIA = Object.freeze({ 'req-change': 'Criterion change card' });
const notNowCard = (card, criteria) => {
  if (criteria && Object.hasOwn(NOT_NOW_CRITERIA, card)) return `the ${NOT_NOW_CRITERIA[card]}`;
  const m = NOT_NOW_RE.exec(notNowText(card)); return m ? `the ${m[1]}` : 'a card';
};
/** The stored text minus a trailing " · decided by …" / " · settled by …" and its full stop. */
const withoutWho = (text) => String(text || '').replace(/ · (?:decided|settled) by [^·]*$/, '').replace(/\.$/, '');
/** The Verifier person's answer: the words between "Verifier: " and " · decided by", " · " read as ", ". Slice 11 (H7): a
 *  segment the app saved in the old words ("1 changed requirement") reads in the new words; the saved line is unchanged. */
const gapSummary = (text) => withoutWho(String(text || '').replace(/^Verifier: /, '')).split(' · ').map(rewordStored).join(', ');

/** The closed sentence table, by source. `e` is the entry with its parsed `decision`, `kept` and `rounds`. */
export const DECISION_WORDS = Object.freeze({
  clarify: (e) => { const k = Number(e.facts?.answers) || 0; return !k ? 'No question was answered' : k === 1 ? '1 question was answered' : `${k} questions were answered`; },
  outline: (e, c) => (e.decision === 'flat' ? 'The work is planned as one run'
    : `The work is split into ${plural(c.runs, 'run')}${e.kept > 0 ? `; ${plural(e.kept, 'objection')} kept` : ''}`),
  requirements: (e, c) => (c.criteria ? 'The criteria were agreed' : 'The requirements were agreed'),
  attached: () => 'The attached requirements were agreed',
  plan: (e) => (e.rounds > 0 ? `The plan was approved after ${plural(e.rounds, 'round')} of changes` : 'The plan was approved without changes'),
  concern: (e) => (e.decision === 'revise' || e.decision === 'accepted' ? "The Implementer's concern was accepted; the plan goes back to the Planner"
    : e.decision !== 'approve' && e.decision !== 'overridden' ? "The Implementer's concern was answered"
      : e.away ? 'The plan was kept as written; please check it' : 'The plan was kept as written'),
  gate: (e) => (e.decision === 'another' ? 'Another review cycle was started' : 'The review was accepted as it is'),
  settled: (e) => ({ gate: "The review's last minor issues were accepted", notes: 'Your chat notes went to the Planner with the plan',
    concern: "The Implementer's concern went back to the Planner" })[e.facts?.settled] || "The review's last minor issues were accepted",
  stop: (e, c) => (e.old ? (c.criteria && (e.short === 'keep' || e.short === 'change') ? stopAnswerSentence({ short: e.short }, { criteria: true })
    : Object.hasOwn(GENERIC_STOP_WORDS, e.short) ? GENERIC_STOP_WORDS[e.short] : GENERIC_STOP_WORDS.answered)
    : stopAnswerSentence(e.facts, { plain: c.plain, criteria: c.criteria })),
  verifier: (e, c) => {
    const round = Number.isInteger(e.facts?.round) ? e.facts.round : null;
    if (typeof e.facts?.gap === 'string') {
      return `A gap the Verifier found${round ? ` in round ${round}` : ''} gets a fix run${c.plain ? '' : ` · ${e.facts.gap}`}`;
    }
    return `The Verifier's gaps were answered${round ? ` in round ${round}` : ''}: ${gapSummary(e.text)}`;
  },
  note: (e) => noteDecisionSentence(e.text) ?? withoutWho(e.text),
  change: (e) => withoutWho(e.text),
  // Slice 13 (R-po-3): one criteria pick (`e.pick`, from the record's facts), never the saved audit line.
  'requirement-picks': (e, c) => {
    const q = (c.plain && isText(e.pick?.plainQuestion) ? e.pick.plainQuestion : e.pick.question).trim();
    const label = c.plain && isText(e.pick?.plainLabel) ? e.pick.plainLabel : e.pick.label;
    return /\?$/.test(q) ? `${q} ${label}` : `${q.replace(/[.:]+$/, '')}: ${label}`;
  },
  prototype: (e) => (e.decision === 'confirm' ? 'The prototype was confirmed' : e.decision === 'skip' ? 'The prototype was skipped'
    : 'The prototype question was answered'),
  'not-now': (e, c) => `Not now was chosen on ${notNowCard(e.facts?.card, c.criteria)}`,
  workflow: (e) => (e.decision === 'accept' ? 'The proposed workflow was accepted' : e.decision === 'decline' ? 'The proposed workflow was declined'
    : 'The workflow proposal was answered'),
  recovery: (e) => (e.decision === 'retry' ? 'The failed step was tried again' : e.decision === 'giveup' || e.decision === 'abort'
    ? 'The run was given up after a failed step' : e.decision === 'pause' ? 'The run was paused after a failed step'
      : "The run's recovery question was answered"),
});

/** Decisions that belong to the whole feature, whatever run wrote them. */
const FEATURE_SOURCES = new Set(['clarify', 'requirements', 'attached', 'requirement-picks', 'outline', 'prototype', 'not-now']);
const OLD_STOP_RE = /^Run \d+: (.+) · decided by you$/;
const WHO = Object.freeze({ you: 'you', worca: 'Worca', away: 'Away mode' });
const AWAY_SR = ' · by Away mode';

/** One history entry read as a decision: { source, by (null for an older entry), at, decision, … }, or null when it
 *  draws nothing (an event, an unknown source, a plan re-plan, a line no decision parser reads). */
function readEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const text = String(e.text ?? '');
  const p = parseDecisionLine(text);
  if (e.kind) {
    if (e.kind !== 'decision' || !DECISION_SOURCES.includes(e.source)) return null;
    const facts = e.facts && typeof e.facts === 'object' ? e.facts : {};
    const decision = typeof facts.decision === 'string' ? facts.decision : p?.decision ?? null;
    if ((e.source === 'plan' || e.source === 'requirements' || e.source === 'outline') && decision === 'revise') return null;
    if (e.source === 'stop' && facts.plan === 'revise') return null;
    // A stop record written before it kept its ids reads like an older line: no who and no time.
    if (e.source === 'stop' && !Array.isArray(facts.ids)) return { ...e, facts, old: true, short: facts.short, by: null, at: null };
    const at = typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? e.at : null;
    return { ...e, facts, by: e.by, at, decision, kept: p?.kept || 0, away: e.by === 'away' };
  }
  // An older entry: only a line a decision parser reads, never a Prototype or base line.
  if (parseBaseLine(text) || parsePrototypeLine(text)) return null;
  const s = OLD_STOP_RE.exec(text);
  if (s && STOP_DONE_RE.test(text)) {
    if (s[1] === 're-plan') return null;
    return { ...e, source: 'stop', old: true, short: s[1], facts: {}, by: null, at: null };
  }
  // Slice 18 (D6): an older Verifier answer, and the origin's Clarify answers.
  const v = parseVerifierAnswerLine(text);
  if (v) return { ...e, source: 'verifier', facts: v.gap ? { gap: v.gap } : {}, by: v.away ? 'away' : null, at: null, old: true, away: v.away };
  const c = parseClarifyEntryText(text);
  if (c) return { ...e, source: 'clarify', facts: { answers: c.answers }, by: c.away ? 'away' : null, at: null, old: true, away: c.away };
  if (!p || p.decision === 'revise') return null;
  const by = p.away ? 'away' : null;
  return { ...e, source: p.kind, facts: {}, by, at: null, decision: p.decision, kept: p.kept || 0, away: !!p.away, old: true };
}

/** What waits, as both tabs say it: { n, text, target } or null. Failed stops do not count; a Verifier or re-plan
 *  question counts 1, an open Ship mark 1. The target is the first stop, else the question, else Ship. */
export function waitingOf(waiting) {
  const w = waiting && typeof waiting === 'object' ? waiting : {};
  const stops = (Array.isArray(w.stops) ? w.stops : []).filter((s) => s && !s.failed && s.key);
  const question = w.question === 'verifier' || w.question === 'replan' ? w.question : null;
  const n = stops.length + (question ? 1 : 0) + (w.ship ? 1 : 0);
  const target = stops.length ? { kind: 'stop', key: stops[0].key } : question ? { kind: 'stop', key: question } : { kind: 'ship' };
  return n > 0 ? { n, text: waitingText(n), target } : null;
}

const stableByTime = (lines) => {
  const untimed = lines.filter((l) => !l.at);
  const timed = lines.filter((l) => l.at).map((l, i) => [Date.parse(l.at), i, l]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  return [...untimed, ...timed];
};

/**
 * The tab's model; null without the small-runs ledger (`f.ship.smallRuns`).
 * @param {object} f the featureView
 * @param {{plain?: boolean, runTitleOf?: (n:number)=>string, runHref?: (n:number)=>string|null, timeOf?: (at:string)=>string,
 *   waiting?: {stops?: Array<{key:string, failed?:boolean}>, question?: 'verifier'|'replan'|null, ship?: boolean}}} ctx
 */
export function decisionTabModel(f, { plain = false, criteria = false, runTitleOf = () => '', runHref = () => null, timeOf = () => '', waiting = {} } = {}) {
  const sr = f?.ship?.smallRuns;
  if (!sr || typeof sr !== 'object') return null;
  const c = { plain: plain === true, criteria: criteria === true, runs: Array.isArray(f.slices) ? f.slices.length : 0 };
  const words = (s) => {
    if (!c.plain) return s;
    const t = stripRequirementIds(s);
    return t !== s ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  };
  const runLabelOf = (n) => {
    const raw = String(runTitleOf(n) ?? '');
    const title = c.plain ? plainRunTitle(raw) : raw.trim();
    return title ? `Run ${n} · ${title}` : `Run ${n}`;
  };
  const sliceOf = (n) => (Array.isArray(f.slices) ? f.slices.find((s) => s.index === n) : null) || null;
  const line = (r, { key, text, run = null, detail = [], fact = null }) => {
    const who = r?.by && WHO[r.by] && !(r.old && r.by !== 'away') ? WHO[r.by] : null;
    const time = who && r.at ? timeOf(r.at) : '';
    return { key, run, runLabel: run ? runLabelOf(run) : 'the whole feature', href: run ? (runHref(run) || null) : null,
      text, tip: who ? `${text} · by ${who}${time ? ` · ${time}` : ''}` : text, srText: r?.by === 'away' ? AWAY_SR : null,
      detail, ...(fact ? { fact } : {}), at: who ? r.at : null, group: r?.by === 'worca' || r?.by === 'away' ? 'worca' : 'you' };
  };

  const history = Array.isArray(f.history) ? f.history : [];
  const read = history.map(readEntry).filter(Boolean);
  const careEntry = read.find((r) => r.source === 'care') || null;
  const label = /^Effort/.test(String(sr.care?.line || '')) ? 'Effort' : 'Care';
  const front = [line(careEntry, { key: 'care', text: words(careSentence(f.care, label)), fact: 'care' })];
  if (sr.story && typeof sr.story === 'object' && sr.story.line) {
    front.push({ ...line(careEntry, { key: 'story', text: words(String(sr.story.line)),
      detail: Array.isArray(sr.story.detail) ? sr.story.detail.map((x) => words(String(x))) : [], fact: 'story' }), tip: words(String(sr.story.line)) });
  }

  const rows = [];
  const fold = [];
  const clarifyDetail = (Array.isArray(f.log) ? f.log : []).find((l) => l && l.key === 'clarify')?.detail;
  for (const r of read) {
    if (r.source === 'care') continue;
    // Slice 20 (D4): an agent's answered question belongs to its run.
    const run = (FEATURE_SOURCES.has(r.source) && !r.ask) || !Number.isInteger(r.run) ? null : r.run;
    if (r.source === 'requirement-picks') {
      for (const p of pickRows(r.facts)) {
        const others = c.plain && Array.isArray(p.plainOthers) ? p.plainOthers : Array.isArray(p.others) ? p.others : [];
        rows.push(line({ ...r }, { key: `${r.key}:${p.id}`, text: words(DECISION_WORDS[r.source]({ ...r, pick: p }, c)), run: null,
          detail: others.filter(isText).map((x) => words(x)) }));
      }
      continue;
    }
    const text = words(DECISION_WORDS[r.source](r, c));
    let detail = [];
    if (r.source === 'clarify' && r.ask) detail = (Array.isArray(r.asked) ? r.asked : []).map((x) => words(String(x)));
    else if (r.source === 'clarify' && Array.isArray(clarifyDetail)) detail = clarifyDetail.map((x) => words(String(x)));
    else if (r.source === 'outline' && r.decision !== 'flat') {
      detail = (Array.isArray(f.slices) ? f.slices : []).map((s) => runLabelOf(s.index));
    } else if (r.source === 'plan' && run && sliceOf(run)?.goal) detail = [words(`Goal: ${c.criteria ? rewordGoal(sliceOf(run).goal) : sliceOf(run).goal}`)];
    const l = line(r, { key: r.key, text, run, detail });
    if (r.source === 'plan' && !(r.rounds > 0)) fold.push(l);
    else rows.push(l);
  }

  const strip = ({ at, group, ...l }) => l;
  const groups = ['worca', 'you'].map((by) => {
    const lines = [...front.filter((l) => l.group === by), ...stableByTime(rows.filter((l) => l.group === by))].map(strip);
    return { by, head: GROUP_HEADS[by], count: lines.length, tip: by === 'worca' ? AWAY_HEAD_TIP : null, lines };
  }).filter((g) => g.lines.length);
  const foldLines = stableByTime(fold).map(strip);

  return {
    lead: WAITING_LEAD,
    waiting: waitingOf(waiting),
    groups,
    fold: foldLines.length ? { count: foldLines.length,
      text: `${plural(foldLines.length, 'plan')} approved without changes`, lines: foldLines } : null,
  };
}
