// src/shared/shape/feature-log.mjs — Shaper s2: the feature card's step log (D7) and the receipt words it shares with
// ui/public/shape/step-receipt.mjs (D8). Pure and browser-safe (B2: the Care words come from feature-record.mjs): the server builds the log from durable rows (the run
// harness's audit lines, the clarify row, the feature row); the browser names a receipt with the same words.
import { verifyLogEntries, ANSWERED_BY_WORDS } from './verifier.mjs';
import { careRecordLine, careLabel } from './feature-record.mjs';
import { SKIP_ACCEPTED } from './prototype.mjs';
import { STOP_DONE_RE, settledLine } from './run-stops.mjs';
import { reqChangeLogText } from './req-change.mjs';
import { storyReceiptLine } from './story.mjs';
import { NEW_WORDS, rewordStored, rewordGoal } from './stored-words.mjs';

const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;

export const clarifyText = (k) => (k ? `Clarify · ${plural(k, 'answer')}` : 'Clarify · no answers');
export const planApprovedText = (rounds) => (rounds > 0 ? `Plan approved · after ${plural(rounds, 'round')} of changes` : 'Plan approved');
export const splitText = (n) => (n < 2 ? 'Planned as one run' : `Split into ${n} runs`);
export const gateText = (d) => (d === 'another' ? 'Another cycle started' : 'Accepted as is');
export const NOT_SPLIT_TEXT = 'Not split · planned as one run';
/** The receipt of an agreed Requirements step (the step card's and, B1, the one card's log row). */
export const REQUIREMENTS_AGREED = 'Requirements agreed';
/** Shaper small runs B1 (D7): the one card's split receipt; the count lives in its state line. */
export const RUNS_APPROVED = 'Runs approved';
const KEPT_RE = / · (\d+) objections? kept\)/;
/** Small runs B4 (D20): the approved Split's words, with the open objections a person kept. */
export const runsApprovedText = (kept = 0) => (kept > 0 ? `${RUNS_APPROVED} · ${kept} objection${kept === 1 ? '' : 's'} kept` : RUNS_APPROVED);
/** Small runs B4 (D20): what an outline ask's audit line adds after its round (" · 2 objections kept", parsed back by
 *  KEPT_RE), and the count the pending-question stub keeps for it. '' and {} for every other ask. */
export const outlineKeptNote = (stub, decision, value) => (decision === 'approve' && value?.openObjections === 'kept' && stub?.open > 0
  ? ` · ${stub.open} objection${stub.open === 1 ? '' : 's'} kept` : '');
export const outlineKeptStub = (plan) => (plan?.challenge?.open > 0 ? { open: plan.challenge.open } : {});
/** Shaper small runs C1: the Prototype step's log lines (the audit line is the same words plus a full stop). */
export const PROTOTYPE_CONFIRMED = 'Prototype confirmed by you';
/** `rebuilt`: the build that follows a remark (same count and cost, its own words). */
export const prototypeBuiltText = (n, costUsd = 0, rebuilt = false) =>
  `Prototype ${rebuilt ? 'rebuilt with your remark' : "built by Design's agents"} · ${plural(n, 'screen')} · $${(Number(costUsd) || 0).toFixed(2)}`;
