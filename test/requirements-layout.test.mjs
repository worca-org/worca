// test/requirements-layout.test.mjs — the pure helpers of the feature page's v5 layout (ui/public/requirements-layout.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEC_TABS, parseFeatureParam, featureHash, latestRoundDone, finishKey, pageStage, stageBadge, railTitle, startNote, specHint, tabBadge,
  fileState, stepperSteps, STEPPER_KEY, stepperWanted, setStepperWanted, followUpLabel, optionOrder, interviewSummary, answerLine,
} from '../ui/public/requirements-layout.mjs';

const round = (id, done = false, extra = {}) => ({ id, kind: 'round', payload: { done, ...extra } });
const look = (id, extra = {}) => ({ id, kind: 'orientation', payload: {}, ...extra });
const feature = (status, extra = {}) => ({ status, starts: [], changedSinceStart: [], readiness: { ok: false }, ...extra });

test('SPEC_TABS is the v5 order and frozen', () => {
  assert.deepEqual(SPEC_TABS.map((t) => [t.key, t.label, t.section]), [
    ['overview', 'Overview', 'goal'], ['flow', 'Main flow', 'flow'], ['criteria', 'Criteria', null], ['rules', 'Rules', 'rules'],
    ['assumptions', 'Assumptions', null], ['edge-cases', 'Edge cases', 'edgeCases'], ['out-of-scope', 'Out of scope', 'outOfScope'],
  ]);
  assert.ok(Object.isFrozen(SPEC_TABS) && Object.isFrozen(SPEC_TABS[0]));
});

test('parseFeatureParam', () => {
  const table = [
    ['feature/12', { seq: 12, tab: 'overview' }],
    ['feature/FEAT-12', { seq: 12, tab: 'overview' }],
    ['feature/12?tab=rules', { seq: 12, tab: 'rules' }],
    ['feature/FEAT-7?tab=edge-cases', { seq: 7, tab: 'edge-cases' }],
    ['feature/12?tab=nope', { seq: 12, tab: 'overview' }],
    ['feature/12?x=1&tab=flow&y=2', { seq: 12, tab: 'flow' }],
    ['feature/12?x=1', { seq: 12, tab: 'overview' }],
    ['feature/12?', { seq: 12, tab: 'overview' }],
    ['', null], ['new', null], ['brief/3', null], ['feature/', null], ['feature/abc', null], ['xfeature/12', null], ['feature/12/x', null], [undefined, null],
  ];
  for (const [input, want] of table) assert.deepEqual(parseFeatureParam(input), want, String(input));
});

test('featureHash', () => {
  assert.equal(featureHash(12, 'overview'), '#requirements/feature/12');
  assert.equal(featureHash(12), '#requirements/feature/12');
  assert.equal(featureHash(12, 'rules'), '#requirements/feature/12?tab=rules');
  assert.deepEqual(parseFeatureParam(featureHash(3, 'out-of-scope').slice(1).replace('requirements/', '')), { seq: 3, tab: 'out-of-scope' });
});

test('latestRoundDone', () => {
  assert.equal(latestRoundDone([]), false);
  assert.equal(latestRoundDone([look(1)]), false);
  assert.equal(latestRoundDone([round(1, false)]), false);
  assert.equal(latestRoundDone([round(1, true)]), true);
  assert.equal(latestRoundDone([round(1, true), round(2, false)]), false);
  assert.equal(latestRoundDone([round(1, false), round(2, true), look(3)]), true);
});

test('finishKey: null mid-interview, the done round id, unchanged by an orientation turn', () => {
  assert.equal(finishKey([]), null);
  assert.equal(finishKey([round(1, false)]), null);
  assert.equal(finishKey([round(1, false), round(2, true)]), 2);
  assert.equal(finishKey([round(1, false), round(2, true), look(3)]), 2);
  assert.equal(finishKey([round(1, true), round(2, false)]), null);
});

test('pageStage', () => {
  const done = [round(1, true)];
  const mid = [round(1, false)];
  const table = [
    ['archived', feature('archived'), done, 'archived'],
    ['your_turn', feature('your_turn'), mid, 'interviewing'],
    ['thinking', feature('thinking'), mid, 'interviewing'],
    ['first look (no round)', feature('looking'), [], 'interviewing'],
    ['look mid-interview', feature('looking'), mid, 'interviewing'],
    ['looking after a done round, review', feature('looking'), done, 'review'],
    ['looking after a done round, ready', feature('looking', { readiness: { ok: true } }), done, 'ready'],
    ['done x ready', feature('done', { readiness: { ok: true } }), done, 'ready'],
    ['done x review', feature('done'), done, 'review'],
    ['started', feature('done', { starts: [{}], readiness: { ok: true } }), done, 'started'],
    ['started with changes', feature('done', { starts: [{}], changedSinceStart: ['c-1'], readiness: { ok: true } }), done, 'ready'],
    ['started with changes, not ready', feature('done', { starts: [{}], changedSinceStart: ['c-1'] }), done, 'review'],
    ['failed ask-more (your_turn, latest round done)', feature('your_turn'), done, 'interviewing'],
    ['ask-more in flight', feature('thinking', { starts: [{}] }), done, 'interviewing'],
    ['no readiness at all', { status: 'done', starts: [] }, done, 'review'],
  ];
  for (const [name, f, turns, want] of table) assert.equal(pageStage(f, turns), want, name);
});

