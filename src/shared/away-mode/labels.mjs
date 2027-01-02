import { HARNESS_EFFORTS } from '../connections.mjs';

export const KIND_LABELS = Object.freeze({
  clarify: 'Clarifying questions before planning',
  questions: 'Questions an agent asks mid-step',
  form: 'Input forms',
  gate: 'Fix again or continue, in a review loop',
  workflow: 'Approving a proposed workflow',
  recovery: 'A step failed: retry or give up',
  'cost-cap': "Continuing past the team's cost cap",
  plan: 'Approving a plan',
});
export const kindLabel = (k) => KIND_LABELS[k] || String(k);

export const KIND_SHORT = Object.freeze({
  clarify: 'Clarifying questions',
  questions: 'Questions mid-step',
  form: 'Input form',
  gate: 'Review loop',
  workflow: 'Proposed workflow',
  recovery: 'Failed step',
  'cost-cap': "Team's cost cap",
  plan: 'Plan approval',
});
export const kindShort = (k) => KIND_SHORT[k] || String(k);
const PLAN_ASKS = Object.freeze({
  requirements: 'Requirements', attached: 'Attached requirements', outline: 'Slice outline', plan: 'Plan approval', concern: 'Plan concern',
});
export const askShort = (d, { criteria = false } = {}) => (d && d.kind === 'plan'
  && (criteria && d.meta?.ask === 'requirements' ? 'Story criteria' : PLAN_ASKS[d.meta?.ask])) || kindShort(d && d.kind);

const OUTCOMES = Object.freeze({
  gate: { continue: 'Continued', another: 'One more fix round' },
  workflow: { accept: 'Accepted' },
  recovery: { retry: 'Retried', pause: 'Stopped retrying' },
  'cost-cap': { continue: 'Continued past the cap' },
  plan: { approve: 'Approved', revise: 'Asked for changes', retry: 'Tried again' },
});
const LIMITS = Object.freeze({ maxDecisions: 'Paused: answer limit reached', spendCap: 'Paused: spending cap reached', criticalIssues: 'Paused: critical issues left' });
const sentence = (s) => {
  const t = String(s ?? '').trim().replace(/\.$/, '');
  return t ? `${t[0].toUpperCase()}${t.slice(1)}.` : '';
};
const fromId = (id) => {
  const s = String(id ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_\s]+/g, ' ').trim();
  const n = /^q(\d+)$/i.exec(s);
  if (n) return `Question ${n[1]}`;
  return s ? `${s[0].toUpperCase()}${s.slice(1).toLowerCase()}` : 'Question';
};

const reviewAnswered = (x) => x.strategy === 'analysis' && Number.isFinite(x.confidence);

export function awayAnswerRows(d) {
  const rec = d && typeof d === 'object' ? d : {};
  if (rec.choice == null) return [{ q: null, a: LIMITS[rec.guardrail] || 'Paused', why: sentence(rec.rationale), check: false }];
  const qs = Array.isArray(rec.questions) ? rec.questions.filter((x) => x && typeof x === 'object') : [];
  if (rec.kind === 'plan') {
    const head = { q: null, a: OUTCOMES.plan[rec.choice] || String(rec.choice), why: sentence(rec.rationale), check: rec.flagged === true };
    return [head, ...qs.map((x) => ({ q: typeof x.question === 'string' && x.question.trim() ? x.question.trim() : fromId(x.id),
      a: x.choice == null || x.choice === '' ? 'No answer' : String(x.choice), why: sentence(x.rationale), check: x.flagged === true }))];
  }
  if (qs.length) {
    const all = rec.flagged === true && !qs.some((x) => x.flagged === true);
    const model = rec.model === undefined ? undefined : (typeof rec.model === 'string' && rec.model ? rec.model : null);
    return qs.map((x) => ({
      q: typeof x.question === 'string' && x.question.trim() && x.question !== x.id ? x.question.trim() : fromId(x.id),
      a: x.choice == null || x.choice === '' ? 'No answer' : String(x.choice),
      why: sentence(x.rationale),
      check: all || x.flagged === true,
      ...(model !== undefined && reviewAnswered(x) ? { by: model } : {}),
    }));
  }
  const check = rec.flagged === true;
  if (rec.strategy === 'auto') return [{ q: null, a: 'Default answer', why: sentence(rec.rationale), check }];
  if (rec.kind === 'form') return [{ q: null, a: 'Default values', why: '', check }];
  const said = OUTCOMES[rec.kind] && OUTCOMES[rec.kind][rec.choice];
  return [{ q: null, a: said || String(rec.choice), why: sentence(rec.rationale), check }];
}

