const page = (label, icon) => Object.freeze({ label, icon });

export const WHERE_PAGES = Object.freeze({
  runs: page('Runs', 'run'),
  history: page('Runs', 'run'),
  running: page('Run', 'run'),
  'history-detail': page('Run', 'run'),
  feature: page('Group', 'run'),
  group: page('Group', 'run'),
  schedules: page('Schedules', 'schedule'),
  stats: page('Statistics', 'metrics'),
  'team-metrics': page('Team metrics', 'metrics'),
  'team-policy': page('Team policy', 'shield'),
  requirements: page('Requirements', 'shape'),
  marketplace: page('Marketplace', 'bag'),
  connectors: page('Connectors', 'plug'),
  models: page('Models', 'cube'),
  projects: page('Projects', 'project'),
  'project-detail': page('Project', 'project'),
  workspaces: page('Workspaces', 'workspace'),
  'workspace-create': page('New workspace', 'workspace'),
  new: page('New run', 'play'),
  settings: page('Settings', 'gear'),
  'getting-started': page('Getting started', 'question'),
});

export const RUN_PART_LABELS = Object.freeze({
  overview: 'Overview', task: 'Task', diff: 'Diff', changes: 'Changes', artifacts: 'Artifacts', memory: 'Memory', actions: 'Actions', workflow: 'Workflow',
  qa: 'Q&A', clarify: 'Q&A', logs: 'Logs', sessions: 'Sessions', agents: 'Agents',
});

const RUN_VIEWS = new Set(['running', 'history-detail']);

export function whereOf(ctx) {
  if (!ctx || typeof ctx !== 'object' || typeof ctx.view !== 'string') return null;
  if (!Object.hasOwn(WHERE_PAGES, ctx.view)) return null;
  const base = WHERE_PAGES[ctx.view];
  if (RUN_VIEWS.has(ctx.view)) {
    const part = typeof ctx.runPage === 'string' && Object.hasOwn(RUN_PART_LABELS, ctx.runPage) ? RUN_PART_LABELS[ctx.runPage] : '';
    return { label: part ? `${base.label} · ${part}` : base.label, icon: ctx.runPage === 'diff' ? 'diff' : base.icon };
  }
  if (ctx.view === 'workspaces' && typeof ctx.pageWorkspaceId === 'string' && ctx.pageWorkspaceId) return { label: 'Workspace', icon: base.icon };
  return { label: base.label, icon: base.icon };
}
