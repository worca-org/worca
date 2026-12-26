export const PAGE_TITLES = Object.freeze({
  chat: 'Chat',
  design: 'Chat',
  new: 'New run',
  'getting-started': 'Getting started',
  runs: 'Runs',
  running: 'Runs',
  history: 'Runs',
  schedules: 'Schedules',
  stats: 'Statistics',
  'team-metrics': 'Team metrics',
  workflows: 'Workflows',
  requirements: 'Requirements',
  marketplace: 'Marketplace',
  connectors: 'Connectors',
  models: 'Models',
  projects: 'Projects',
  workspaces: 'Workspaces',
  'team-policy': 'Team policy',
  'workspace-create': 'New workspace',
  settings: 'Settings',
  group: 'Runs',
});

export function pageTitle(view) {
  return Object.prototype.hasOwnProperty.call(PAGE_TITLES, view) ? PAGE_TITLES[view] : 'Worca';
}