export const METHOD_OPTIONS = Object.freeze([
  { value: 'mixed', label: 'Trust the agent when it is sure, otherwise weigh the options', hint: '' },
  { value: 'weights', label: "Always trust the agent's recommendation", hint: '' },
  { value: 'analysis', label: 'Always weigh the options', hint: 'A separate read-only review scores each option.' },
]);

export const CRITERIA_LABELS = Object.freeze({
  matchesMemory: 'Matches what you decided before',
  reversible: 'Easy to undo',
  smallestScope: 'Changes the least',
  codebaseConventions: "Follows the codebase's conventions",
  cost: 'Costs the least',
});

export const FIELD_LABELS = Object.freeze({
  enabled: { label: 'Which runs', hint: '' },
  window: { label: 'Away hours', hint: 'During these hours you count as away. worca answers on the runs allowed below.' },
  timeZone: { label: 'Time zone', hint: "Hours are read in this zone. Empty = this computer's zone." },
  graceMinutes: { label: 'Marked runs by day', hint: 'Outside away hours, a marked run is still answered once a question has waited this long. Unmarked runs are never answered by day.' },
  strategy: { label: 'Method', hint: 'Answers below the bar are still given, but flagged for you.' },
  minConfidence: { label: 'Trust the agent only if it is at least', hint: 'Below this, worca weighs the options instead (or flags the answer).' },
  minMargin: { label: '…and its choice leads the next one by', hint: 'A close call is not trusted.' },
  criteria: { label: 'What matters when weighing options', hint: '0 = ignore, 10 = decisive' },
  neverDecide: { label: 'Always wait for me on…', hint: 'Ticked kinds are never answered by worca, even while you are away. The run pauses on them.' },
  spendCapUsd: { label: 'Pause everything at', hint: 'Counted from the start of the current away stretch, across all projects. Not set = no cap.' },
  maxDecisions: { label: 'Pause a run after', hint: 'When worca has answered this many times on one run, the run pauses and waits for you.' },
  maxExtraCycles: { label: 'Extra fix rounds in a review loop', hint: 'When critical or major issues remain, worca may ask for this many more fix rounds (0 by default). After that it waits for you if a critical issue is left; with only major issues it continues and flags it.' },
  allowCostCapOverride: { label: "May exceed the team's cost cap", hint: "Off: a run pauses at the team's soft cost cap while you are away. On: worca keeps going and flags it." },
  deciderModel: { label: 'Decided by', hint: 'The model worca uses when it weighs the options.' },
  deciderEffort: { label: 'Effort', hint: 'How hard that model thinks while it weighs the options. Higher costs more. Not set = medium.' },
});

export const DECIDER_EFFORTS = HARNESS_EFFORTS.claude;
export const DECIDER_WORDS = Object.freeze({
  sameAsRun: 'Same as the run',
  runModel: "the run's model",
  defaultEffort: 'medium',
  notInstalled: 'not installed',
  defaultModel: 'the default model',
});
export const decidedByText = (label) => `Decided by ${label || DECIDER_WORDS.defaultModel}`;