export const remarkUpdatedText = (remark, id) => `Your remark: “${remark}” → ${id} updated`;
const PROTO_RES = [/^Prototype (?:built by Design's agents|rebuilt with your remark) · \d+ screens? · \$\d+\.\d{2}$/, /^Your remark: “.*” → R-[a-z]{1,8}-\d+ updated$/s];
/** A Prototype log line (C1), or null. */
export function parsePrototypeLine(text) {
  const t = String(text || '').replace(/\.$/, '');
  if (t === PROTOTYPE_CONFIRMED || SKIP_ACCEPTED.includes(t) || PROTO_RES.some((re) => re.test(t))) return { kind: 'prototype', text: t };
  return null;
}
const AWAY_KEPT_TEXT = 'Plan kept as written · by Away mode · please check';
export function replanText(indexes) {
  const xs = [...indexes].sort((a, b) => a - b);
  if (!xs.length) return 'Re-planning';
  return xs.length === 1 ? `Re-planning run ${xs[0]}` : `Re-planning runs ${xs[0]}–${xs[xs.length - 1]}`;
}

/** Shaper s5 (D15): the base-merge line, named once (no run tag). */
export const baseMovedText = (base, run, files = 0) => (files > 0
  ? `${base} moved · run ${run} has conflicts with it in ${plural(files, 'file')}`
  : `${base} moved · run ${run} starts from it`);

/** Shaper s5 (D21): a fix round's outcome (src/core/pr-watch.mjs fixOutcome) as log words. */
const OUTCOME_REASON = Object.freeze({ 'conflict-markers': 'conflict markers left', 'no-change': 'nothing changed',
  'fix-failed': 'the fix run failed', 'push-refused': 'the push was refused' });
export function roundOutcomeText(o) {
  if (!o || typeof o !== 'object') return '';
  if (o.kind === 'pushed') return o.sha ? `pushed ${o.sha}` : 'pushed';
  if (o.kind === 'ended') return `nothing pushed: the PR was ${o.reason || 'closed'}`;
  return `nothing pushed: ${OUTCOME_REASON[o.reason] || String(o.reason || 'fix-failed').replace(/-/g, ' ')}`;
}
/** Shaper s5 (D16): a round's log line; an outcome, when there is one, takes the place of "stopped". */
export const roundText = (n, words, status = '', outcome = null) =>
  [`Round ${n}`, words, outcome ? roundOutcomeText(outcome)
    : status === 'stopped' || status === 'error' ? 'stopped' : ''].filter(Boolean).join(' · ');

/** git-sync.mjs baseMovedAudit's line: "Base `dev` moved: merged into `b` (3 commits)." or "...: conflicts in 2 files." */
const BASE_RE = /^Base `([^`]+)` moved: (?:merged into|conflicts in (\d+) files?)/;
export function parseBaseLine(text) {
  const m = BASE_RE.exec(String(text || ''));
  return m ? { base: m[1], files: m[2] ? Number(m[2]) : 0 } : null;
}

/** run-harness.mjs _auditDecision's lines: "Plan approval **approve** by ann." (the actor part is optional). Slice 11 (H7):
 *  the requirements line reads in the old or the new words ("Requirements approval" or "Story criteria approval"). */
const LINES = [['plan', /^Plan approval \*\*(\w+)\*\*/], ['requirements', new RegExp(`^(?:Requirements approval|${NEW_WORDS.approval}) \\*\\*(\\w+)\\*\\*`)], ['outline', /^Slice outline \*\*(\w+)\*\*/], ['gate', /^Gate \*\*(\w+)\*\*/],
  ['concern', /^Plan concern \*\*(\w+)\*\*/]];
const CARE_RE = /^(?:Care|Effort) \*\*(\w+)\*\* · Worca's pick \*\*(\w+)\*\*/;

/** Shaper small runs B2 (D18): the audit line of a Care answer (the stored record); null for anything else. The word is
 *  "Effort" when the writer passes `{ effort: true }`; CARE_RE reads either. */
export function careAuditLine(care, { effort = false } = {}) {
  if (!care || typeof care !== 'object' || typeof care.position !== 'string') return null;
  return `${careLabel(effort)} **${care.position}** · Worca's pick **${care.worcaPick || 'none'}**`;
}
export function parseDecisionLine(text) {
  const t = String(text || '');
  const c = CARE_RE.exec(t);
  // Shaper small runs B2 (D18): the Start step's Care line; `decision` is the position, `pick` Worca's.
  if (c) return { kind: 'care', decision: c[1], pick: c[2], ...(t.endsWith(' by night-mode.') ? { away: true } : {}) };
  for (const [kind, re] of LINES) {
    const m = re.exec(t);
    // Small runs B4 (D20): an approved Split names the objections it kept ("(round 1 · 2 objections kept)").
    const kept = kind === 'outline' ? KEPT_RE.exec(t) : null;
    if (m) return { kind, decision: m[1], ...(kept ? { kept: Number(kept[1]) } : {}), ...(t.endsWith(' by night-mode.') ? { away: true } : {}) };
  }
  return null;
}
const byAway = (text, d) => (d.away ? `${text} · by Away mode` : text);
const choiceOf = (a) => (a && typeof a.choice === 'string' ? a.choice.trim() : '');

/** Slice 18 (D5): the number of chosen Clarify answers (the log's "Clarify · N answers"); null without a question or an
 *  answer. The one count buildDecisionLog and buildFeatureHistory use. */
