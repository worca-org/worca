import { deepFreeze } from './builtin-workflows.mjs';

export const PAST_TESTS_WORKFLOW_ID = 'wf_tests_from_past_runs';

const REVIEW_HINTS = 'This run looks back at past runs and may leave a few tests. Your plan is the note of the agent that wrote them. '
  + 'When the note says that no test was needed and the diff is empty, there is nothing to review: pass at once, without a reach search, a test run or a look for what was missed. '
  + 'That wins over every other rule you have, and for tests all of these words win over your general rules. '
  + 'Otherwise try to argue each test away. Is it the same cause in every run the note names, or did it get past a review? Open those findings in the run folders. '
  + 'Does it cost data, access or a secret, money, the main flow or a contract with something outside? Would a person notice it by using the app? Can it still happen in today\'s code? '
  + 'Then repeat the proof: put the mistake into the code, see the test red for that reason, take the mistake out again, see it green. '
  + 'With the mistake in, run the old tests of that area too: if one of them turns red, the new test is not needed. '
  + 'You may change product code for this proof only, yourself and one mistake at a time, and the diff afterwards is the same as before. '
  + 'A test that fails any of this is a major finding that asks for its removal. Do not remove, rename or change a test yourself. '
  + 'More than three new or changed tests in all is a major finding too: name the weakest ones to take out. Changed product code is a critical finding that asks to take the change back. '
  + 'An old test may go when the project has a ceiling on tests and the note names that test and says why it is weaker: that is no finding. '
  + 'Never ask for a test, for more cases or for coverage. Every critical or major finding is about taking something out or repairing it. '
  + 'A fault in the product code that this run did not make is no finding: name it in the summary.';

export const GRAPH_PAST_TESTS_WORKFLOW = deepFreeze({
  id: PAST_TESTS_WORKFLOW_ID,
  name: 'Tests from past runs',
  version: 2,
  domain: 'coding',
  createdAt: '2026-12-28T00:00:00.000Z',
  updatedAt: '2026-12-28T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_mistakes', kind: 'script', key: 'pastMistakes', x: 320, y: 200, config: {} },
    { id: 'n_keeper', kind: 'agent', key: 'testKeeper', x: 600, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'reviewer', x: 880, y: 200, config: { fanOut: false, promptHints: REVIEW_HINTS } },
    { id: 'n_end', kind: 'end', x: 1160, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_mistakes', port: 'task' } },
    { id: 'w2', from: { node: 'n_mistakes', port: 'mistakes' }, to: { node: 'n_keeper', port: 'mistakes' } },
    { id: 'w3', from: { node: 'n_keeper', port: 'tests' }, to: { node: 'n_review', port: 'plan' } },
    { id: 'w4', from: { node: 'n_keeper', port: 'done' }, to: { node: 'n_review', port: 'done' } },
    { id: 'w5', from: { node: 'n_review', port: 'review' }, to: { node: 'n_keeper', port: 'fix' }, config: { maxCycles: 2 } },
    { id: 'w6', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export const PAST_TESTS_SHIPPED_FINGERPRINTS = Object.freeze([]);
