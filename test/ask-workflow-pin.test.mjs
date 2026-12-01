// test/ask-workflow-pin.test.mjs — the chat's workflow pin: the pure rules (src/shared/workflow-pin.mjs) and the
// server helpers that read the pin from the thread row and the workflow store (src/core/ask/workflow-pin.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { pinIdShape, savedWorkflowIds, pinDecision, pinMenuRows, pinLabel, PIN_ERRORS } from '../src/shared/workflow-pin.mjs';
import { isPinnableWorkflowId, resolveWorkflowPin, threadWorkflowPin } from '../src/core/ask/workflow-pin.mjs';
import { createThread, updateThread, appendMessage } from '../src/core/ask/store.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createDesign, updateDesign } from '../src/core/design/store.mjs';

useTempHome(after);

const PIN = { id: 'wf_mine', name: 'Mine' };
const savedBlock = (type, workflowId, state = 'saved') => ({ kind: 'card', id: 'card_0000ab01', state, workflowId, card: { type } });
const GRAPH = {
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 240, y: 0, config: {} },
  ],
  wires: [],
};

test('pinIdShape: null clears, a safe id passes at any length, everything else is invalid', () => {
  assert.equal(pinIdShape(null), null);
  assert.equal(pinIdShape('wf_default'), 'wf_default');
  const long = `wf_${'a'.repeat(197)}`;
  assert.equal(pinIdShape(long), long, 'no length cap: saved ids are slugs of the name');
  for (const bad of ['', ' ', 'wf mine', 'wf/mine', '../x', 'wf_ä', undefined, 7, true, {}, []]) assert.equal(pinIdShape(bad), undefined, JSON.stringify(bad));
});

test('savedWorkflowIds: saved workflow and workflow-build cards, id on the block, each once', () => {
  const messages = [
    { role: 'assistant', blocks: [savedBlock('workflow', 'wf_a'), { kind: 'text', text: 'x' }] },
    { role: 'assistant', blocks: [savedBlock('workflow-build', 'wf_b'), savedBlock('workflow', 'wf_a')] },
    { role: 'assistant', blocks: [savedBlock('run', 'wf_run'), savedBlock('workflow', 'wf_open', 'proposed')] },
    { role: 'assistant', blocks: [{ kind: 'card', state: 'saved', card: { type: 'workflow', workflowId: 'wf_on_card' } }, savedBlock('workflow', 7)] },
    { role: 'user', blocks: null }, { role: 'user', blocks: 'nope' }, null, 'row', { blocks: [null, 3, { kind: 'card', state: 'saved' }] },
  ];
  assert.deepEqual(savedWorkflowIds(messages), ['wf_a', 'wf_b']);
  for (const v of [null, undefined, 'x', {}]) assert.deepEqual(savedWorkflowIds(v), []);
});

test('pinDecision: one case per row of the rule, top to bottom', async () => {
  const base = { pinId: 'wf_mine', requested: '', shaped: false, defrag: false, exempt: [] };
  await checkRows([
    { name: 'no pin', run: () => assert.deepEqual(pinDecision({ ...base, pinId: null, requested: 'wf_other' }), { apply: false }) },
    { name: 'shape given, nothing requested', run: () => assert.deepEqual(pinDecision({ ...base, shaped: true }), { apply: false }) },
    { name: 'a Shaper id requested', run: () => assert.deepEqual(pinDecision({ ...base, requested: 'wf_shape', shaped: true }), { apply: false }) },
    { name: 'defrag', run: () => assert.deepEqual(pinDecision({ ...base, requested: 'wf_memory_defrag', defrag: true }), { apply: false }) },
    { name: 'saved from a card of this thread', run: () => assert.deepEqual(pinDecision({ ...base, requested: 'wf_new', exempt: ['wf_new'] }), { apply: false }) },
    { name: 'nothing requested fills the pin', run: () => assert.deepEqual(pinDecision(base), { apply: true, fill: true }) },
    { name: 'an empty request is never exempt', run: () => assert.deepEqual(pinDecision({ ...base, exempt: [''] }), { apply: true, fill: true }) },
    { name: 'the pin itself requested', run: () => assert.deepEqual(pinDecision({ ...base, requested: 'wf_mine' }), { apply: true, fill: false }) },
    { name: 'the exempt list is checked before the pin itself', run: () => assert.deepEqual(pinDecision({ ...base, requested: 'wf_mine', exempt: ['wf_mine'] }), { apply: false }) },
    { name: 'another id', run: () => assert.deepEqual(pinDecision({ ...base, requested: 'wf_default' }), { apply: true, mismatch: true }) },
    { name: 'exempt may be absent', run: () => assert.deepEqual(pinDecision({ pinId: 'wf_mine', requested: 'wf_default' }), { apply: true, mismatch: true }) },
  ]);
});