test('stageBadge, railTitle', () => {
  assert.deepEqual(stageBadge('interviewing'), { text: 'Interviewing', tone: 'amber' });
  assert.deepEqual(stageBadge('review'), { text: 'Needs review', tone: 'amber' });
  assert.deepEqual(stageBadge('ready'), { text: 'Ready', tone: 'green' });
  assert.deepEqual(stageBadge('started'), { text: 'Ready', tone: 'green' });
  assert.deepEqual(stageBadge('archived'), { text: 'Archived', tone: '' });
  assert.deepEqual(['interviewing', 'review', 'ready', 'started'].map(railTitle), ['Ready to start?', 'Almost ready', 'Ready to build', 'Ready to build']);
});

test('startNote', () => {
  const ctx = { version: 3, target: 'main', assumptionsOpen: 0 };
  assert.equal(startNote('interviewing', ctx), 'Answer the questions above, then pick a workflow here.');
  assert.equal(startNote('review', { ...ctx, assumptionsOpen: 2 }), 'Decide the open assumptions in the Spec to start.');
  assert.equal(startNote('review', ctx), 'Finish the checks above to start.');
  assert.equal(startNote('ready', ctx), 'Saves this spec as version 3 and starts a run on main. Cost counts toward your limit.');
  assert.equal(startNote('started', ctx), 'Saved as spec version 3. Follow it in Runs.');
});

test('specHint', () => {
  assert.deepEqual(specHint('interviewing', 4), { text: 'Filling in as you answer', tone: 'grey' });
  assert.deepEqual(specHint('review', 1), { text: '1 assumption left to decide', tone: 'amber' });
  assert.deepEqual(specHint('review', 3), { text: '3 assumptions left to decide', tone: 'amber' });
  assert.equal(specHint('review', 0).text, 'Everything decided. Check the tabs, then start.');
  assert.equal(specHint('ready', 0).text, 'Everything decided. Check the tabs, then start.');
});

test('tabBadge', () => {
  const spec = {
    openQuestions: ['a', 'b'], flow: [1, 2, 3], criteria: [1], rules: [], edgeCases: [1, 2], outOfScope: [1],
    assumptions: [{ status: 'open' }, { status: 'confirmed' }, { status: 'open' }],
  };
  const calm = { openQuestions: [], assumptions: [{ status: 'confirmed' }, { status: 'rejected' }] };
  const table = [
    [spec, 'overview', { text: '2 open', tone: 'amber' }],
    [calm, 'overview', { text: '', tone: 'green' }],
    [spec, 'flow', { text: '3', tone: '' }],
    [spec, 'criteria', { text: '1', tone: '' }],
    [spec, 'rules', { text: '0', tone: '' }],
    [spec, 'edge-cases', { text: '2', tone: '' }],
    [spec, 'out-of-scope', { text: '1', tone: '' }],
    [spec, 'assumptions', { text: '2 open', tone: 'amber' }],
    [calm, 'assumptions', { text: '2', tone: '' }],
    [{}, 'flow', { text: '0', tone: '' }],
    [undefined, 'assumptions', { text: '0', tone: '' }],
  ];
  for (const [s, key, want] of table) assert.deepEqual(tabBadge(s, key), want, key);
});

test('fileState maps the five statuses and an unknown one', () => {
  const table = [['done', 'read'], ['downloading', 'queued'], ['reading', 'queued'], ['unread-budget', 'queued'], ['failed', 'failed'], ['mystery', 'queued']];
  for (const [status, want] of table) assert.equal(fileState({ status }), want, status);
});

test('stepperSteps', () => {
  const states = (stage) => stepperSteps(stage).map((s) => s.state);
  assert.deepEqual(stepperSteps('interviewing').map((s) => [s.n, s.label]), [[1, 'Answer questions'], [2, 'Review the spec'], [3, 'Start in Worca']]);
  assert.deepEqual(states('interviewing'), ['current', '', '']);
  assert.deepEqual(states('review'), ['done', 'current', '']);
  assert.deepEqual(states('ready'), ['done', 'done', 'current']);
  assert.deepEqual(states('started'), ['done', 'done', 'done']);
});

