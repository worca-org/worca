// ui/public/requirements-layout.mjs — the pure pieces of the feature page's v5 layout: the spec tabs and their URL, the page stage
// (interviewing / review / ready / started), the words each stage shows, the tab badges, a file's state, the stepper's memory and
// the interview's summary. No DOM: requirements-view.mjs draws from these, and tests drive them directly.

/** The spec tabs in v5 order. `section` is the spec section a tab edits; null for Criteria (Add criterion) and Assumptions. */
export const SPEC_TABS = Object.freeze([
  { key: 'overview', label: 'Overview', section: 'goal' },
  { key: 'flow', label: 'Main flow', section: 'flow' },
  { key: 'criteria', label: 'Criteria', section: null },
  { key: 'rules', label: 'Rules', section: 'rules' },
  { key: 'assumptions', label: 'Assumptions', section: null },
  { key: 'edge-cases', label: 'Edge cases', section: 'edgeCases' },
  { key: 'out-of-scope', label: 'Out of scope', section: 'outOfScope' },
].map((t) => Object.freeze(t)));

const FEATURE_PARAM = /^feature\/(?:FEAT-)?(\d+)(?:\?(.*))?$/;

/** `feature/12`, `feature/FEAT-12` and either with `?tab=<key>` → { seq, tab }; anything else → null. An unknown tab is `overview`. */
export function parseFeatureParam(param) {
  const m = FEATURE_PARAM.exec(typeof param === 'string' ? param : '');
  if (!m) return null;
  const tab = new URLSearchParams(m[2] || '').get('tab');
  return { seq: Number(m[1]), tab: SPEC_TABS.some((t) => t.key === tab) ? tab : 'overview' };
}

/** The hash of a feature page on a tab: the tab rides in the query unless it is the first. */
export function featureHash(seq, tab) {
  return `#requirements/feature/${seq}${tab && tab !== 'overview' ? `?tab=${tab}` : ''}`;
}

const lastRound = (turns) => {
  const rounds = (Array.isArray(turns) ? turns : []).filter((t) => t && t.kind === 'round');
  return rounds.length ? rounds[rounds.length - 1] : null;
};

/** The last round says the interview is finished. */
export function latestRoundDone(turns) {
  const r = lastRound(turns);
  return !!r && !!r.payload && r.payload.done === true;
}

/** The id of the round that finished the interview, else null. An orientation turn after it changes nothing. */
export function finishKey(turns) {
  const r = lastRound(turns);
  return r && r.payload && r.payload.done === true ? r.id : null;
}

/** D-2: where the page is. `archived` wins, then `interviewing`, `started`, `ready`, `review`. */
export function pageStage(f, turns) {
  if (f.status === 'archived') return 'archived';
  const interviewDone = f.status === 'done' || (f.status === 'looking' && latestRoundDone(turns));
  if (!interviewDone) return 'interviewing';
  if ((f.starts || []).length > 0 && !(f.changedSinceStart || []).length) return 'started';
  if (f.readiness && f.readiness.ok) return 'ready';
  return 'review';
}

const BADGES = {
  interviewing: { text: 'Interviewing', tone: 'amber' },
  review: { text: 'Needs review', tone: 'amber' },
  ready: { text: 'Ready', tone: 'green' },
  started: { text: 'Ready', tone: 'green' },
  archived: { text: 'Archived', tone: '' },
};
export function stageBadge(stage) {
  return { ...(BADGES[stage] || BADGES.archived) };
}

const RAIL_TITLES = { interviewing: 'Ready to start?', review: 'Almost ready', ready: 'Ready to build', started: 'Ready to build' };
export function railTitle(stage) {
  return RAIL_TITLES[stage] || '';
}

/** The line under the Start button. */
export function startNote(stage, { version, target, assumptionsOpen = 0 } = {}) {
  if (stage === 'interviewing') return 'Answer the questions above, then pick a workflow here.';
  if (stage === 'review') return assumptionsOpen > 0 ? 'Decide the open assumptions in the Spec to start.' : 'Finish the checks above to start.';
  if (stage === 'ready') return `Saves this spec as version ${version} and starts a run on ${target}. Cost counts toward your limit.`;
  if (stage === 'started') return `Saved as spec version ${version}. Follow it in Runs.`;
  return '';
}

/** The hint beside the Spec card's title. */
export function specHint(stage, openCount = 0) {
  if (stage === 'interviewing') return { text: 'Filling in as you answer', tone: 'grey' };
  if (stage === 'review' && openCount > 0) return { text: `${openCount} assumption${openCount === 1 ? '' : 's'} left to decide`, tone: 'amber' };
  return { text: 'Everything decided. Check the tabs, then start.', tone: '' };
}