test('PIN_ERRORS: the three texts name the pin and the way out', () => {
  assert.equal(PIN_ERRORS.mismatch(PIN, 'wf_default'),
    'this chat is pinned to the workflow "Mine" (wf_mine): call propose_run with workflowId "wf_mine" or leave workflowId out. To run "wf_default" instead, the user must change or clear the workflow pill in the composer');
  assert.equal(PIN_ERRORS.preset(PIN, 'Nightly', 'wf_default'),
    'the run preset "Nightly" uses the workflow "wf_default", but this chat is pinned to "Mine" (wf_mine). Tell the user to change or clear the workflow pill, or to use another preset');
  assert.equal(PIN_ERRORS.unusable(PIN, 'its graph is broken'),
    'the workflow pinned to this chat, "Mine" (wf_mine), cannot be used for this run: its graph is broken. Tell the user to change or clear the workflow pill in the composer');
  assert.ok(Object.isFrozen(PIN_ERRORS));
});

test('pinMenuRows: caption, Any workflow, divider, Auto, the pinnable rows in served order, a missing row last', async () => {
  const workflows = [
    { id: 'wf_default', name: 'Default', pinnable: true },
    { id: 'wf_lean_build', name: 'Lean', pinnable: true },
    { id: 'wf_memory_defrag', name: 'Memory defragment', pinnable: false },
    { id: 'wf_shape', name: 'Shaper' },
    { id: 'wf_mine', name: 'Mine', pinnable: true },
    { id: 'wf_bare', pinnable: true },
    null,
  ];
  const labelOf = (w) => (w.id === 'wf_mine' ? 'Mine (yours)' : '');
  const items = (rows) => rows.filter((r) => r.kind === 'item');
  await checkRows([
    { name: 'unpinned', run: () => {
      const rows = pinMenuRows(workflows, null, labelOf);
      assert.deepEqual(rows.map((r) => r.kind), ['caption', 'item', 'divider', 'item', 'item', 'item', 'item', 'item']);
      assert.equal(rows[0].text, 'Workflow for this chat');
      assert.deepEqual(items(rows).map((r) => [r.id, r.label, r.checked]), [
        [null, 'Any workflow', true],
        ['wf_auto', 'Auto: picks the workflow when the run starts', false],
        ['wf_default', 'Default', false],
        ['wf_lean_build', 'Lean', false],
        ['wf_mine', 'Mine (yours)', false],
        ['wf_bare', 'wf_bare', false],
      ]);
      assert.ok(items(rows).every((r) => !r.disabled));
      assert.deepEqual(items(rows).map((r) => r.name), [null, 'Auto', 'Default', 'Lean', 'Mine', 'wf_bare'], 'the name the pill shows after a pick');
    } },
    { name: 'pinned to a listed workflow', run: () => {
      assert.deepEqual(items(pinMenuRows(workflows, 'wf_mine', labelOf)).filter((r) => r.checked).map((r) => r.id), ['wf_mine']);
    } },
    { name: 'pinned to Auto', run: () => {
      assert.deepEqual(items(pinMenuRows(workflows, 'wf_auto', labelOf)).filter((r) => r.checked).map((r) => r.id), ['wf_auto']);
    } },
    { name: 'a pin no row carries: a last, disabled, checked row', run: () => {
      const rows = items(pinMenuRows(workflows, 'wf_gone', labelOf));
      assert.deepEqual(rows.filter((r) => r.checked), [{ kind: 'item', id: 'wf_gone', name: 'wf_gone', label: 'wf_gone (missing)', checked: true, disabled: true, missing: true }]);
      assert.equal(rows[rows.length - 1].id, 'wf_gone');
    } },
    { name: 'a pin on an unpinnable listed row is missing too', run: () => {
      const rows = items(pinMenuRows(workflows, 'wf_memory_defrag', labelOf));
      assert.equal(rows[rows.length - 1].label, 'wf_memory_defrag (missing)');
    } },
    { name: 'no list: Any workflow and Auto only', run: () => {
      for (const v of [[], null, undefined]) assert.deepEqual(items(pinMenuRows(v, null)).map((r) => r.id), [null, 'wf_auto']);
    } },
  ]);
});

