import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createOrchestrator } from '../../src/core/orchestrator.mjs';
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

export async function seedQuickFix() {
  const t = SEED_TEMPLATES.find((x) => x.id === 'wf_quick-fix');
  await writeGraphWorkflow({ id: t.id, name: t.name, domain: t.domain, nodes: t.nodes, wires: t.wires });
  return t.id;
}
