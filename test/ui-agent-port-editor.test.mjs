import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { checkRows } from './helpers/rows.mjs';
import { agentFormRead, createAgentForm } from '../ui/public/workflows/agent-form.mjs';

const page = usePage({ beforeEach, afterEach });

const MOCK_ROLES = ['clarify', 'planner-plan', 'reviewer', 'generic-producer', 'generic-verifier'];
const META = {
  metaVersion: 2, key: 'docsWriter', displayName: 'Docs Writer', description: 'writes docs',
  color: 'green', runnerType: 'verifier', order: 8, domain: 'coding', scope: 'workspace-only',
  icon: '<path d="M0 0"/>', verdict: { filename: 'docs-review-cycle{cycle}.json' },
  fanOut: true, asksQuestions: false, questionsLocked: false, questionsDefault: false,
  wantsRequest: true, workspaceFanOut: true, workspaceStrategy: 'review',
  workspaceVariantOf: 'reviewer', requiresSkills: ['mock-skill'], promptHints: 'be terse',
  mockRole: 'generic-verifier', sideEffect: 'memory', placeable: false,
  futureField: { keep: 'me' },
  inputs: [
    { id: 'plan', type: 'md', required: true, as: 'file', label: 'The plan' },
    { id: 'fix', type: 'md', loop: true, required: false, as: 'fix-review', directive: '## Fix it\n\n{path}' },
  ],
  outputs: [
    { id: 'review', type: 'md', when: 'blocking', filename: '{base}-docs-review.md', store: 'project', artifactKind: 'docs' },
    { id: 'pass', type: 'void', when: 'clean' },
  ],
};

function boot() {
  const { deps } = page.deps({ agents: { list: [], mockWriterRoles: MOCK_ROLES } });
  const host = page.document.createElement('div');
  host.className = 'agent-form';
  page.document.body.appendChild(host);
  return { window: page.window, host, api: { agentFormRender: createAgentForm({ deps }).agentFormRender, agentFormRead } };
}
const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));
const change = (window, node) => node.dispatchEvent(new window.Event('change', { bubbles: true }));
const input = (window, node) => node.dispatchEvent(new window.Event('input', { bubbles: true }));

test('render → read round-trips a v2 sidecar byte-for-byte (extras included)', async () => {
  const { window, host, api } = boot();
  api.agentFormRender(host, META, { markdown: '# body\n', mockWriterRoles: MOCK_ROLES, registryKeys: ['reviewer', 'planner'] });
  const { meta, markdown } = api.agentFormRead(host);
  assert.equal(markdown, '# body\n');
  assert.deepEqual(meta, META, 'every surfaced field AND every unsurfaced key survives the round trip');
  void window;
});

test('render → read: the fields the REGISTRY computes never leave the form', async () => {
  const { host, api } = boot();
  const REGISTRY_META = { ...META,
    origin: 'user', agentPath: '/tmp/x/docsWriter.md', agentFile: 'docsWriter.md',
    portSummary: 'Reads plan, fix; produces review.' };
  api.agentFormRender(host, REGISTRY_META, { markdown: '# body\n', mockWriterRoles: MOCK_ROLES });
  const { meta } = api.agentFormRead(host);
  assert.deepEqual(meta, META, 'exactly the v2 sidecar comes back — no more, no less');
  for (const k of ['origin', 'agentPath', 'agentFile', 'portSummary']) {
    assert.equal(k in meta, false, `${k} must never be authored back into a sidecar`);
  }
  assert.equal(meta.outputs[0].artifactKind, 'docs', 'an unsurfaced PORT key still rides through');
  assert.equal(meta.inputs[0].label, 'The plan');
});

test('optional capabilities are ABSENT when off, never false', async () => {
  const { window, host, api } = boot();
  api.agentFormRender(host, { metaVersion: 2, key: 'plain', displayName: 'Plain', runnerType: 'producer', order: 99,
    inputs: [{ id: 'task', type: 'md', required: true, as: 'file' }],
    outputs: [{ id: 'notes', type: 'md', when: 'always', filename: 'notes.md', store: 'run' }] },
  { mockWriterRoles: MOCK_ROLES });
  const { meta } = api.agentFormRead(host);
  for (const k of ['verdict', 'sideEffect', 'mockRole', 'wantsRequest', 'workspaceFanOut',
    'workspaceStrategy', 'workspaceVariantOf', 'placeable', 'scope', 'domain', 'icon', 'iconImage',
    'promptHints', 'requiresSkills']) {
    assert.equal(k in meta, false, `${k} must be absent, not falsy`);
  }
  for (const k of ['description', 'fanOut', 'asksQuestions', 'questionsLocked', 'questionsDefault']) {
    assert.equal(k in meta, true, `${k} must be emitted on every save so it can be turned OFF`);
  }
  assert.equal(meta.metaVersion, 2);
  host.querySelector('.agent-f-order').value = '';
  change(window, host.querySelector('.agent-f-order'));
  assert.equal('order' in api.agentFormRead(host).meta, false, 'a blank Order is absent, not 0');
  void window;
});