const fakeStore = (initial) => {
  const map = new Map(initial ? [[STEPPER_KEY, initial]] : []);
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, v); } };
};
const brokenStore = { getItem() { throw new Error('private mode'); }, setItem() { throw new Error('private mode'); } };

test('stepperWanted: default off, a stored 1 is on, a working store alone decides', () => {
  assert.equal(STEPPER_KEY, 'worca-cc.requirements.showStepper');
  assert.equal(stepperWanted(fakeStore()), false);
  assert.equal(stepperWanted(fakeStore('1')), true);
  assert.equal(stepperWanted(fakeStore('0')), false);
  const store = fakeStore();
  setStepperWanted(true, store);
  assert.equal(stepperWanted(store), true);
  setStepperWanted(false, store);
  assert.equal(stepperWanted(store), false);
});

test('stepperWanted: a store that throws never throws; the memo carries the choice', () => {
  assert.equal(stepperWanted(brokenStore), false);
  assert.doesNotThrow(() => setStepperWanted(true, brokenStore));
  assert.equal(stepperWanted(brokenStore), true);
  assert.doesNotThrow(() => setStepperWanted(false, brokenStore));
  assert.equal(stepperWanted(brokenStore), false);
  // a working store is not affected by the memo (I-11)
  setStepperWanted(true, brokenStore);
  assert.equal(stepperWanted(fakeStore()), false);
  setStepperWanted(false, brokenStore);
});

test('followUpLabel', () => {
  assert.equal(followUpLabel([], []), 'Ask more');
  assert.equal(followUpLabel(['A-4'], []), 'Ask about A-4');
  assert.equal(followUpLabel([], ['faq.txt']), 'Ask about faq.txt');
  assert.equal(followUpLabel(['A-4'], ['faq.txt']), 'Ask about A-4 and faq.txt');
  assert.equal(followUpLabel(['A-4', 'A-5'], ['faq.txt']), 'Ask about A-4 and 2 more');
  assert.equal(followUpLabel(['A-4', 'A-5', 'A-6'], ['a.md', 'b.md']), 'Ask about A-4 and 4 more');
});

test('optionOrder moves the recommended option first and keeps the rest in order', () => {
  assert.deepEqual(optionOrder({ options: ['a', 'b', 'c'], recommended: 'c' }), ['c', 'a', 'b']);
  assert.deepEqual(optionOrder({ options: ['a', 'b', 'c'], recommended: 'a' }), ['a', 'b', 'c']);
  assert.deepEqual(optionOrder({ options: ['a', 'b'], recommended: 'zzz' }), ['a', 'b']);
  assert.deepEqual(optionOrder({ options: ['a', 'b'] }), ['a', 'b']);
  assert.deepEqual(optionOrder({}), []);
  const q = { options: ['a', 'b'], recommended: 'b' };
  optionOrder(q);
  assert.deepEqual(q.options, ['a', 'b']);
});

test('interviewSummary counts rounds, latest non-empty answers and the cost of rounds and looks', () => {
  const turns = [
    look(1, { costUsd: 0.05 }),
    round(2, false, { questions: [{ id: 'Q1' }, { id: 'Q2' }] }),
    { id: 3, kind: 'answers', payload: { roundTurnId: 2, answers: [{ id: 'Q1', answer: 'old' }, { id: 'Q2', answer: 'x' }] } },
    { id: 4, kind: 'answers', payload: { roundTurnId: 2, answers: [{ id: 'Q1', answer: 'new' }, { id: 'Q2', answer: '  ' }] } },
    round(5, true, { questions: [{ id: 'Q3' }] }),
    { id: 6, kind: 'followup', payload: {}, costUsd: 9 },
  ];
  turns[1].costUsd = 0.25;
  turns[4].costUsd = null;
  assert.deepEqual(interviewSummary(2, turns), { rounds: 2, answers: 1, costUsd: 0.3 });
  assert.deepEqual(interviewSummary(0, []), { rounds: 0, answers: 0, costUsd: 0 });
});

test('answerLine joins the latest answers of a round', () => {
  const r = { questions: [{ id: 'Q1' }, { id: 'Q2' }, { id: 'Q3' }], given: new Map([['Q1', { id: 'Q1', answer: 'Yes' }], ['Q3', { id: 'Q3', answer: 'Weekly' }], ['Q2', { id: 'Q2', answer: '' }]]) };
  assert.equal(answerLine(r), 'Yes · Weekly');
  assert.equal(answerLine({ questions: [{ id: 'Q1' }], given: new Map() }), '');
  assert.equal(answerLine({}), '');
});
