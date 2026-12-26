export const TAB_SOURCES = ['router.mjs', 'team-policy/policy-page.mjs', 'projects/project-page.mjs',
  'workspace-map/workspaces-page.mjs', 'history/saved-tabs.mjs', 'run-page/live-tab-row.mjs'];
export const TAB_ROUTES = {
  SETTINGS_TABS: (t) => (t === 'general' ? ['#settings'] : [`#settings/${t}`]),
  SETTINGS_FORM_TABS: () => [],
  PROJ_TABS: (t, s) => [`#projects/${s.projectKey}/${t}`],
  PD_TABS: (t, s) => [`#projects/${s.projectKey}/${t}`],
  WS_TABS: (t, s) => [`#workspaces/${s.workspaceId}/${t}`],
  WD_TABS: (t, s) => [`#workspaces/${s.workspaceId}/${t}`],
  HD_TABS: (t, s) => [`#history/${s.projectKey}/${s.pipelineId}/details/${t}`],
  RD_TABS: (t) => [`#running/{held}/details/${t}`],
  GROUP_TABS: (t, s) => [`#group/${s.groupId}/${t}`],
  TP_TABS: () => [],
};
export const VIEW_ROUTES = {};
export const STATIC_ROUTES = ['#chat/new', '#chat/{threadId}', '#new', '#new/schedule', '#getting-started', '#runs',
  '#running/{held}', '#history/{projectKey}/{pipelineId}', '#schedules', '#stats', '#team-metrics',
  '#team-metrics/timeline', '#team-policy', '#team-policy/project:{projectKey}', '#workflows', '#workflows/{workflowId}', '#workflows/agents',
  '#workflows/agents/new', '#workflows/agents/{agentKey}', '#workflows/agents/{agentKey}/edit', '#workflows/scripts', '#workflows/scripts/new',
  '#workflows/scripts/{scriptKey}', '#requirements', '#requirements/new', '#requirements/feature/{requirementN}', '#workspaces', '#workspace-create',
  '#projects', '#projects/{projectKey}/memory/{memoryName}', '#marketplace/installed/{pluginName}', '#marketplace/browse/{marketplaceId}/{pluginName}',
  '#connectors', '#connectors/servers', '#connectors/servers/{mcpServerId}', '#connectors/skills', '#connectors/sets/{skillSetId}', '#models',
  '#models/model/{modelId}', '#models/jobs', '#models/jobs/roles', '#models/jobs/steps', '#models/jobs/helpers', '#models/jobs/design',
  '#models/providers', '#models/providers/copilot', '#models/providers/openrouter', '#models/providers/openai', '#models/providers/anthropic',
  '#models/providers/speech', '#models/providers/images', '#models/providers/sound'];

export function tabListsOf(source) {
  const out = {};
  for (const m of source.matchAll(/\bconst ([A-Z][A-Z0-9_]*_TABS)\s*=\s*\[([\s\S]*?)\];/g)) {
    const body = m[2].replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    out[m[1]] = body.includes('{') ? [...body.matchAll(/\bkey:\s*'([\w-]+)'/g)].map((x) => x[1]) : [...body.matchAll(/'([\w-]+)'/g)].map((x) => x[1]);
  }
  return out;
}

export function catalogue({ source, views, cards, groupTabs = [], marketplaceTabs = [], ids }) {
  const lists = { ...tabListsOf(source), GROUP_TABS: groupTabs.map((t) => (Array.isArray(t) ? t[0] : t)) };
  const pats = [...views.map((v) => VIEW_ROUTES[v] ?? `#${v}`), ...cards, ...marketplaceTabs.map((t) => `#marketplace/${t}`), ...STATIC_ROUTES];
  for (const [name, tabs] of Object.entries(lists)) {
    if (!(name in TAB_ROUTES) || TAB_ROUTES[name] === null) throw new Error(`crawl: unmapped tab list ${name}; map it in TAB_ROUTES`);
    for (const t of tabs) pats.push(...TAB_ROUTES[name](t, new Proxy(ids, { get: (o, k) => (k in o ? o[k] : `{${String(k)}}`) })));
  }
  const fill = (p) => p.replace(/\{(\w+)\}/g, (all, k) => (k === 'held' ? all : ids[k] ?? all));
  const filled = [...new Set(pats.map(fill))];
  return { registered: filled.filter((p) => !/\{(?!held\})\w+\}/.test(p)), unfillable: filled.filter((p) => /\{(?!held\})\w+\}/.test(p)) };
}