test('pinLabel: none / ok / missing', () => {
  for (const v of [null, undefined, {}, { id: null, name: 'x', missing: false }, { id: '' }]) assert.deepEqual(pinLabel(v), { text: 'Any workflow', state: 'none' });
  assert.deepEqual(pinLabel({ id: 'wf_mine', name: 'Mine', missing: false }), { text: 'Mine', state: 'ok' });
  assert.deepEqual(pinLabel({ id: 'wf_mine', name: null, missing: false }), { text: 'wf_mine', state: 'ok' });
  assert.deepEqual(pinLabel({ id: 'wf_gone', name: null, missing: true }), { text: 'Missing workflow', state: 'missing' });
});

test('isPinnableWorkflowId: Auto, Default, Lean and saved ids; never defrag, the Shaper family, the scan or pr-fix', () => {
  for (const id of ['wf_auto', 'wf_default', 'wf_lean_build', 'wf_mine', 'wf_My-Flow_2']) assert.equal(isPinnableWorkflowId(id), true, id);
  for (const id of ['wf_memory_defrag', 'wf_shape', 'wf_shape_ux', 'wf_workspace_scan', 'wf_pr_fix', '', 'wf mine', '__proto__', 'constructor', null, undefined, 7]) {
    assert.equal(isPinnableWorkflowId(id), false, String(id));
  }
});

test('resolveWorkflowPin: the name from the store; any refusal or an unpinnable id is missing; never throws', async () => {
  const mine = await writeGraphWorkflow({ id: 'wf_pin-mine', name: 'Pin mine', domain: 'general', ...GRAPH });
  const throwing = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  await checkRows([
    { name: 'no pin', run: async () => { for (const v of [null, undefined, '']) assert.equal(await resolveWorkflowPin(v), null); } },
    { name: 'a saved workflow', run: async () => assert.deepEqual(await resolveWorkflowPin(mine.id), { id: mine.id, name: 'Pin mine', missing: false }) },
    { name: 'Default', run: async () => assert.equal((await resolveWorkflowPin('wf_default')).missing, false) },
    { name: 'Auto', run: async () => assert.deepEqual(await resolveWorkflowPin('wf_auto'), { id: 'wf_auto', name: 'Auto', missing: false }) },
    { name: 'resolveWorkflowPin marks a deleted workflow missing', run: async () => assert.deepEqual(await resolveWorkflowPin('wf_never-saved'), { id: 'wf_never-saved', name: null, missing: true }) },
    { name: 'each refusal code', run: async () => {
      for (const code of ['NOT_FOUND', 'ARCHIVED', 'PLUGIN_DISABLED', 'INVALID_GRAPH']) {
        assert.deepEqual(await resolveWorkflowPin('wf_x', { assertRunnable: throwing(code) }), { id: 'wf_x', name: null, missing: true }, code);
      }
    } },
    { name: 'the graph is not checked', run: async () => {
      const seen = [];
      await resolveWorkflowPin('wf_x', { assertRunnable: async (id, opts) => { seen.push([id, opts]); return { id, name: 'X' }; } });
      assert.deepEqual(seen, [['wf_x', { checkGraph: false }]]);
    } },
    { name: 'an unpinnable id never reaches the store', run: async () => {
      let calls = 0;
      const assertRunnable = async (id) => { calls += 1; return { id, name: 'x' }; };
      for (const id of ['wf_memory_defrag', 'wf_shape', 'wf_workspace_scan', 'bad id']) {
        assert.deepEqual(await resolveWorkflowPin(id, { assertRunnable }), { id, name: null, missing: true });
      }
      assert.equal(calls, 0);
    } },
    { name: 'a reader that throws a non-error', run: async () => {
      assert.deepEqual(await resolveWorkflowPin('wf_x', { assertRunnable: () => { throw 'boom'; } }), { id: 'wf_x', name: null, missing: true });
    } },
  ]);
});