export function clarifyAnswerCount(clarify) {
  const qs = clarify && Array.isArray(clarify.questions) ? clarify.questions : [];
  const as = clarify && Array.isArray(clarify.answers) ? clarify.answers : [];
  return qs.length && as.length ? as.filter((a) => choiceOf(a)).length : null;
}
/** Slice 18 (D4): an older clarify entry's text (clarifyText, optionally " · by Away mode") read back; null otherwise. */
const CLARIFY_ENTRY_RE = /^Clarify · (?:no answers|(\d+) answers?)( · by Away mode)?$/;
export function parseClarifyEntryText(text) {
  const m = typeof text === 'string' ? CLARIFY_ENTRY_RE.exec(text) : null;
  return m ? { answers: m[1] ? Number(m[1]) : 0, away: !!m[2] } : null;
}
/** Slice 18 (D1): a saved Verifier answer line ("Verifier: Gap R-po-1 → fix · decided by Away mode", "Verifier: 1 fix
 *  run · 1 changed requirement · decided by you") → { gap, away }; null for anything else (the stop, the receipts). */
const VERIFIER_ENDINGS = [[` · ${ANSWERED_BY_WORDS.you}`, false], [` · ${ANSWERED_BY_WORDS.away}`, true]];
const VERIFIER_GAP_RE = /^Gap (\S+) → fix$/;
export function parseVerifierAnswerLine(text) {
  if (typeof text !== 'string' || !text.startsWith('Verifier: ')) return null;
  for (const [end, away] of VERIFIER_ENDINGS) {
    if (!text.endsWith(end)) continue;
    const middle = text.slice('Verifier: '.length, -end.length);
    if (!middle.trim()) return null;
    const g = VERIFIER_GAP_RE.exec(middle);
    return { gap: g ? g[1] : null, away };
  }
  return null;
}

/**
 * The answered steps, oldest first: { key, run: number|null, text, detail: string[] }.
 * @param {{clarify?: {questions: object[], answers: object[]}|null, origin?: string[], sliced?: boolean,
 *   runs?: Array<{index: number, events: string[]}>, slices?: Array<{index: number, title: string, goal: string, acceptance: string[]}>,
 *   replan?: number[]|null, rounds?: Array<{run: number, round: number, request: string, status: string, outcome?: object}>}} input
 *   `origin` = the planning run's audit texts (it is run 1 once sliced); `runs` = runs 2..N; `rounds` = the runs' rounds (s5).
 *   `oneCard` (Shaper small runs B1, D7): the one card's words, "Requirements agreed" and "Runs approved"; without it a
 *   requirements line reads as the plan approval it was before B1, and the split keeps splitText.
 */
