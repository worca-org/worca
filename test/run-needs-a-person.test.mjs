import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNeeds } from '../ui/public/run-needs.mjs';

const FILE = { path: 'package.json', why: 'runs on install' };
const parked = (reason) => ({ pause: { reason, line: 'Paused' } });
const PR = { open: true, ref: 'PR #7', base: 'main' };
const REASONS = [
  { id: 'question', on: ['running', 'paused'], facts: { ask: { who: 'Plan', questions: 1, quote: 'Which one?' } }, ways: ['answer'] },
  { id: 'kept', on: ['done', 'error', 'stopped'], facts: { kept: {} }, ways: ['discard-kept', 'apply-kept'] },
  { id: 'cost', on: ['paused'], facts: parked('cost_pipeline'), ways: ['open-settings', 'cost-override'] },
  { id: 'cost', on: ['paused'], facts: parked('cost_total'), ways: ['open-settings'] },
  { id: 'cost', on: ['paused'], facts: parked('cost_pipeline_policy'), ways: ['open-policy', 'past-team-cap'] },
  { id: 'cost', on: ['paused'], facts: parked('cost_total_policy'), ways: ['open-policy', 'past-team-cap'] },
  { id: 'usage-limit', on: ['paused'], facts: parked('usage_limit'), ways: [] },
  { id: 'error-pause', on: ['paused'], facts: parked('error'), ways: [] },
  { id: 'paused', on: ['paused', 'interrupted'], facts: parked('user'), ways: [] },
  { id: 'failed', on: ['error'], facts: {}, ways: ['open-logs'] },
  { id: 'stopped', on: ['stopped'], facts: {}, ways: [] },
  { id: 'watch-stopped', on: ['done'], facts: { pr: PR, watch: { status: 'needs-person', reason: 'cap' }, chat: true }, ways: ['ask-changes'] },
  { id: 'conflicts', on: ['done'], facts: { pr: null, base: { name: 'main', canResolve: true } }, ways: ['base-pipeline'] },
  { id: 'conflicts', on: ['done'], facts: { pr: { ...PR, problem: 'conflicts' }, watch: { status: 'off' } }, ways: ['fix-conflicts'] },
  { id: 'checks-failing', on: ['done'], facts: { pr: { ...PR, problem: 'failing' }, watch: { status: 'off' } }, ways: ['watch'] },
  { id: 'sandbox-review', on: ['running', 'paused', 'done', 'error', 'stopped'], facts: { review: { sandbox: 'Docker', files: [FILE] } }, ways: ['details'] },
  { id: 'network', on: ['running'], facts: { network: { host: 'api.example', until: '10:00' } }, ways: [] },
];
const input = (status, ...reasons) => Object.assign({ status, level: 'advanced' }, ...reasons.map((r) => r.facts));

test('every reason to need a person gives its row and its way out, the most urgent one first', () => {
  for (const r of REASONS) for (const status of r.on) {
    const own = runNeeds(input(status, r)).find((n) => n.id === r.id);
    assert.ok(own, `${r.id} on a run that is ${status}`);
    if (status === r.on[0]) assert.deepEqual(own.actions.map((a) => a.id), r.ways, `${r.id} ${r.facts.pause?.reason || ''}`);
  }
  let pairs = 0;
  REASONS.forEach((a, i) => REASONS.slice(i + 1).forEach((b) => {
    const status = a.on.find((s) => b.on.includes(s));
    if (!status || a.id === b.id || Object.keys(a.facts).some((k) => k in b.facts)) return;
    pairs += 1;
    const ids = runNeeds(input(status, a, b)).map((n) => n.id);
    assert.ok(ids.includes(a.id) && ids.indexOf(a.id) < ids.indexOf(b.id), `${a.id} before ${b.id}, got ${ids}`);
  }));
  assert.ok(pairs > 20);
  const refused = { end: { why: 'node "clarify" has the tool Bash.' } };
  assert.equal(runNeeds({ status: 'error', ...refused })[0].text, 'The run failed: node "clarify" has the tool Bash.', 'a run refused at its start says why');
  assert.equal(runNeeds({ status: 'error', end: { ...refused.end, step: 'Plan' } })[0].text, 'Plan failed.');
  assert.deepEqual(runNeeds(input('done')), []);
  assert.deepEqual(runNeeds(input('done', REASONS[0])), [], 'an ended run asks nothing any more');
});
