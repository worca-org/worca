import { basename } from 'node:path';
import { listProjects } from '../projects.mjs';
import {
  readWorkspace, updateWorkspace, addWorkspaceMembers, removeWorkspaceMember,
  checkNewWorkspace, planMembersAdd, planMemberRemove, planWorkspaceRename, removeImpactFor,
} from '../workspaces.mjs';
import { projectKey } from '../store.mjs';
import { getDb } from '../db.mjs';
import { listSchedules, getSchedule, listTickets, getTicket } from '../scheduler.mjs';
import { workspaceMetricsStatus } from '../metrics/sync.mjs';
import { workspacePolicyStatus } from '../policy/sync.mjs';
import { createWorkspaceWithHomes } from '../workspace-scan-run.mjs';
import { capabilitiesOf } from '../graph/builtin-workflows.mjs';
import { LIVE, sqlStatuses } from '../../shared/run-status.mjs';
import { createWorkspaceChangeValidator } from './workspace-proposal.mjs';

function liveRun(workspaceId) {
  const rows = getDb().prepare(
    `SELECT status, json_extract(CASE WHEN json_valid(stepper) THEN stepper END, '$.template.id') AS wf FROM pipelines WHERE workspace_key = ? AND archived_at IS NULL AND status IN (${sqlStatuses([...LIVE, 'paused'])})`,
  ).all(workspaceId).filter((r) => r.status !== 'paused' || capabilitiesOf(r.wf).readOnlyBranches);
  if (!rows.length) return null;
  return rows.every((r) => capabilitiesOf(r.wf).readOnlyBranches) ? 'scan' : 'run';
}

function scheduled(workspaceId) {
  const bits = (request) => ({
    sourceBranchByKey: request && request.sourceBranchByKey && typeof request.sourceBranchByKey === 'object' ? request.sourceBranchByKey : null,
  });
  const series = listSchedules({ workspaceId, includeEnded: false })
    .map((s) => ({ kind: 'schedule', id: s.id, title: s.title, sourceFromPrevious: false, ...bits(getSchedule(s.id, { withRequest: true })?.request) }));
  const once = listTickets({ workspaceId, oneShotOnly: true })
    .map((t) => ({ kind: 'ticket', id: t.id, title: t.title, sourceFromPrevious: !!t.sourceFromPrevious, ...bits(getTicket(t.id, { withRequest: true })?.request) }));
  return [...series, ...once];
}

async function homeStatus(ws, next) {
  const hypo = { ...ws, projectPaths: next };
  const out = { metrics: null, policy: null };
  if (ws.metricsProject) {
    const st = await workspaceMetricsStatus(hypo);
    out.metrics = { home: st.home?.slug || basename(ws.metricsProject),
      members: st.members.map((m) => ({ path: m.path, ok: m.state === 'home' || m.state === 'routed' })) };
  }
  if (ws.policyProject) {
    const st = await workspacePolicyStatus(hypo);
    out.policy = { home: st.home?.slug || basename(ws.policyProject),
      members: st.members.map((m) => ({ path: m.path, ok: ['home', 'follows-home', 'is-home'].includes(m.state) })) };
  }
  return out;
}

export const validateWorkspaceChange = createWorkspaceChangeValidator({
  listProjects,
  readWorkspace,
  projectKeyOf: projectKey,
  plan: { create: checkNewWorkspace, add: planMembersAdd, remove: planMemberRemove, rename: planWorkspaceRename },
  liveRun: async (id) => liveRun(id),
  scheduled: async (id) => scheduled(id),
  homeStatus,
  removeImpact: async (id, path, opts) => removeImpactFor(id, path, opts),
});

export async function applyWorkspaceChange(card, io = {}) {
  const c = card.change || {};
  const size = (ws) => `${ws.name} has ${ws.projectPaths.length} members`;
  switch (card.kind) {
    case 'create': {
      const { workspace } = await (io.create ?? createWorkspaceWithHomes)({ name: c.name, projectPaths: c.projectPaths });
      return { ok: true, workspaceId: workspace.id, clearedHomes: [], detail: `${workspace.name} created with ${workspace.projectPaths.length} members` };
    }
    case 'add_members': {
      const ws = await (io.add ?? addWorkspaceMembers)(c.workspaceId, c.projectPaths);
      return { ok: true, workspaceId: ws.id, clearedHomes: [], detail: size(ws) };
    }
    case 'remove_member': {
      const before = await (io.read ?? readWorkspace)(c.workspaceId);
      const ws = await (io.remove ?? removeWorkspaceMember)(c.workspaceId, c.projectPath);
      const clearedHomes = [
        ...(before?.metricsProject && !ws.metricsProject ? ['metrics'] : []),
        ...(before?.policyProject && !ws.policyProject ? ['policy'] : []),
      ];
      return { ok: true, workspaceId: ws.id, clearedHomes,
        detail: `${size(ws)}${clearedHomes.length ? ` · ${clearedHomes.join(' and ')} home cleared` : ''}` };
    }
    case 'rename': {
      const ws = await (io.update ?? updateWorkspace)(c.workspaceId, { name: c.name });
      return { ok: true, workspaceId: ws.id, clearedHomes: [], detail: `renamed to ${ws.name}` };
    }
    default:
      throw new Error(`unknown workspace change kind "${card.kind}"`);
  }
}

export function defaultWorkspaceDeps() {
  return { workspaceChanges: { validateChange: validateWorkspaceChange } };
}