export function buildDecisionLog({ clarify = null, origin = [], sliced = false, runs = [], slices = [], replan = null, rounds = [], oneCard = false, changes = [], verify = null, effort = false, noteAnswers = false, story = null, criteria = oneCard && effort } = {}) {
  const out = [];
  const front = [];
  const k = clarifyAnswerCount(clarify);
  if (k !== null) {
    const byId = new Map(clarify.answers.map((a) => [String(a && a.id), a]));
    out.push({ key: 'clarify', run: null, text: clarifyText(k),
      detail: clarify.questions.map((q) => `${(q && q.question) || ''} → ${choiceOf(byId.get(String(q && q.id))) || '—'}`) });
  }
  const sliceOf = (i) => slices.find((s) => s.index === i) || null;
  const goalOf = (i) => { const s = sliceOf(i); return s ? [s.goal ? `Goal: ${criteria ? rewordGoal(s.goal) : s.goal}` : '', ...(s.acceptance || []).map((a) => `✓ ${a}`)].filter(Boolean) : []; };
  const walk = (events, run) => {
    let revises = 0;
    events.forEach((text, n) => {
      const b = run ? parseBaseLine(text) : null;
      if (b) { out.push({ key: `${run}-${n}`, run: null, text: baseMovedText(b.base, run, b.files), detail: [] }); return; }
      const proto = oneCard ? parsePrototypeLine(text) : null;
      if (proto) { out.push({ key: `${run || 'p'}-${n}`, run, text: criteria ? rewordStored(proto.text) : proto.text, detail: [] }); return; }
      // Small runs C3 (D14): a stop a person answered (run-stops.mjs stopDoneText), its own decision row.
      // The run shows once, in the row's span; the text drops its own "Run N: " (fit-2-1).
      if (STOP_DONE_RE.test(String(text || ''))) { out.push({ key: `${run || 'p'}-${n}`, run, text: String(text).replace(/^Run \d+: /, ''), detail: [] }); return; }
      const p = parseDecisionLine(text);
      if (!p) return;
      const d = p.kind === 'requirements' && !oneCard ? { ...p, kind: 'plan' } : p;
      const key = `${run || 'p'}-${n}`;
      if (d.kind === 'care') {
        // The Care is the feature's first fact (d-2: fixed after Start), so it leads the log.
        const care = { position: d.decision, worcaPick: d.pick === 'none' ? null : d.pick, chosenBy: d.decision === d.pick ? 'default' : 'person' };
        // Slice 13 (R-po-6): with the Effort words, the handed-over story's counts follow (stepReceipt's words).
        const line = effort ? storyReceiptLine(story) : '';
        const text = careRecordLine(care, { effort });
        front.push({ key: 'care', run: null, text: byAway(line ? `${text} · ${line}` : text, d), detail: [] });
      } else if (d.kind === 'outline') {
        if (d.decision === 'approve' && sliced) out.push({ key, run: null, text: byAway(oneCard ? runsApprovedText(d.kept) : splitText(slices.length), d), detail: slices.map((s) => `${s.index} · ${s.title}`) });
        else if (d.decision === 'flat') out.push({ key, run: null, text: NOT_SPLIT_TEXT, detail: [] });
      } else if (d.kind === 'plan') {
        if (d.decision === 'revise') revises += 1;
        else if (d.decision === 'approve') { out.push({ key, run, text: byAway(planApprovedText(revises), d), detail: run ? goalOf(run) : [] }); revises = 0; }
      } else if (d.kind === 'requirements') {
        if (d.decision === 'approve') { out.push({ key, run, text: byAway(criteria ? NEW_WORDS.agreed : REQUIREMENTS_AGREED, d), detail: [] }); revises = 0; }
      } else if (d.kind === 'concern') {
        // A person's concern line stays silent. Away's approve is the plan's approval here, and it is one to check.
        if (d.decision === 'overridden' && d.away) { out.push({ key, run, text: AWAY_KEPT_TEXT, detail: [] }); revises = 0; }
      } else out.push({ key, run, text: gateText(d.decision), detail: [] });
    });
  };
  walk(origin, sliced ? 1 : null);
  for (const r of runs) walk(r.events || [], r.index);
  const byRun = new Map();
  for (const r of rounds) { const l = byRun.get(r.run) || []; l.push(r); byRun.set(r.run, l); }
  for (const [run, list] of [...byRun].sort((a, b) => a[0] - b[0])) {
    const s = sliceOf(run);
    out.push({ key: `round-${run}-1`, run, text: roundText(1, s ? s.title : ''), detail: [] });
    for (const r of list) out.push({ key: `round-${run}-${r.round}`, run, text: roundText(r.round, r.request, r.status, r.outcome), detail: [] });
  }
  // Small runs C4 (D17): a requirement change not on the feature card's notice (landed, superseded or `none`), oldest first.
  (Array.isArray(changes) ? changes : []).forEach((e) => { out.push({ key: `change-${e.at}-${e.id}`, run: null, text: reqChangeLogText(e), detail: [] }); });
  // Small runs C5 (D13): one receipt per Verifier check with a result (`verify` = the feature's outline.verify). `kind`
  // draws it as a .srows row, in the gap list's mark and text columns (owner direction d86d13181).
  // Slice 10 (D8): a check with `answeredBy` adds one line per answered gap after its receipt.
  for (const { key, text } of verifyLogEntries(verify, { noteAnswers, criteria })) out.push({ key, run: null, text, detail: [], kind: 'verify' });
  out.unshift(...front.slice(0, 1));
  if (replan && replan.length) {
    out.push({ key: 'replan', run: null, text: replanText(replan), detail: [...replan].sort((a, b) => a - b).map((i) => { const s = sliceOf(i); return s ? `${i} · ${s.title}` : String(i); }) });
  }
  return out;
}

// ── Shaper D7: the record of who, when and what kind (pipeline_events.meta), and the `history` it assembles ──────────
/** Every writer of a record names one of these. */
export const LOG_SOURCES = Object.freeze(['clarify', 'care', 'care-copy', 'requirements', 'attached', 'requirement-picks', 'outline',
  'plan', 'gate', 'concern', 'workflow', 'recovery', 'stop', 'settled', 'verifier', 'note', 'change', 'prototype', 'base', 'asked',
  'not-now']);