test('add / remove / reorder ports, and the add button dies at 8 per side', async () => {
  const { window, host, api } = boot();
  api.agentFormRender(host, META, { mockWriterRoles: MOCK_ROLES });
  const rows = () => [...host.querySelectorAll('.agent-ports-in .port-row .pf-id')].map((i) => i.value);
  assert.deepEqual(rows(), ['plan', 'fix']);
  click(window, host.querySelector('.agent-ports-in .pf-add-in'));
  assert.equal(rows().length, 3, 'a blank row is appended');
  assert.equal(host.querySelector('.agent-ports-in .pf-count').textContent, '(3/8)');
  click(window, host.querySelectorAll('.agent-ports-in .port-row')[1].querySelector('.pf-up'));
  assert.deepEqual(rows(), ['fix', 'plan', '']);
  click(window, host.querySelectorAll('.agent-ports-in .port-row')[1].querySelector('.pf-remove'));
  assert.deepEqual(rows(), ['fix', '']);
  assert.deepEqual(api.agentFormRead(host).meta.inputs.map((p) => p.id), ['fix', ''],
    'read-back follows the DOM order');
  click(window, host.querySelector('.agent-ports-in .port-row .pf-up'));
  assert.deepEqual(rows(), ['fix', '']);
  for (let i = rows().length; i < 8; i += 1) click(window, host.querySelector('.pf-add-in'));
  assert.equal(rows().length, 8);
  assert.equal(host.querySelector('.pf-add-in').disabled, true, 'MAX_PORTS_PER_SIDE is 8');
  click(window, host.querySelector('.pf-add-in'));
  assert.equal(rows().length, 8, 'a disabled add button adds nothing');
});

test('port-type rules: loop forces required off, void hides filename/store, and a void input is authorable via the blank `as` option', async () => {
  const { window, host, api } = boot();
  await checkRows([
    { name: 'loop forces required off, expands is json-only, and void hides filename/store', run: async () => {
      api.agentFormRender(host, META, { mockWriterRoles: MOCK_ROLES });
      const plan = host.querySelectorAll('.agent-ports-in .port-row')[0];
      assert.equal(plan.querySelector('.pf-required').disabled, false);
      plan.querySelector('.pf-loop').checked = true;
      change(window, plan.querySelector('.pf-loop'));
      assert.equal(plan.querySelector('.pf-required').checked, false);
      assert.equal(plan.querySelector('.pf-required').disabled, true);
      assert.equal(api.agentFormRead(host).meta.inputs[0].required, false);

      const review = host.querySelectorAll('.agent-ports-out .port-row')[0];
      assert.equal(review.querySelector('.pf-f-filename').hidden, false);
      review.querySelector('.pf-type').value = 'void';
      change(window, review.querySelector('.pf-type'));
      assert.equal(review.querySelector('.pf-f-filename').hidden, true, 'a void port carries no filename');
      assert.equal(review.querySelector('.pf-f-store').hidden, true);
      const out0 = api.agentFormRead(host).meta.outputs[0];
      assert.equal(out0.filename, undefined, 'and never emits one');
      assert.equal(out0.store, undefined);
    } },
    { name: 'a void INPUT is authorable: the blank `as` option means "the store default"', run: async () => {
      api.agentFormRender(host, META, { mockWriterRoles: MOCK_ROLES });
      const hints = () => [...host.querySelectorAll('.pf-hint')].map((h) => h.textContent).join('\n');
      const plan = host.querySelectorAll('.agent-ports-in .port-row')[0];
      assert.deepEqual([...plan.querySelectorAll('.pf-as option')].map((o) => o.value),
        ['', 'file', 'answers', 'fix-review', 'worktree']);
      plan.querySelector('.pf-type').value = 'void';
      change(window, plan.querySelector('.pf-type'));
      assert.equal(api.agentFormRead(host).meta.inputs[0].as, 'file');
      assert.match(hints(), /inputs\.plan: as "file" requires a non-void port \(got void\)/);
      plan.querySelector('.pf-as').value = '';
      change(window, plan.querySelector('.pf-as'));
      assert.equal('as' in api.agentFormRead(host).meta.inputs[0], false);
      assert.doesNotMatch(hints(), /requires a non-void port/);
      plan.querySelector('.pf-as').value = 'worktree';
      change(window, plan.querySelector('.pf-as'));
      assert.equal(api.agentFormRead(host).meta.inputs[0].as, 'worktree');
      assert.doesNotMatch(hints(), /requires a/);
    } },
  ]);
});

