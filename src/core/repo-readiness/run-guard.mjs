import { resolve } from 'node:path';
import { READINESS_CHECK_WORKFLOW_ID, READINESS_SETUP_WORKFLOW_ID, isLiveReadinessStatus } from './projects.mjs';

const READINESS_FLOWS = new Set([READINESS_CHECK_WORKFLOW_ID, READINESS_SETUP_WORKFLOW_ID]);

function entryPaths(r) {
  const members = r.orch && Array.isArray(r.orch.members) ? r.orch.members.map((m) => m && m.projectDir).filter(Boolean) : [];
  if (members.length) return members;
  return typeof r.projectDir === 'string' && r.projectDir ? [r.projectDir] : [];
}

export function liveReadinessEntryFor(registry, projectPaths) {
  const want = new Set((projectPaths || []).map((p) => resolve(p)));
  for (const r of registry.values()) {
    if (!r || (r.kind !== 'run' && r.kind !== 'workspace-run')) continue;
    if (!READINESS_FLOWS.has(r.orch && r.orch.workflowId) || !isLiveReadinessStatus(r.status)) continue;
    if (entryPaths(r).some((p) => want.has(resolve(p)))) return r;
  }
  return null;
}

const starting = new Set();

export function reserveReadinessStart(projectPaths) {
  const paths = [...new Set((projectPaths || []).map((p) => resolve(p)))];
  if (paths.some((p) => starting.has(p))) return null;
  for (const p of paths) starting.add(p);
  let done = false;
  return () => { if (done) return; done = true; for (const p of paths) starting.delete(p); };
}
