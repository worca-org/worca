// test/model-jobs-table.test.mjs — the one job → role table (src/shared/model-jobs.mjs MODEL_JOBS): SLOT_ROLES, the
// helper and Design job rows and Models › Jobs' "Covers: …" line are all derived from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_JOBS, HELPER_JOBS, DESIGN_JOBS, jobRow, jobRole, coversOf } from '../src/shared/model-jobs.mjs';
import { SLOT_ROLES, roleOfJob } from '../src/shared/model-roles.mjs';

test('SLOT_ROLES derived from MODEL_JOBS equals today\'s literal', () => {
  assert.deepEqual({ ...SLOT_ROLES }, {
    'nightMode.deciderModel': 'deep', designLead: 'deep',
    askModels: 'everyday', agentGenModel: 'everyday', requirementsInterview: 'everyday', autoWorkflowModel: 'everyday', designBuilder: 'everyday',
    titleModel: 'quick', namingModel: 'quick', commandSummaryModel: 'quick', prDescriptionModel: 'quick',
    memoryDefrag: 'quick', workspaceScan: 'everyday',
  });
  assert.ok(Object.isFrozen(SLOT_ROLES));
});

test('every HELPER_JOBS and DESIGN_JOBS row\'s role equals jobRole', () => {
  for (const [engine, jobs] of Object.entries(HELPER_JOBS)) {
    for (const j of jobs) assert.equal(j.role, jobRole(engine, j.key), `${engine}.${j.key}`);
  }
  for (const d of DESIGN_JOBS) assert.equal(d.role, jobRole('claude', d.key === 'lead' ? 'designLead' : 'designBuilder'), d.key);
  assert.equal(HELPER_JOBS.codex.find((j) => j.key === 'classifier').role, 'quick');
  assert.equal(HELPER_JOBS.claude.find((j) => j.key === 'classifier').role, 'everyday');
  assert.deepEqual(DESIGN_JOBS.map((d) => [d.key, d.role]), [['lead', 'deep'], ['builder', 'everyday']]);
});

test('every non-borrowed row with a slot and a helper row agrees with roleOfJob(engine, key)', () => {
  for (const [engine, jobs] of Object.entries(HELPER_JOBS)) {
    for (const j of jobs) {
      const row = MODEL_JOBS.find((r) => (r.helperKey ?? r.id) === j.key);
      assert.ok(row, `${engine}.${j.key} has a table row`);
      if (row.borrowed || !row.slot || row.slot === 'ask') continue;
      assert.equal(jobRole(engine, row.id), roleOfJob(engine, j.key), `${engine}.${j.key}`);
    }
  }
});

test('role-less rows carry a why; every row has engines', () => {
  for (const r of MODEL_JOBS) {
    assert.ok(['all', 'helpers', 'repoHelpers', 'claude', 'design', 'ask'].includes(r.engines), `${r.id} engines`);
    if (jobRole('claude', r.id) === null) assert.ok(typeof r.why === 'string' && r.why.length > 10, `${r.id} why`);
  }
  assert.deepEqual(MODEL_JOBS.filter((r) => r.role === null).map((r) => r.id), ['secondOpinion', 'subagentAlias']);
  assert.equal(jobRow('nope'), null);
  assert.equal(jobRow('title').slot, 'title');
});

test('coversOf(\'deep\',\'claude\') lists the judgement steps, Away mode\'s decider, Design lead and Workflow-test judge, in table order', () => {
  assert.deepEqual(coversOf('deep', 'claude'), [
    'the Plan, Plan review, Refine plan, Review implementation, Deck review and Bug Root Cause steps',
    "Away mode's decider", 'Design lead', 'Workflow-test judge',
  ]);
});

test('coversOf(\'everyday\',\'codex\') has Pinpoint and Agent generation (helper engines) but not the classifier; coversOf(\'quick\',\'codex\') has the classifier', () => {
  const everyday = coversOf('everyday', 'codex');
  assert.deepEqual(everyday, ['every other step', 'Chat', 'Pinpoint', 'Workspace scan', 'Agent generation', 'Design builders']);
  assert.ok(!everyday.includes('Auto workflow classifier'));
  assert.ok(coversOf('everyday', 'claude').includes('Auto workflow classifier'));
  assert.deepEqual(coversOf('quick', 'codex'), [
    "Chat's next-message suggestions", 'Titles', 'Auto workflow classifier', 'PR comment triage', 'PR description',
    'Run overview', 'Memory defragment', 'Run naming', 'Automation triage', 'Command summaries',
  ]);
});

test('coversOf(\'quick\',\'cursor\') holds only the all-engine rows', () => {
  assert.deepEqual(coversOf('quick', 'cursor'), [], 'no all-engine row is quick, and cursor has no Chat and no helpers');
  assert.deepEqual(coversOf('everyday', 'cursor'), ['every other step', 'Design builders']);
  assert.deepEqual(coversOf('quick', 'cursor', { ask: ['cursor'], design: [] }), ["Chat's next-message suggestions"], 'the lists are injectable');
  assert.deepEqual(coversOf(null, 'claude'), []);
});

test('the helper rows cover every Chat engine; the Away decider only the engines that read the repo', async () => {
  const model = await import('../src/shared/model-jobs.mjs');
  assert.equal('HELPER_ENGINE_NOTE' in model, false);
  const { CHAT_ENGINE_NAMES, ENGINES } = await import('../src/shared/engine-switch.mjs');
  for (const e of CHAT_ENGINE_NAMES) {
    assert.ok(coversOf('quick', e).includes('Titles'), `${e} covers Titles`);
    assert.equal(coversOf('deep', e).includes("Away mode's decider"), ENGINES[e].helpers === true, `${e} decider`);
  }
  assert.ok(!coversOf('quick', 'cursor').includes('Titles'));
  assert.ok(!coversOf('deep', 'cursor').includes("Away mode's decider"));
  assert.equal(jobRow('awayDecider').engines, 'repoHelpers');
});