test('threadWorkflowPin: a fresh read of the row; null without a usable pin; exempt ids from this thread\'s saved cards', async () => {
  await checkRows([
    { name: 'follows the row between calls', run: () => {
      const t = createThread();
      assert.equal(threadWorkflowPin(t.id), null);
      updateThread(t.id, { workflowPin: 'wf_lean_build' });
      assert.deepEqual(threadWorkflowPin(t.id), { id: 'wf_lean_build', exempt: [] });
      updateThread(t.id, { workflowPin: null });
      assert.equal(threadWorkflowPin(t.id), null);
    } },
    { name: 'exempt ids', run: () => {
      const t = createThread();
      updateThread(t.id, { workflowPin: 'wf_default' });
      appendMessage(t.id, { role: 'assistant', blocks: [savedBlock('workflow', 'wf_fresh'), savedBlock('workflow-build', 'wf_built')] });
      assert.deepEqual(threadWorkflowPin(t.id), { id: 'wf_default', exempt: ['wf_fresh', 'wf_built'] });
    } },
    { name: 'an unknown thread, an unpinnable id, a composer thread', run: () => {
      assert.equal(threadWorkflowPin('ask_0000dead'), null);
      const bad = createThread();
      updateThread(bad.id, { workflowPin: 'wf_memory_defrag' });
      assert.equal(threadWorkflowPin(bad.id), null);
      const composer = createThread({ mode: 'composer' });
      updateThread(composer.id, { workflowPin: 'wf_default' });
      assert.equal(threadWorkflowPin(composer.id), null);
    } },
    { name: 'a pinned chat that gains a design has no pin (a Design chat shows no pill)', run: () => {
      const t = createThread();
      updateThread(t.id, { workflowPin: 'wf_lean_build' });
      assert.deepEqual(threadWorkflowPin(t.id), { id: 'wf_lean_build', exempt: [] });
      const d = createDesign({ kind: 'web', title: 'Pinned first' }, { by: null });
      updateDesign(d.id, { threadId: t.id });
      assert.equal(threadWorkflowPin(t.id), null);
      assert.equal(threadWorkflowPin('t', { getThread: () => ({ id: 't', workflowPin: 'wf_default' }), listMessages: () => [], designOf: () => 'dsn_1' }), null);
      assert.equal(threadWorkflowPin('t', { getThread: () => ({ id: 't', workflowPin: 'wf_default' }), listMessages: () => [], designOf: () => { throw new Error('db'); } }), null);
    } },
    { name: 'the messages are read only when a pin exists; a throwing store is no pin', run: () => {
      let reads = 0;
      const listMessages = () => { reads += 1; return []; };
      assert.equal(threadWorkflowPin('t', { getThread: () => ({ id: 't', workflowPin: null }), listMessages }), null);
      assert.equal(reads, 0);
      assert.deepEqual(threadWorkflowPin('t', { getThread: () => ({ id: 't', workflowPin: 'wf_default' }), listMessages }), { id: 'wf_default', exempt: [] });
      assert.equal(reads, 1);
      assert.equal(threadWorkflowPin('t', { getThread: () => { throw new Error('db'); }, listMessages }), null);
      assert.equal(threadWorkflowPin('t', { getThread: () => ({ id: 't', workflowPin: 'wf_default' }), listMessages: () => { throw new Error('db'); } }), null);
    } },
  ]);
});
