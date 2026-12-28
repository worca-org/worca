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

test('start: a kept shell is refused unless Confined holds it; a node without the key is not', () => {
  assert.throws(() => withNodes(orch({}), writer({ tools: ['Bash'] }))._engineGate(), /^Error: engine claude.*: node "prReviewCore" .*keeps the tool Bash/);
  assert.doesNotThrow(() => withNodes(orch({}), writer())._engineGate());
  assert.throws(() => withNodes(orch({}), writer({ fanOut: true }))._engineGate(), /its sub-agents keep the tool Bash/);
  const confined = withNodes(orch({}), writer({ fanOut: true }));
  confined.guardrails = { confineReads: true };
  assert.doesNotThrow(() => confined._engineGate());
  assert.doesNotThrow(() => withNodes(orch({}), { n1: { kind: 'agent', key: 'planner', tools: ['Bash'] } })._engineGate());
});

test('early 409: a writes node on codex is not overridable', async () => {
  const o = withNodes(orch({ engine: 'codex' }), writer());
  const r = await o._engineEarlyRefusal('permissive', async () => ({ engines: ['codex'], steps: { codex: ['x'] }, signInBlocked: null }));
  assert.equal(r?.overridable, false);
});

test('resume: the node keeps writes and fanOut; codex and a kept shell are refused', async () => {
  const o = withNodes(orch({}), {});
  const cell = { id: 'n1', kind: 'agent', key: 'prReviewCore', label: 'Core', fanOut: true };
  const nodes = await o._engineGateNodes({ manifest: { graph: { nodes: [cell] } } });
  assert.equal(nodes[0].fanOut, true);
  o._engineGateNodes = async () => [{ key: 'prReviewCore', meta: { writes: 'outputs' }, tools: ['Bash'] }];
  await assert.rejects(() => o._engineResumeGate({ guardrailsId: 'permissive' }), /keeps the tool Bash/);
  o._engineGateNodes = async () => [{ key: 'prReviewCore', meta: { writes: 'outputs' }, engine: 'codex' }];
  o._engineSetRules = async () => ({ id: 'permissive', rules: {}, projectRules: null });
  await assert.rejects(() => o._engineResumeGate({ guardrailsId: 'permissive' }), /engine codex.*may write only its own output files/);
});
