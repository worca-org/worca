import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createOrchestrator } from '../../src/core/orchestrator.mjs';
import { BOOKEND_EXECUTION_IDS } from '../../src/shared/graph/constants.mjs';
import { SEED_TEMPLATES } from '../../src/core/graph/seed-templates.mjs';
import { writeGraphWorkflow } from '../../src/core/workflows.mjs';

export function adaptRunner(fn) {
  return async (ctx) => {
    const r = await fn(ctx);
    if (r && r.outputs) return r;
    const outputs = {};
    for (const p of ctx.ports?.outputs || []) {
      const path = ctx.outputs?.[p.id]?.path ?? null;
      if (path && p.type !== 'void') {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, p.type === 'json' ? '{"ok":true}\n' : `# ${p.id}\n`, 'utf8');
      }
      outputs[p.id] = { path, type: p.type };
    }
    const verdict = r?.review
      ?? (r?.status === 'blocked'
        ? { issues: (r.issues || [{ severity: 'major' }]), summary: r.summary || '' }
        : (ctx.verdict ? { issues: [], summary: '' } : null));
    return { outputs, verdict, summary: r?.summary || '' };
  };
}

export const ENGINES = [
  {
    id: 'graph',
    workflowId: 'wf_default',
    create: (opts) => createOrchestrator({
      ...opts,
      runners: Object.fromEntries(Object.entries(opts.runners || {}).map(([k, fn]) => [k, adaptRunner(fn)])),
    }),
    spyCtx: (orch, seen) => {
      const orig = orch._execCtx.bind(orch);
      orch._execCtx = (node, nc, args) => { const ctx = orig(node, nc, args); seen.push({ key: nc.key, claudeOpts: ctx.claudeOpts || {} }); return ctx; };
    },
    expectResumePoint: (rp, { sessionId }) => {
      assert.equal(rp.version, 2);
      assert.equal(rp.manifest?.version, 2, 'frozen manifest stored');
      assert.ok(rp.snapshot && Array.isArray(rp.snapshot.execs), 'scheduler snapshot stored');
      assert.ok(rp.nodes.some((n) => n.sessionId === sessionId && !n.completed), 'interrupted execution session recorded');
    },
  },
];

export function sharedRun(key, start) {
  const cache = (sharedRun._c ??= new Map());
  if (!cache.has(key)) {
    cache.set(key, Promise.resolve().then(start).then((r) => ({
      ...r,
      state: deepFreeze(structuredClone(r.state ?? r.orch.getState())),
      ...(r.events ? { events: deepFreeze(structuredClone(r.events)) } : {}),
    })));
  }
  return cache.get(key);
}

export const isBookend = (p) => BOOKEND_EXECUTION_IDS.includes(p.executionId);

export async function stopAt(orch, pred) {
  let hit = null;
  const onExec = (p) => {
    if (hit || !pred(p)) return;
    hit = p;
    orch.off('exec', onExec);
    orch.stop();
  };
  orch.on('exec', onExec);
  let res;
  try { res = await orch.run(); } finally { orch.off('exec', onExec); }
  if (!hit) throw new Error(`stopAt: the run ended ${res?.status} before the stop predicate matched`);
  return res;
}

export const afterStarts = (n, { agentsOnly = true, skip = [] } = {}) => {
  let k = 0;
  return (p) => p.status === 'start' && !isBookend(p) && (!agentsOnly || !!p.agentKey)
    && !skip.includes(p.nodeId) && ++k >= n;
};

export async function seedQuickFix() {
  const t = SEED_TEMPLATES.find((x) => x.id === 'wf_quick-fix');
  await writeGraphWorkflow({ id: t.id, name: t.name, domain: t.domain, nodes: t.nodes, wires: t.wires });
  return t.id;
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}
