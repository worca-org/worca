import path from 'node:path';
import { readMcpStore } from '../../../src/core/mcp/store.mjs';
import { readMcpFile, normalizeServerName } from '../../../src/core/run-context.mjs';
import { getProjectsRoot } from '../../../src/core/settings.mjs';
import { NO_PROJECT_KEY } from '../../../src/core/store.mjs';
import { TRY_ANSWERED_BY } from '../../../src/core/workflow-tests/answers.mjs';
import { pretendCopies } from '../../../src/core/workflow-tests/connectors.mjs';
import { registerCriteriaRoutes } from '../../../src/core/workflow-tests/criteria-routes.mjs';
import { registerWorkflowTestRoutes } from '../../../src/core/workflow-tests/routes.mjs';
import { NO_PROJECT_NAME } from '../../../src/shared/no-project.mjs';

export const createWorkflowTestDeps = (ctx) => ({
  startRun: (body, opts) => ctx.invokeStartRun(body, null, opts),
  liveRun: (runKey) => {
    const e = ctx.runs.get(runKey);
    return e ? { orch: e.orch, status: String(e.status || ''), launch: e.launch || null, pipelineId: e.pipelineId || null,
      pauseReason: e.pauseReason ?? null, pauseDetail: e.pauseDetail ?? null } : null;
  },
  stopRun: (runKey) => Promise.resolve().then(() => ctx.stopRun(runKey, TRY_ANSWERED_BY)).catch(() => {}),
  answer: (runKey, id, payload) => {
    const e = ctx.runs.get(runKey);
    if (!e || !e.orch) return false;
    const ok = e.orch.answer(id, payload, TRY_ANSWERED_BY);
    // Why: Cleared after a refused answer, the question is gone from the page while the run still waits for it.
    if (ok) ctx.resolvePending(e, { id, reason: 'answered' });
    return ok;
  },
  mockMode: (...a) => ctx.serverMockMode(...a),
  connectorsPreview: async (scope = null) => {
    const target = scope && scope.key ? { kind: 'project', key: scope.key, name: scope.name || scope.key, rank: 0 }
      : { kind: 'project', key: NO_PROJECT_KEY, name: NO_PROJECT_NAME, rank: 0 };
    const [{ result }, mcpStore] = await Promise.all([ctx.mcpRunPreview(target), readMcpStore()]);
    const standIns = new Set(pretendCopies(result.copies, (mcpStore && mcpStore.tests) || {}).map((c) => c.name));
    const root = scope && scope.projectDir ? scope.projectDir : getProjectsRoot();
    const file = root ? (await readMcpFile(path.join(root, '.mcp.json'))).servers : null;
    return {
      copies: result.copies.map((c) => ({ name: c.name, untested: !standIns.has(c.name) })),
      fileServers: [...new Set(Object.keys(file || {}).map(normalizeServerName))].sort(),
    };
  },
});

export function register(app, ctx) {
  const { runner, criteriaJudge } = registerWorkflowTestRoutes(app, { broadcast: ctx.broadcast, deps: createWorkflowTestDeps(ctx) });
  registerCriteriaRoutes(app, { runner, criteriaJudge, deps: { broadcast: ctx.broadcast } });
}