test('hints mirror the store rules VERBATIM and appear/disappear live, without blocking', async () => {
  const { window, host, api } = boot();
  api.agentFormRender(host, META, { mockWriterRoles: MOCK_ROLES });
  const hints = () => [...host.querySelectorAll('.pf-hint')].map((h) => h.textContent).join('\n');
  const plan = host.querySelectorAll('.agent-ports-in .port-row')[0];
  plan.querySelector('.pf-id').value = 'await';
  input(window, plan.querySelector('.pf-id'));
  assert.match(hints(), /inputs: port id "await" is reserved; the engine synthesizes the await gate port on every agent node/);
  plan.querySelector('.pf-id').value = 'Plan Two';
  input(window, plan.querySelector('.pf-id'));
  assert.match(hints(), /inputs: bad port id "Plan Two"/);
  plan.querySelector('.pf-id').value = 'plan';
  input(window, plan.querySelector('.pf-id'));
  assert.doesNotMatch(hints(), /await|bad port id/);
  plan.querySelector('.pf-expands').checked = true;
  change(window, plan.querySelector('.pf-expands'));
  assert.match(hints(), /inputs\.plan: expands is only legal on json inputs/);
  plan.querySelector('.pf-expands').checked = false;
  change(window, plan.querySelector('.pf-expands'));
  plan.querySelector('.pf-as').value = 'answers';
  change(window, plan.querySelector('.pf-as'));
  assert.match(hints(), /inputs\.plan: as "answers" requires a json port \(got md\)/);
  plan.querySelector('.pf-as').value = 'file';
  change(window, plan.querySelector('.pf-as'));
  host.querySelector('.agent-f-verdict').value = '';
  change(window, host.querySelector('.agent-f-verdict'));
  assert.match(hints(), /runnerType "verifier" requires verdict: \{ filename \}/);
  assert.match(hints(), /outputs\.review: when "blocking" requires the agent to declare verdict: \{ filename \}/);
  host.querySelector('.agent-f-verdict').value = 'sub/v.json';
  change(window, host.querySelector('.agent-f-verdict'));
  assert.match(hints(), /verdict filename "sub\/v\.json" must be a plain basename/);
  host.querySelector('.agent-f-verdict').value = 'docs-review-cycle{cycle}.json';
  change(window, host.querySelector('.agent-f-verdict'));
  const rev = host.querySelectorAll('.agent-ports-out .port-row')[0];
  rev.querySelector('.pf-filename').value = 'sub/r.md';
  change(window, rev.querySelector('.pf-filename'));
  assert.match(hints(), /outputs\.review: filename "sub\/r\.md" must be a plain basename/);
  rev.querySelector('.pf-filename').value = 'r-{nope}.md';
  change(window, rev.querySelector('.pf-filename'));
  assert.match(hints(), /outputs\.review: filename "r-\{nope\}\.md" uses unknown token\(s\) \{nope\}/);
  rev.querySelector('.pf-filename').value = '{base}-docs-review.md';
  change(window, rev.querySelector('.pf-filename'));
  host.querySelector('.agent-f-scope').value = 'project';
  change(window, host.querySelector('.agent-f-scope'));
  assert.match(hints(), /workspaceVariantOf requires scope "workspace-only"/);
  host.querySelector('.agent-f-scope').value = 'workspace-only';
  change(window, host.querySelector('.agent-f-scope'));
  host.querySelector('.agent-f-runner').value = 'clarifier';
  change(window, host.querySelector('.agent-f-runner'));
  assert.match(hints(), /runnerType "clarifier" requires at least one json output port/);
  assert.equal(host.querySelector('.pf-add-in').disabled, false);
  assert.equal(host.querySelector('.pf-add-out').disabled, false);
  assert.equal(api.agentFormRead(host).meta.runnerType, 'clarifier');
});
