// The words for why a run is paused: one row per reason, and what each of the surfaces that name it shows. A reason a
// surface does not name reads as a plain pause there, on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAUSE_WORDS, pauseWord } from '../src/shared/pause-words.mjs';
import { REASON_CODES } from '../src/core/failure-policy.mjs';
import { runModel } from '../src/shared/run-model.mjs';
import { runLine } from '../src/shared/run-line.mjs';
import { runCardOf } from '../src/shared/run-card.mjs';
import { groupCard } from '../src/shared/run-group-words.mjs';
import { groupRowLine } from '../src/shared/run-group-row-words.mjs';
import { liveRowState, histRowState } from '../ui/public/runs-list.mjs';
import { runPill } from '../ui/public/ask-run-card.mjs';
import { pauseTitle } from '../ui/public/alerts.mjs';
import { plainFeedMessage } from '../ui/public/scheduled-runs/schedule-words.mjs';
import { GROUP_CARD_STATES } from './fixtures/group-card-states.mjs';

const FORMS = ['short', 'lower', 'sentence', 'title', 'group', 'feed'];
const NONE = 'Nothing runs until you resume';

/** Per reason, what a person reads: the Runs list and a group's planning run, the run page's line, the chat's run card,
 *  the chat's pill, a group's row, a group's card, the notification (null: none), the Schedules feed. */
const SHOWN = {
  usage_limit: ['Usage limit', 'Paused · usage limit', 'Usage limit reached', 'Paused · usage limit', 'usage limit',
    'the usage limit was reached', 'Worca: Usage limit reached', 'paused · usage limit reached'],
  cost_pipeline: ['Cost limit', 'Paused · cost limit', 'Cost limit reached', 'Paused · cost limit', 'cost limit',
    'the run cost limit was reached', 'Worca: Cost cap reached', 'paused · its cost limit was reached'],
  cost_total: ['Total budget', 'Paused · total budget', 'Total budget reached', 'Paused · total budget', 'total budget',
    'the total cost limit was reached', 'Worca: Cost cap reached', 'paused · the total budget was reached'],
  cost_pipeline_policy: ['Team cap', 'Paused · team cap', 'Team cap reached', 'Paused · team cap', 'team cap',
    'it was paused', 'Worca: Cost cap reached', 'paused · the team cost cap was reached'],
  cost_total_policy: ['Team total', 'Paused · team total', 'Team total reached', 'Paused · team total', 'team total',
    'it was paused', 'Worca: Cost cap reached', 'paused · the team cost cap was reached'],
  // The server is stopping: it waits on nobody, so it never notifies.
  drain: ['Restart', 'Paused · restart', 'Paused for a restart', 'Paused · restart', 'restart',
    'it was paused', null, 'paused · worca was stopping'],
  model_confirm: ['Confirm model', 'Paused', NONE, 'Paused · confirm model', 'confirm model',
    'it was paused', 'Worca: Confirm the model to continue', 'paused'],
  error: ['Paused', 'Paused', NONE, 'Paused · error', undefined,
    'it was paused', 'Worca: Run paused on an error', 'paused · it hit an error'],
  recoverable: ['Paused', 'Paused', NONE, 'Paused · recoverable', undefined,
    'it was paused', 'Worca: Run paused on an error', 'paused · it hit an error'],
  night_guardrail: ['Paused', 'Paused', NONE, 'Paused', undefined,
    'it was paused', 'Worca: Night guardrail reached', 'paused · an Away mode limit was reached'],
  time_limit: ['Paused', 'Paused', NONE, 'Paused', undefined,
    'it was paused', 'Worca: A step hit its time limit', 'paused'],
  terminated: ['Paused', 'Paused', NONE, 'Paused', undefined,
    'it was paused', 'Worca: Run paused when worca was stopped', 'paused'],
};

const group = GROUP_CARD_STATES.find((s) => s.key === 'paused').row;
const groupPausedFor = (pauseReason) => ({ ...group, members: group.members.map((m) => (m.model === group.model.current
  ? { ...m, run: { ...m.run, pauseReason, limitResetAt: null } } : m)) });
const cardText = (run) => {
  const model = runModel(run);
  return runCardOf({ run, model, line: runLine({ run, model }) }).wait.text;
};

/** The eight surfaces, in the order of SHOWN's columns. */
function shownFor(pauseReason) {
  const run = { status: 'paused', steps: [], pauseReason };
  return [
    liveRowState(run).word,
    runModel(run).line,
    cardText(run),
    runPill(run).text,
    groupRowLine(groupPausedFor(pauseReason)).rest[0],
    /^Run 3 is paused: (.*)\.$/.exec(groupCard(groupPausedFor(pauseReason)).help)[1],
    pauseTitle(pauseReason),
    plainFeedMessage(`paused (${String(pauseReason).replace(/_/g, ' ')}).`).text,
  ];
}

test('every reason a run can pause for has a row, and every surface shows its own words for it', () => {
  assert.deepEqual(Object.keys(SHOWN).sort(), [...REASON_CODES].sort());
  for (const [reason, shown] of Object.entries(SHOWN)) {
    assert.deepEqual(shownFor(reason), shown, reason);
    assert.equal(histRowState({ status: 'paused', pauseReason: reason }).word, shown[0], `${reason}: a finished row`);
  }
});

test('a pause with no reason, or one nobody knows, reads as a plain pause everywhere', () => {
  const plain = ['Paused', 'Paused', NONE, 'Paused', undefined, 'it was paused', null, 'paused'];
  for (const reason of [undefined, null, 'a_new_reason', 'constructor', 'toString']) assert.deepEqual(shownFor(reason), plain, String(reason));
});

test('pauseWord: a form a reason does not have, and a reason that is no text, are empty', () => {
  assert.deepEqual(Object.keys(PAUSE_WORDS).sort(), [...REASON_CODES].sort());
  for (const [reason, row] of Object.entries(PAUSE_WORDS)) {
    assert.deepEqual(Object.keys(row).filter((k) => !FORMS.includes(k)), [], `${reason}: only the known forms`);
    for (const form of FORMS) assert.equal(typeof pauseWord(reason, form), 'string', `${reason}.${form}`);
  }
  assert.equal(pauseWord('drain', 'title'), '');
  assert.equal(pauseWord('usage_limit', 'toString'), '');
  assert.equal(pauseWord(['usage_limit'], 'short'), '');
  assert.equal(pauseWord(null, 'short'), '');
});
