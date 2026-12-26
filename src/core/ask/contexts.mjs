export const MAX_CONTEXTS = 20;
const LABEL_MAX = 80;

export const PAGE_LABELS = Object.freeze({
  runs: 'Runs',
  schedules: 'Schedules',
  stats: 'Statistics',
  projects: 'Projects',
  workspaces: 'Workspaces',
  settings: 'Settings',
  marketplace: 'Marketplace',
  connectors: 'Connectors',
  models: 'Models',
  'team-metrics': 'Team metrics',
  'team-policy': 'Team policy',
});

const KINDS = new Set(['project', 'run', 'workspace', 'page']);
const clip = (s) => String(s ?? '').slice(0, LABEL_MAX);
const nonEmpty = (s) => typeof s === 'string' && s.length > 0;

export function contextEntries(ctx, header) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const h = header && typeof header === 'object' ? header : {};
  const out = [];
  const pinned = c.pinned === true;
  if (h.project && nonEmpty(h.project.key)) {
    const e = { kind: 'project', id: h.project.key, label: clip(h.project.name || h.project.key) };
    if (pinned && c.projectKey === h.project.key) e.pinned = true;
    out.push(e);
  }
  if (h.workspace && nonEmpty(h.workspace.id)) {
    const e = { kind: 'workspace', id: h.workspace.id, label: clip(h.workspace.name || h.workspace.id) };
    if (pinned && c.workspaceId === h.workspace.id) e.pinned = true;
    out.push(e);
  }
  if (h.pageProject && nonEmpty(h.pageProject.key)) out.push({ kind: 'project', id: h.pageProject.key, label: clip(h.pageProject.name || h.pageProject.key) });
  if (h.pageWorkspace && nonEmpty(h.pageWorkspace.id)) out.push({ kind: 'workspace', id: h.pageWorkspace.id, label: clip(h.pageWorkspace.name || h.pageWorkspace.id) });
  if (h.run && nonEmpty(h.run.id) && nonEmpty(h.run.home)) {
    out.push({ kind: 'run', id: h.run.id, label: clip(h.run.title || h.run.id), home: h.run.home });
  }
  if (nonEmpty(h.view) && Object.hasOwn(PAGE_LABELS, h.view) && !(h.view === 'workspaces' && nonEmpty(c.pageWorkspaceId))) {
    out.push({ kind: 'page', id: h.view, label: PAGE_LABELS[h.view] });
  }
  return out;
}

const valid = (e) => e && typeof e === 'object' && KINDS.has(e.kind) && nonEmpty(e.id) && typeof e.label === 'string';

export function mergeContexts(existing, incoming) {
  const list = (Array.isArray(existing) ? existing : []).filter(valid).map((e) => ({ ...e }));
  const at = new Map(list.map((e, i) => [`${e.kind}:${e.id}`, i]));
  for (const e of Array.isArray(incoming) ? incoming : []) {
    if (!valid(e)) continue;
    const k = `${e.kind}:${e.id}`;
    if (at.has(k)) {
      const cur = list[at.get(k)];
      if (e.label !== e.id || !cur.label) cur.label = e.label;
      if (e.kind === 'run' && nonEmpty(e.home)) cur.home = e.home;
      if (e.pinned === true) cur.pinned = true;
      if (e.source !== 'chat') delete cur.source;
    } else {
      at.set(k, list.length);
      list.push({ ...e });
    }
  }
  return capContexts(list);
}

function capContexts(list) {
  const over = list.length - MAX_CONTEXTS;
  if (over <= 0) return list;
  const drop = new Set();
  const pick = (want) => { for (let i = 1; i < list.length && drop.size < over; i++) if (want(list[i])) drop.add(i); };
  pick((e) => e.source === 'chat');
  pick(() => true);
  return list.filter((_, i) => !drop.has(i));
}

const SEG = '[A-Za-z0-9_-]+';
const LINK_RE = new RegExp(`(?<![\\w#/])#(history|running|projects|workspaces)((?:/${SEG})+)`, 'g');
const RUN_ID_RE = /^[0-9a-f]{8}$/i;
const LIVE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_TOOLS = new Set(['get_run', 'get_run_diff', 'track_run']);
const WORCA_PREFIX = 'mcp__worca__';

function linkRef(route, segs) {
  if (route === 'projects' || route === 'workspaces') return { kind: route.slice(0, -1), id: segs[0] };
  if (route === 'running') return LIVE_ID_RE.test(segs[0]) ? { kind: 'liveRun', id: segs[0] } : null;
  if (segs[0] === 'workspaces') return segs[2] ? { kind: 'run', id: segs[2], workspaceId: segs[1] } : null;
  return segs[1] ? { kind: 'run', id: segs[1], projectKey: segs[0] } : null;
}

function toolRefs(block) {
  const out = [];
  const name = typeof block.name === 'string' && block.name.startsWith(WORCA_PREFIX) ? block.name.slice(WORCA_PREFIX.length) : null;
  const input = block.input;
  if (!name || !input || typeof input !== 'object' || input._truncated) return out;
  const projectKey = nonEmpty(input.projectKey) ? input.projectKey : null;
  const workspaceId = nonEmpty(input.workspaceId) ? input.workspaceId : null;
  if (RUN_TOOLS.has(name) && nonEmpty(input.id)) {
    if (LIVE_ID_RE.test(input.id)) out.push({ kind: 'liveRun', id: input.id });
    else if (RUN_ID_RE.test(input.id)) {
      out.push({ kind: 'run', id: input.id, ...(workspaceId ? { workspaceId } : projectKey ? { projectKey } : {}) });
    }
  }
  if (projectKey) out.push({ kind: 'project', id: projectKey });
  if (workspaceId) out.push({ kind: 'workspace', id: workspaceId });
  return out;
}

export function mentionedRefs(summary) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const refs = [];
  if (typeof s.text === 'string') {
    for (const m of s.text.matchAll(LINK_RE)) {
      const r = linkRef(m[1], m[2].split('/').slice(1));
      if (r) refs.push(r);
    }
  }
  for (const b of Array.isArray(s.blocks) ? s.blocks : []) {
    if (b && b.kind === 'tool') refs.push(...toolRefs(b));
  }
  const seen = new Set();
  return refs.filter((r) => {
    const k = `${r.kind}:${r.id}`;
    return seen.has(k) ? false : seen.add(k);
  }).slice(0, MAX_CONTEXTS);
}