const SPEC_KEY = { flow: 'flow', criteria: 'criteria', rules: 'rules', 'edge-cases': 'edgeCases', 'out-of-scope': 'outOfScope' };
const sizeOf = (spec, k) => ((spec && Array.isArray(spec[k])) ? spec[k].length : 0);

/** A tab's badge. Overview is amber with the open questions, else green with no text (the view draws a check icon). */
export function tabBadge(spec, key) {
  if (key === 'overview') {
    const n = sizeOf(spec, 'openQuestions');
    return n > 0 ? { text: `${n} open`, tone: 'amber' } : { text: '', tone: 'green' };
  }
  if (key === 'assumptions') {
    const all = (spec && Array.isArray(spec.assumptions)) ? spec.assumptions : [];
    const open = all.filter((a) => a && a.status === 'open').length;
    return open > 0 ? { text: `${open} open`, tone: 'amber' } : { text: String(all.length), tone: '' };
  }
  return { text: String(sizeOf(spec, SPEC_KEY[key])), tone: '' };
}

/** A file's state in the files list: read, queued (not read yet) or failed. */
export function fileState(a) {
  const s = a && a.status;
  if (s === 'done') return 'read';
  if (s === 'failed') return 'failed';
  return 'queued';
}

/** The three steps of the stepper: the first one not done is current. */
export function stepperSteps(stage) {
  const done = [stage !== 'interviewing', stage === 'ready' || stage === 'started', stage === 'started'];
  const labels = ['Answer questions', 'Review the spec', 'Start in Worca'];
  const current = done.indexOf(false);
  return labels.map((label, i) => ({ n: i + 1, label, state: done[i] ? 'done' : i === current ? 'current' : '' }));
}

export const STEPPER_KEY = 'worca-cc.requirements.showStepper';
let stepperMemo = null;
/** The stepper's show/hide choice, remembered once for every feature (the pattern of run-head.mjs routeOpenWanted); default off. */
export function stepperWanted(store = globalThis.localStorage) {
  try { return store.getItem(STEPPER_KEY) === '1'; } catch { return stepperMemo === '1'; }
}
export function setStepperWanted(on, store = globalThis.localStorage) {
  const v = on ? '1' : '0';
  // The memo is the private-mode fallback only: a working store never sets it, so it cannot leak between tests.
  try { store.setItem(STEPPER_KEY, v); } catch { stepperMemo = v; }
}

const joinAnd = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** The follow-up button's label: what it asks about (waiting answers and unread files), else "Ask more". */
export function followUpLabel(waitingIds = [], fileNames = []) {
  const items = [...waitingIds, ...fileNames];
  if (!items.length) return 'Ask more';
  return `Ask about ${items.length <= 2 ? joinAnd(items) : `${items[0]} and ${items.length - 1} more`}`;
}

/** `q.options` with the recommended one first; the strings are not changed. */
export function optionOrder(q) {
  const options = Array.isArray(q && q.options) ? q.options : [];
  if (!options.includes(q.recommended)) return [...options];
  return [q.recommended, ...options.filter((o, i) => i !== options.indexOf(q.recommended))];
}

/** The Questions done bar's summary: the rounds so far, the questions with a latest non-empty answer, and what the rounds and looks cost. */
export function interviewSummary(rounds, turns) {
  const list = Array.isArray(turns) ? turns : [];
  const latest = new Map();
  for (const t of list) if (t && t.kind === 'answers') latest.set(t.payload.roundTurnId, t.payload.answers || []);
  let answers = 0;
  let costUsd = 0;
  for (const t of list) {
    if (!t) continue;
    if (t.kind === 'round') {
      const given = new Map((latest.get(t.id) || []).map((a) => [a.id, a]));
      for (const q of (t.payload && t.payload.questions) || []) {
        const a = given.get(q.id);
        if (a && typeof a.answer === 'string' && a.answer.trim()) answers += 1;
      }
    }
    if (t.kind === 'round' || t.kind === 'orientation') costUsd += Number(t.costUsd) || 0;
  }
  return { rounds: Number(rounds) || 0, answers, costUsd };
}

/** One round's latest answers on one line (the Earlier rounds row). `round` is roundsOf's shape: { questions, given: Map id → answer }. */
export function answerLine(round) {
  const given = (round && round.given) || new Map();
  return ((round && round.questions) || [])
    .map((q) => given.get(q.id))
    .filter((a) => a && typeof a.answer === 'string' && a.answer.trim())
    .map((a) => a.answer)
    .join(' · ');
}
