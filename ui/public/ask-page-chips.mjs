import { whereOf } from '../../src/shared/ask-where.mjs';
import { isNoProjectKey } from '../../src/shared/no-project.mjs';

const RUN_VIEWS = new Set(['running', 'history-detail']);
const RUN_KEYS = Object.freeze(['runId', 'pipelineId', 'runPage', 'diffPath', 'view']);
const PAGE_KEYS = Object.freeze(['view', 'tmScope', 'tmRange', 'tmGroupBy', 'tmFilter', 'tpScope']);
const str = (v) => (typeof v === 'string' && v ? v : '');
const fileName = (p) => p.replace(/ \(member [^)]*\)$/, '');

export function pageChips(ctx, names = {}) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const n = names && typeof names === 'object' ? names : {};
  const where = whereOf(c);
  if (!where) return [];
  const run = c.view === 'running' ? str(c.runId) || str(c.pipelineId) : str(c.pipelineId) || str(c.runId);
  if (RUN_VIEWS.has(c.view) && run) {
    const id = `run:${run}`;
    const chip = { id, kind: 'run', caption: 'Run', name: str(n.run) || str(c.pipelineId) || run.slice(0, 8), icon: 'run', leaveOut: 'Leave this run out', keys: [...RUN_KEYS] };
    if (str(n.runStatus)) chip.status = n.runStatus;
    const out = [chip];
    if (str(c.diffPath)) {
      out.push({ id: `file:${run}:${c.diffPath}`, kind: 'file', caption: 'File', name: fileName(c.diffPath), icon: 'diff', leaveOut: 'Leave this file out', keys: ['diffPath'], parent: id });
    }
    return out;
  }
  if (str(c.pageProjectKey)) {
    return [{ id: `project:${c.pageProjectKey}`, kind: 'project', caption: 'Project', name: str(n.project) || c.pageProjectKey, icon: 'project', leaveOut: 'Leave this project out', keys: ['pageProjectKey', 'view'] }];
  }
  if (str(c.pageWorkspaceId)) {
    return [{ id: `workspace:${c.pageWorkspaceId}`, kind: 'workspace', caption: 'Workspace', name: str(n.workspace) || c.pageWorkspaceId, icon: 'workspace', leaveOut: 'Leave this workspace out', keys: ['pageWorkspaceId', 'view'] }];
  }
  return [{ id: `page:${c.view}`, kind: 'page', caption: 'Page', name: where.label, icon: where.icon, leaveOut: 'Leave this page out', keys: [...PAGE_KEYS] }];
}

export function withoutChips(ctx, chips, leftOut) {
  const out = { ...(ctx && typeof ctx === 'object' ? ctx : {}) };
  const gone = leftOut instanceof Set ? leftOut : new Set();
  for (const chip of Array.isArray(chips) ? chips : []) {
    if (!chip || !(gone.has(chip.id) || (chip.parent && gone.has(chip.parent)))) continue;
    for (const k of chip.keys || []) delete out[k];
  }
  return out;
}

export function pageScopeOf(ctx, projects = [], workspaces = []) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const P = Array.isArray(projects) ? projects : [];
  const W = Array.isArray(workspaces) ? workspaces : [];
  const project = (p) => (p ? { pinned: true, projectKey: p.key, label: p.name || p.key } : null);
  const workspace = (w) => (w ? { pinned: true, workspaceId: w.id, label: w.name || w.id } : null);
  const byKey = (k) => (str(k) && !isNoProjectKey(k) ? P.find((p) => p && p.key === k) : null);
  const byId = (id) => (str(id) ? W.find((w) => w && w.id === id) : null);
  if (str(c.pageProjectKey)) return project(byKey(c.pageProjectKey));
  if (str(c.pageWorkspaceId)) return workspace(byId(c.pageWorkspaceId));
  const run = RUN_VIEWS.has(c.view);
  if (!run && c.view !== 'new') return null;
  if (str(c.workspaceId)) return workspace(byId(c.workspaceId));
  if (run && str(c.projectKey)) return project(byKey(c.projectKey));
  if (str(c.projectDir) && c.projectSource !== 'fallback') return project(P.find((p) => p && p.path === c.projectDir));
  return null;
}