const LOG_KINDS = Object.freeze(['decision', 'event']);
const LOG_BY = Object.freeze(['you', 'worca', 'away']);

/** The record an audit row stores beside its line; null when the kind, who or source is not one of the closed lists.
 *  `at` is not in it: it is the row's own `ts`. */
export function logMeta({ kind, by, source, run = null, qid = null, facts = null } = {}) {
  if (!LOG_KINDS.includes(kind) || !LOG_BY.includes(by) || !LOG_SOURCES.includes(source)) return null;
  return Object.freeze({ v: 1, kind, by, source, run: Number.isInteger(run) ? run : null,
    ...(typeof qid === 'string' && qid ? { qid } : {}), ...(facts && typeof facts === 'object' ? { facts } : {}) });
}

/** A stored record read back: the logMeta object, or null for no record, bad JSON, another version or an unknown value. */
export function parseLogMeta(json) {
  if (typeof json !== 'string' || !json) return null;
  let m;
  try { m = JSON.parse(json); } catch { return null; }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.v !== 1) return null;
  return logMeta(m);
}

/** The run's "stopped to ask" line: written once per question a marked run stops on. A stop without a run number
 *  (the Verifier's gate) names the Verifier. */
export const stoppedToAskText = (stop) => (Number.isInteger(stop?.run) ? `Run ${stop.run}: stopped to ask` : 'Verifier: stopped to ask');
const NOT_NOW_CARDS = Object.freeze({ ship: 'Ship card', changes: 'Changes card', route: 'Route card', 'req-change': 'Requirement change card' });
/** The chat's "Not now" line on a feature's card; '' for a card type that has none. */
export const notNowText = (cardType) => (Object.hasOwn(NOT_NOW_CARDS, cardType) ? `Chat: ${NOT_NOW_CARDS[cardType]} · not now` : '');
/** A row only the record and the run's timeline read: today's feature log drops it, so its entries keep their keys. */
export const logOnlyRow = (meta) => ['asked', 'not-now'].includes(parseLogMeta(meta)?.source);

const OLD_REPLAN_RE = /^Run \d+: re-plan · decided by you$/;
const SETTLED_CONCERN = settledLine('concern');
/** An older row (no record) enters history only when today's log reads its line. */
const readToday = (text) => !!(parseDecisionLine(text) || STOP_DONE_RE.test(String(text || '')) || parsePrototypeLine(text) || parseBaseLine(text)
  || parseVerifierAnswerLine(text));
/** The clarifier's stored Away mark (core NIGHT_ACTOR; this module stays browser-safe). */
const AWAY_ANSWERER = 'night-mode';

// Slice 20 (D1): the two lines the orchestrator writes when an agent's question is answered (a question round, a form).
// The agent part may hold ": "; the tail anchors the match.
const AGENT_ANSWERED_RE = /^(.+): (\d+) answer\(s\) received(?: by .+)? \(round (\d+)\)\.$/s;
const AGENT_FORM_RE = /^(.+): form "(.*)" answered(?: by .+)? \(round (\d+)\)\.$/s;
/** An agent's answered-question audit line → { agent, form, answers, round }; null for any other value (the Clarify
 *  step's line, the ask lines, the malformed-file line). Pure, never throws. */
export function parseAgentAskLine(text) {
  if (typeof text !== 'string') return null;
  let m = AGENT_ANSWERED_RE.exec(text);
  if (m) return { agent: m[1], form: null, answers: Number(m[2]), round: Number(m[3]) };
  m = AGENT_FORM_RE.exec(text);
  if (m) return { agent: m[1], form: m[2], answers: null, round: Number(m[3]) };
  return null;
}
/** Slice 20 (D7): a run's question-kind ask entries and its answered step-question rows pair only when the counts,
 *  the rounds and the answer counts all agree; then each entry gains `asked`, one "{question} → {choice}" per answer. */
function pairAsks(entries, asks) {
  const rows = Array.isArray(asks) ? asks : [];
  if (entries.length !== rows.length) return;
  const answersOf = (a) => (Array.isArray(a?.answers) ? a.answers : []);
  const agree = entries.every(({ entry, parsed }, i) => rows[i]?.round === parsed.round && entry.facts?.answers === answersOf(rows[i]).length);
  if (!agree) return;
  entries.forEach(({ entry }, i) => {
    entry.asked = answersOf(rows[i]).map((a) => `${(a && typeof a.question === 'string' && a.question) || ''} → ${choiceOf(a) || '—'}`);
  });
}