const NO_REVIEW = Object.freeze({ rule: 'rule', weights: "agent's pick", defaults: 'defaults', auto: 'defaults' });
export function awayAskCaption(d, { fmtUsd, modelLabel = () => null, fmtFloor = () => '' } = {}) {
  const rec = d && typeof d === 'object' ? d : {};
  if (rec.reviewId || rec.reviewStatus || Number.isFinite(rec.costUsd)) {
    const model = (typeof rec.model === 'string' && rec.model && modelLabel(rec.model)) || DECIDER_WORDS.defaultModel;
    if (rec.reviewStatus !== 'stopped' && Number.isFinite(rec.costUsd)) return [model, fmtUsd(rec.costUsd)];
    const floor = fmtFloor(rec.floorUsd);
    return floor ? [model, 'review stopped', floor, 'not in total'] : [model, 'review stopped'];
  }
  const parts = String(rec.strategy || '').split('+');
  if (parts.includes('analysis')) return [];
  const how = parts.map((p) => NO_REVIEW[p]).find(Boolean);
  return how ? [how, fmtUsd(0)] : [];
}

export const WHICH_RUNS_OPTIONS = Object.freeze([
  { value: false, label: 'Only runs I marked', hint: 'Mark a run when you start it (New run → "Mark this run", or --night). Other runs wait for you.' },
  { value: true, label: 'All runs', hint: 'Every run is answered while you are away, marked or not.' },
]);

export const RUN_SWITCH_OPTIONS = Object.freeze([
  { value: 'auto', label: 'As set up', tip: 'Follows Settings and whether you marked this run.' },
  { value: 'on', label: 'Answer for me now', tip: "worca answers this run's questions from now on, at any hour, even if away mode is paused." },
  { value: 'off', label: 'Never on this run', tip: 'worca never answers on this run, whatever the settings.' },
]);
export const RUN_SWITCH_TIP = 'Overrides Settings › Away mode for this run only.';

export const STATUS_ACTIONS = Object.freeze({
  auto: [
    { mode: 'on', label: "I'm away now", tip: 'worca answers on every run from now until you click "I\'m back".' },
    { mode: 'off', label: 'Pause away mode', tip: 'worca answers nothing, on any run, until you turn it back on. Your away hours are kept.' },
  ],
  on: [{ mode: 'here', label: "I'm back", tip: 'You count as here again, even inside your away hours. The next away hours apply by themselves.' }],
  off: [{ mode: 'auto', label: 'Turn away mode back on', tip: 'Go back to following your away hours.' }],
});

const NO_HOURS_TIPS = Object.freeze({
  'auto:off': 'worca answers nothing, on any run, until you turn it back on.',
  'on:here': 'You count as here again.',
  'off:auto': 'worca answers again when you say you are away.',
});
export function statusActions(toggle, { hours = true } = {}) {
  const list = STATUS_ACTIONS[toggle] || STATUS_ACTIONS.auto;
  return hours ? list : list.map((a) => ({ ...a, tip: NO_HOURS_TIPS[`${toggle}:${a.mode}`] ?? a.tip }));
}

export const GRACE_NO_HOURS = Object.freeze({
  label: 'Marked runs', hint: 'A marked run is answered once a question has waited this long. Unmarked runs wait for you.',
  never: 'Never', neverHint: 'Marked runs wait for you, like every other run.',
});

export function pillText(state, minutes = 0) {
  switch (state) {
    case 'now': return 'answering';
    case 'after': return `answers after ${Math.max(1, Math.round(minutes))} min`;
    case 'never': return 'never';
    default: return 'you answer';
  }
}

export function awayAnswerCounts(records) {
  let answers = 0;
  let checks = 0;
  for (const d of Array.isArray(records) ? records : []) {
    if (!d || typeof d !== 'object' || d.choice == null) continue;
    for (const row of awayAnswerRows(d)) {
      answers += 1;
      if (row.check) checks += 1;
    }
  }
  return { answers, checks };
}

export const checksFirst = (rows) => [...rows.filter((r) => r.check), ...rows.filter((r) => !r.check)];

export function awayAnswersSummary(night) {
  const perQuestion = night && night.answers != null;
  const n = Math.max(0, Number(night && (perQuestion ? night.answers : night.decisions)) || 0);
  if (!n) return null;
  const m = Math.min(n, Math.max(0, Number(perQuestion ? night.checks : night.flagged) || 0));
  return `${n} answer${n === 1 ? '' : 's'} while you were away, ${m ? `${m} to check` : 'nothing to check'}`;
}
