import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createBranches, PREVIOUS_BRANCH } from '../ui/public/new-run/branches.mjs';
import { createGuardrailPicker } from '../ui/public/new-run/guardrail-picker.mjs';
import { createRunTags } from '../ui/public/new-run/run-tags.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const values = (select) => [...select.options].map((o) => o.value);
const held = (answer) => { let go; const gate = new Promise((r) => { go = r; }); return { say: async () => { await gate; return answer; }, go: () => go() }; };

function branchRig(form = {}) {
  page.body('<select id="b"></select>');
  const state = { runTarget: 'project', sync: {} };
  const parts = page.deps({ pendingSchedule: null, formWorkMode: () => '', effectiveBase: () => 'main', selectedProjectPath: () => '/one', ...form });
  const branches = createBranches({ host: { sourceBranch: $('#b') }, deps: { state }, form: parts.deps });
  return { branches, state, form: parts.deps, select: $('#b') };
}

test('the branches of the project shown before never replace the ones of the project shown now', async () => {
  const { branches, select } = branchRig();
  const slow = held({ current: 'old', branches: ['old'] });
  page.answers['GET /api/branches'] = ({ url }) => (url.includes('%2Fone') ? slow.say() : { current: 'main', branches: ['main', 'next'] });
  const first = branches.refreshBranches('/one');
  await branches.refreshBranches('/two');
  select.value = 'next';
  slow.go();
  await first; await page.settle();
  assert.deepEqual([values(select), select.value], [['', 'main', 'next'], 'next']);
});

test('a branch list that cannot be read says so and still lets the run start from the current branch', async () => {
  const { branches, select } = branchRig();
  page.answers['GET /api/branches'] = LOST;
  await branches.refreshBranches('/one');
  assert.deepEqual([values(select), select.value, select.options[0].textContent], [[''], '', 'current branch (auto, branch list unavailable)']);
});

test('the branch of the run before is offered as soon as the schedule names one, and goes with it', async () => {
  const { branches, select, form } = branchRig();
  page.answers['GET /api/branches'] = { current: 'main', branches: ['main', 'next'] };
  await branches.refreshBranches('/one'); await page.settle();
  form.pendingSchedule = { after: { id: 'run-1' } };
  branches.syncPreviousBranchEverywhere();
  assert.deepEqual([select.value, values(select)[0]], [PREVIOUS_BRANCH, PREVIOUS_BRANCH]);
  form.pendingSchedule = null;
  branches.syncPreviousBranchEverywhere();
  assert.deepEqual([select.value, values(select)], ['main', ['', 'main', 'next']]);
});

test('a wanted branch holds from before its list is here until after the fresh one, and says so when neither has it', async () => {
  const { branches, select } = branchRig();
  const slow = held({ current: 'main', branches: ['main', 'next'] });
  const remote = held({ current: 'main', branches: ['main', 'next'], remote: { name: 'origin', branches: ['main', 'release'] } });
  page.answers['GET /api/branches'] = ({ url }) => (url.includes('fresh=1') ? remote : slow).say();
  const listed = branches.refreshBranches('/one');
  const shown = () => [select.value, select.selectedOptions[0].textContent];
  branches.wantBranches({ branch: 'release' });
  assert.deepEqual(shown(), ['release', 'release']);
  slow.go(); await listed;
  assert.deepEqual(shown(), ['release', 'release (not found)'], 'not in the list as the repository has it');
  remote.go(); await page.settle();
  assert.deepEqual(shown(), ['release', 'release (on origin)'], 'the remote has it');
  assert.equal(values(select).filter((v) => v === 'release').length, 1);
});

test('a wanted branch outlives a list that cannot be read, and ends with the pick of a person', async () => {
  const { branches, select } = branchRig();
  page.answers['GET /api/branches'] = LOST;
  branches.wantBranches({ branch: 'next' });
  await branches.refreshBranches('/one');
  assert.deepEqual([select.value, select.selectedOptions[0].textContent], ['next', 'next'], 'nobody knows whether it is there');
  page.answers['GET /api/branches'] = { current: 'main', branches: ['main', 'next'] };
  branches.wireBranches();
  select.value = ''; select.dispatchEvent(new page.window.Event('change'));
  await branches.refreshBranches('/one');
  assert.equal(select.value, 'main', 'the list is read again: the current branch, as without a fill');
});

test('while the list loads after a change of project, the run still starts from the run before it', async () => {
  const { branches, select } = branchRig({ pendingSchedule: { after: { id: 'run-1' } } });
  const slow = held({ current: 'main', branches: ['main'] });
  page.answers['GET /api/branches'] = slow.say;
  const listed = branches.refreshBranches('/one');
  assert.equal(select.value, PREVIOUS_BRANCH);
  slow.go(); await listed;
  assert.equal(select.value, PREVIOUS_BRANCH);
});