/**
 * The feature's history: one entry per recorded row, change and note answer, in source order (the runs, then the
 * changes, then the notes); readers sort by `at`. Pure.
 *   new entry: { key: 'e-ID', run, at, kind, by, source, text, qid?, facts?, rounds?, ask?, asked? }
 *   older entry (no readable record): { key: 'e-ID', run, text, rounds? }, only for a line today's log reads.
 * `rounds` (on a plan approval only): the rounds of changes since the last plan approval of the same run.
 * `clarify` (slice 18): the origin's clarify row; it leads as the older entry { key: 'clarify', run: null, text }.
 * `ask` (slice 20): a clarify record whose line is an agent's answered question; `asked`: its paired saved answers,
 *   from `runs[i].asks` (the run's answered non-form step-question rows, { round, answers }, in insert order).
 * @param {{runs?: Array<{index: number|null, rows: Array<{id: number, ts: string, text: string, actor: string|null, meta: string|null}>,
 *   asks?: Array<{round: number, answers: object[]}>}>,
 *   changes?: object[], notes?: Array<{key: string, text: string, at: string|null}>,
 *   clarify?: {questions: object[], answers: object[], answeredBy?: string|null, night?: object|null}|null}} input
 */
export function buildFeatureHistory({ runs = [], changes = [], notes = [], clarify = null } = {}) {
  const out = [];
  // Slice 18 (D3): the origin's Clarify answers, as one older entry, when no row records them.
  const k = clarifyAnswerCount(clarify);
  // Slice 20 (D3): an agent's answered question is no record of the Clarify.
  const recorded = (Array.isArray(runs) ? runs : []).some((r) => (Array.isArray(r?.rows) ? r.rows : [])
    .some((x) => parseLogMeta(x?.meta)?.source === 'clarify' && !parseAgentAskLine(x?.text)));
  if (k !== null && !recorded) {
    const away = clarify.answeredBy === AWAY_ANSWERER || (clarify.night != null && typeof clarify.night === 'object');
    out.push({ key: 'clarify', run: null, text: away ? `${clarifyText(k)} · by Away mode` : clarifyText(k) });
  }
  for (const { index = null, rows = [], asks } of Array.isArray(runs) ? runs : []) {
    let revises = 0;
    const questions = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      const text = String(r.text ?? '');
      const meta = parseLogMeta(r.meta);
      const p = parseDecisionLine(text);
      const facts = meta?.facts || {};
      const stopPlan = meta?.source === 'stop' ? facts.plan : null;
      const approval = (p && (p.kind === 'plan' || p.kind === 'requirements') && p.decision === 'approve') || stopPlan === 'approve';
      if ((p?.kind === 'plan' && p.decision === 'revise') || stopPlan === 'revise'
        || (meta ? facts.settled === 'concern' : text === SETTLED_CONCERN) || (!meta && OLD_REPLAN_RE.test(text))) revises += 1;
      let entry = null;
      if (meta) {
        entry = { key: `e-${r.id}`, run: meta.run ?? index, at: r.ts, kind: meta.kind, by: meta.by, source: meta.source, text,
          ...(meta.qid ? { qid: meta.qid } : {}), ...(meta.facts ? { facts: meta.facts } : {}) };
        const parsed = meta.source === 'clarify' ? parseAgentAskLine(text) : null;
        if (parsed) {
          entry.ask = true;
          if (parsed.form === null) questions.push({ entry, parsed });
        }
      } else if (readToday(text)) entry = { key: `e-${r.id}`, run: index, text };
      if (approval) {
        if (entry) entry.rounds = revises;
        revises = 0;
      }
      if (entry) out.push(entry);
    }
    pairAsks(questions, asks);
  }
  for (const e of Array.isArray(changes) ? changes : []) {
    if (!e || typeof e !== 'object') continue;
    out.push({ key: `change-${e.at}-${e.id}`, run: e.run ?? null, at: e.at ?? null, kind: 'decision', by: 'you', source: 'change', text: reqChangeLogText(e) });
  }
  for (const n of Array.isArray(notes) ? notes : []) {
    out.push({ key: n.key, run: null, at: n.at ?? null, kind: 'decision', by: 'you', source: 'note', text: n.text });
  }
  return out;
}
