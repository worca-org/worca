import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { listArtifacts } from '../src/core/artifacts.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { GRAPH_DEFAULT_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  prevEnv.WORCA_MAX_PARALLEL = process.env.WORCA_MAX_PARALLEL;
  process.env.WORCA_MAX_PARALLEL = '4';
  sandboxHome = tmpDir('worca-seedtrace-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
  for (const t of SEED_TEMPLATES) {
    await writeGraphWorkflow({ id: t.id, name: t.name, domain: t.domain, nodes: t.nodes, wires: t.wires });
  }
  for (const t of [...SEED_TEMPLATES, GRAPH_DEFAULT_WORKFLOW]) {
    await writeGraphWorkflow({
      id: budget1Id(t.id), name: `${t.name} (budget 1)`, domain: t.domain, nodes: t.nodes,
      wires: t.wires.map((w) => (w.config?.maxCycles ? { ...w, config: { ...w.config, maxCycles: 1 } } : w)),
    });
  }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_MAX_PARALLEL']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true });
});

const GRAPH_IDS = [...SEED_TEMPLATES.map((t) => t.id), 'wf_default'];
const budget1Id = (id) => `${id.replace(/^wf_/, 'wf_b1')}`;
const TRACE_DIR = fileURLToPath(new URL('./fixtures/seed-traces/', import.meta.url));
const PROMPT = 'seed trace probe';

function gateKey(q) {
  const wireId = q.wireId ?? /^gate-(.+)-\d+$/.exec(String(q.id))?.[1];
  if (q.deliveryNo != null) return `${wireId}#${q.deliveryNo}`;
  const m = new RegExp(`^gate-${String(wireId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`)
    .exec(String(q.id));
  assert.ok(m, `gate ask "${q.id}" carries no deliveryNo and its id is no longer `
    + 'gate-<wireId>-<deliveryNo>: put deliveryNo on the ask payload and read it here.');
  return `${wireId}#${m[1]}`;
}

const undate = (s) => String(s).replace(/\b\d{2}-\d{2}-\d{2}\b/g, '<DATE>');

const counts = (seq) => seq.reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {});

async function trace(workflowId, tag) {
  const orch = createOrchestrator({
    projectDir: gitDir(tag), workflowId, prompt: PROMPT, claude: { mock: true }, auto: false,
  });
  const starts = [];
  const parents = new Set();
  const gates = [];
  orch.on('exec', (e) => {
    if (e.kind === 'task' && e.parentExecutionId) parents.add(e.parentExecutionId);
    if (e.status === 'start' && e.agentKey) starts.push({ key: e.agentKey, executionId: e.executionId });
  });
  orch.on('question', (q) => {
    if (q.kind === 'gate') gates.push(gateKey(q));
    setImmediate(() => orch.answer(q.id, q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
  });
  const res = await orch.run();
  const st = orch.getState();
  assert.ok(st.steps.length > 0 && st.steps.every((s) => s.status !== 'error'), `${workflowId}: no error rows`);
  if (st.endReached) assert.ok(st.result, `${workflowId}: End bound a result`);
  const launches = starts.filter((s) => !parents.has(s.executionId)).map((s) => s.key);
  const artifacts = (await listArtifacts(st.id))
    .map((a) => `${a.kind}:${undate(a.relPath)}`).sort();
  return {
    status: res.status,
    endReached: st.endReached,
    warnings: st.warnings,
    launches,
    perKey: counts(launches),
    artifacts,
    wireDeliveries: st.wireDeliveries,
    gates,
  };
}

for (const workflowId of GRAPH_IDS) {
  test(`${workflowId}: the execution trace matches its golden`, { timeout: 300000 }, async () => {
    const shipped = await trace(workflowId, 'seedtrace');
    const b1 = await trace(budget1Id(workflowId), 'seedgate');
    const actual = {
      workflowId,
      ...shipped,
      budget1: { launches: b1.launches, perKey: b1.perKey, gates: b1.gates, wireDeliveries: b1.wireDeliveries },
    };
    const file = join(TRACE_DIR, `${workflowId}.json`);
    const text = `${JSON.stringify(actual, null, 2)}\n`;
    if (process.env.UPDATE_SEED_TRACES === '1') {
      mkdirSync(TRACE_DIR, { recursive: true });
      writeFileSync(file, text, 'utf8');
      return;
    }
    assert.deepEqual(actual, JSON.parse(readFileSync(file, 'utf8')),
      `${workflowId}: the execution trace drifted from test/fixtures/seed-traces/${workflowId}.json. `
      + 'If the change is deliberate, review the diff and regenerate with UPDATE_SEED_TRACES=1 '
      + "(see this file's header).");
  });
}