test('a fresh list that brings a branch of the remote leaves the branch of the run before picked', async () => {
  const { branches, select } = branchRig({ pendingSchedule: { after: { id: 'run-1' } } });
  const list = { current: 'main', branches: ['main'] };
  page.answers['GET /api/branches'] = ({ url }) => (url.includes('fresh=1') ? { ...list, remote: { name: 'origin', branches: ['main', 'release'] } } : list);
  await branches.refreshBranches('/one'); await page.settle();
  assert.deepEqual([select.value, values(select)], [PREVIOUS_BRANCH, [PREVIOUS_BRANCH, '', 'main', 'release']]);
});

test('a run to wait for, picked after a card asked for a branch: a late list does not bring that branch back', async () => {
  const { branches, select, form } = branchRig();
  const slow = held({ current: 'main', branches: ['main', 'next'] });
  page.answers['GET /api/branches'] = slow.say;
  const listed = branches.refreshBranches('/one');
  branches.wantBranches({ branch: 'next' });
  form.pendingSchedule = { after: { id: 'run-1' } };
  branches.syncPreviousBranchEverywhere();
  slow.go(); await listed; await page.settle();
  assert.equal(select.value, PREVIOUS_BRANCH);
});

function guardrailRig(activeSetup = () => null) {
  page.body('<select id="g"></select>');
  const state = { runTarget: 'project', guardrailSets: [], guardrailsId: '', guardrailsDefault: 'normal' };
  const picker = createGuardrailPicker({ host: { guardrailsSelect: $('#g') }, deps: { state, activeSetup }, form: page.deps().deps });
  return { picker, state, select: $('#g') };
}
const SETS = { guardrails: ['permissive', 'normal', 'strict'].map((id) => ({ id, name: id, settings: null })) };

test('of two reads of the guardrail sets the later one picks the set, whichever answers last', async () => {
  const { picker, state, select } = guardrailRig();
  const slow = held(SETS);
  page.answers['GET /api/guardrails'] = slow.say;
  const older = picker.loadGuardrailsInto('permissive');
  page.answers['GET /api/guardrails'] = SETS;
  await picker.loadGuardrailsInto('strict');
  slow.go(); await older;
  assert.deepEqual([state.guardrailsId, select.value], ['strict', 'strict']);
});

test('a guardrail set that is gone stays picked as missing while a preset names it', async () => {
  const { picker, state, select } = guardrailRig(() => ({ setup: { guardrailsId: 'gone-1' } }));
  page.answers['GET /api/guardrails'] = SETS;
  await picker.loadGuardrailsInto('gone-1');
  assert.deepEqual([state.guardrailsId, select.value, select.selectedOptions[0].textContent], ['gone-1', 'gone-1', '(missing) gone-1']);
});

test('the tag slots follow the last chosen project and hold Start back while a needed one is empty', async () => {
  page.body('<div id="runTagsField"></div><div id="runTagDimsField" hidden></div><p id="runTagDimsWarn" hidden></p>');
  const state = { runTarget: 'project', projectDir: '/one' };
  const { deps: form, names } = page.deps();
  const tags = createRunTags({ deps: { state }, form });
  tags.wireRunTags();
  const slow = held({ dims: [{ key: 'team', label: 'Team', values: ['web'], required: true }], enforce: true });
  page.answers['GET /api/tag-dimensions'] = ({ url }) => (url.includes('%2Fone') ? slow.say() : { dims: [{ key: 'area', label: 'Area', values: ['ui', 'api'], required: true }], enforce: true, prefill: [] });
  const first = tags.refreshRunTagDims();
  state.projectDir = '/two';
  await tags.refreshRunTagDims();
  slow.go(); await first;
  assert.deepEqual(state.tagDims.dims.map((d) => d.key), ['area'], 'the late answer of the first project is dropped');
  assert.equal($('#runTagDimsField').hidden, false);
  assert.match(tags.runTagGate(), /area/i);
  assert.equal($('#runTagDimsWarn').textContent, tags.runTagGate());
  assert.ok(names().includes('applyBudgetToNewView'), 'Start is painted again');
  state.projectDir = '';
  await tags.refreshRunTagDims();
  assert.deepEqual([tags.runTagGate(), $('#runTagDimsField').hidden, tags.runTagDims.get()], [null, true, []], 'no project: no slots, and nothing asked');
  assert.equal(page.calls.length, 2);
});
