import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const orch = (claude = {}) => createOrchestrator({ projectDir: '/tmp/gate-proj', guardrailsId: 'permissive', claude: { mock: true, ...claude } });
const withNodes = (o, nodes) => { o.resolved = { nodeCtx: nodes }; return o; };
const writer = (extra = {}) => ({ n1: { kind: 'agent', key: 'prReviewCore', meta: { writes: 'outputs' }, tools: [], ...extra } });

let prevMock;
beforeEach(() => { prevMock = process.env.WORCA_MOCK; delete process.env.WORCA_MOCK; });
afterEach(() => { if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock; });

test('start: another engine is refused, even with --allow-unguarded-engine', () => {
  for (const allowUnguardedEngine of [false, true]) {
    assert.throws(() => withNodes(orch({ engine: 'codex', allowUnguardedEngine }), writer())._engineGate(),
      /^Error: engine codex.*: node "prReviewCore" may write only its own output files, a guard only Claude Code can hold/);
  }
});

test('start: any off-list tool is refused, with or without Confined; a node without the key is not', () => {
  assert.throws(() => withNodes(orch({}), writer({ tools: ['Bash'] }))._engineGate(), /^Error: engine claude.*: node "prReviewCore" .*keeps the tool Bash/);
  assert.throws(() => withNodes(orch({}), writer({ tools: ['Monitor'] }))._engineGate(), /keeps the tool Monitor/);
  assert.doesNotThrow(() => withNodes(orch({}), writer())._engineGate());
  const confined = withNodes(orch({}), writer({ tools: ['Bash'] }));
  confined.guardrails = { confineReads: true };
  assert.throws(() => confined._engineGate(), /node "prReviewCore" has the tool Bash/);
  assert.doesNotThrow(() => withNodes(orch({}), { n1: { kind: 'agent', key: 'planner', tools: ['Bash'] } })._engineGate());
});

test('start: fan-out passes on permissive', () => {
  assert.doesNotThrow(() => withNodes(orch({}), writer({ fanOut: true }))._engineGate());
});

test('start: mixed engines and a project rule that denies Bash: the gate refuses with the spawn\'s sentence', async () => {
  const { applyOutputsGuard, writesOutputsToolMessage } = await import('../src/core/graph/agent-lockdown.mjs');
  const o = withNodes(orch({}), { ...writer({ tools: ['Bash'] }), n2: { kind: 'agent', key: 'planner', engine: 'codex' } });
  o._engineProjectRules = { deny: ['Bash'] };
  o.guardrailPermissionRules = { deny: ['Bash'] };
  const sentence = writesOutputsToolMessage('prReviewCore', 'Bash');
  assert.throws(() => o._engineGate(), (e) => e.message.includes(sentence));
  const node = { key: 'prReviewCore', tools: ['Bash'] };
  assert.throws(() => applyOutputsGuard({ permissionRules: o._spawnPermissionRules('claude') }, { meta: { key: 'prReviewCore', writes: 'outputs' }, node }), (e) => e.message === sentence);
  const clean = withNodes(orch({}), writer({ tools: [] }));
  assert.doesNotThrow(() => clean._engineGate());
});

test('after Auto decides its topology: an off-list tool or another engine on a writes node is refused', async () => {
  const { decidedNodesGate } = await import('../src/core/run-engine-gate.mjs');
  assert.throws(() => decidedNodesGate(withNodes(orch({}), writer({ tools: ['Monitor'] }))), /keeps the tool Monitor/);
  assert.throws(() => decidedNodesGate(withNodes(orch({ engine: 'codex' }), writer())), /may write only its own output files/);
  assert.doesNotThrow(() => decidedNodesGate(withNodes(orch({}), writer())));
});

test('early 409: a writes node on codex is not overridable', async () => {
  const o = withNodes(orch({ engine: 'codex' }), writer());
  const r = await o._engineEarlyRefusal('permissive', async () => ({ engines: ['codex'], steps: { codex: ['x'] }, signInBlocked: null }));
  assert.equal(r?.overridable, false);
});

test('resume: the real sidecar hands writes over; codex is refused', async () => {
  const { fileURLToPath } = await import('node:url');
  const agentsDir = fileURLToPath(new URL('../plugins/pr-review/agents', import.meta.url));
  const o = createOrchestrator({ projectDir: '/tmp/gate-proj', guardrailsId: 'permissive', agentsDir, claude: { mock: true } });
  const cell = { id: 'n1', kind: 'agent', key: 'prReviewCore', label: 'Core', fanOut: true };
  const nodes = await o._engineGateNodes({ manifest: { graph: { nodes: [cell] } } });
  assert.equal(nodes[0].fanOut, true);
  assert.equal(nodes[0].meta.writes, 'outputs');
  const codex = { ...cell, engine: 'codex' };
  o._engineSetRules = async () => ({ id: 'permissive', rules: {}, projectRules: null });
  await assert.rejects(() => o._engineResumeGate({ guardrailsId: 'permissive', manifest: { graph: { nodes: [codex] } } }), /may write only its own output files/);
});

test('resume: a kept off-list tool is refused', async () => {
  const o = withNodes(orch({}), {});
  o._engineGateNodes = async () => [{ key: 'prReviewCore', meta: { writes: 'outputs' }, tools: ['Monitor'] }];
  await assert.rejects(() => o._engineResumeGate({ guardrailsId: 'permissive' }), /keeps the tool Monitor/);
});
