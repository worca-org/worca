import { codexSkillNames } from './prompt.mjs';
import { chatScopeOf } from './scope.mjs';
import { SET_ID_RE, MEMBERSHIP_KEY_RE } from '../mcp/definitions.mjs';
import { listProjects } from '../projects.mjs';
import { readWorkspace } from '../workspaces.mjs';
import { listAskWorktrees } from './worktrees.mjs';
import { resolveRegistry, cachedTeamFor, toolNameLimitFor, skipReasonText } from '../mcp/registry.mjs';
import { readMcpStore } from '../mcp/store.mjs';
import { loadCatalog } from '../mcp/catalog.mjs';
import { MCP_STARTUP_MS } from '../mcp/timeouts.mjs';
import { resolveSkillRegistry, cachedSkillTeamFor, SKILL_CAP } from '../skills-registry/resolve.mjs';
import { skillSkipReasonText, skillSkipMessage, skillLayerText, SKILL_PROBLEM_REASONS } from '../skills-registry/texts.mjs';
import { lockedChatEngine } from '../model-env.mjs';
import { getEngine } from '../engines/index.mjs';

export const ASK_MCP_COPY_CAP = 12;
export const ASK_SKILL_CAP = SKILL_CAP.ask;
const DEFAULT_DEPS = { listProjects, readWorkspace, listWorktrees: listAskWorktrees, resolveRegistry, cachedTeamFor, readMcpStore, loadCatalog,
  resolveSkillRegistry, cachedSkillTeamFor };
const EMPTY_SKILLS = () => ({ mounted: [], plugins: [], skipped: [], sets: [], blocked: null });
const EMPTY_RESULT = () => ({ servers: {}, env: {}, secretValues: [], grants: [], disallowedTools: [], copies: [], skipped: [], skippedTools: [], sets: [] });

export const MCP_OFF_MAX = 100;

export function validateMcpOff(raw) {
  if (raw === null) return { ok: true, value: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'mcpOff must be an object or null' };
  const sets = raw.sets ?? [];
  const members = raw.members ?? [];
  if (!Array.isArray(sets) || sets.length > MCP_OFF_MAX || !sets.every((s) => typeof s === 'string' && SET_ID_RE.test(s))) {
    return { ok: false, error: `mcpOff.sets must be an array of at most ${MCP_OFF_MAX} set ids` };
  }
  if (!Array.isArray(members) || members.length > MCP_OFF_MAX || !members.every((m) => typeof m === 'string' && MEMBERSHIP_KEY_RE.test(m))) {
    return { ok: false, error: `mcpOff.members must be an array of at most ${MCP_OFF_MAX} "<setId>|<serverId>" or "<setId>|<skillId>" entries` };
  }
  return { ok: true, value: { sets: [...new Set(sets)], members: [...new Set(members)] } };
}

export async function askTargetsInPlay({ ctx = {}, threadId = null } = {}, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  const projects = await d.listProjects();
  const byKey = new Map(projects.map((p) => [p.key, p]));
  const targets = [];
  const inPlay = new Set();
  const project = (p, route, rank) => {
    if (!p || inPlay.has(p.key)) return;
    inPlay.add(p.key);
    targets.push({ kind: 'project', key: p.key, name: p.name, route, rank });
  };
  const workspace = async (id, route) => {
    const ws = await d.readWorkspace(id);
    if (!ws) return;
    const keys = ws.projectKeys || [];
    for (const key of keys) inPlay.add(key);
    targets.push({ kind: 'workspace', id: ws.id, name: ws.name, route, rank: 0,
      members: keys.map((key) => ({ key, name: byKey.get(key)?.name ?? key })) });
  };
  const scope = chatScopeOf(ctx);
  if (scope?.projectKey) project(byKey.get(scope.projectKey), 'pinned', 0); else if (scope?.workspaceId) await workspace(scope.workspaceId, 'pinned');
  if (threadId) (await d.listWorktrees(threadId)).forEach((w, i) => project(byKey.get(w.projectKey), 'worktree', 1 + i));
  return targets;
}

export function mcpForEngine(result, engine = 'claude') {
  const fn = lockedChatEngine(engine) ? getEngine(engine)?.unattachableMcp : null;
  const problems = typeof fn === 'function' ? fn(result.servers || {}) : [];
  if (!problems.length) return result;
  const drop = new Map(problems.map((p) => [p.name, p.reason]));
  const kept = result.copies.filter((c) => !drop.has(c.name));
  return {
    ...result,
    servers: Object.fromEntries(Object.entries(result.servers).filter(([n]) => !drop.has(n))),
    grants: result.grants.filter((g) => !drop.has(g.slice('mcp__'.length))),
    disallowedTools: result.disallowedTools.filter((t) => kept.some((c) => t.startsWith(`mcp__${c.name}__`))),
    copies: kept,
    skipped: [...result.skipped, ...result.copies.filter((c) => drop.has(c.name)).map((c) => ({ setId: c.setId, setName: c.setName, serverId: c.serverId, copy: c.copy, reason: `engine-${drop.get(c.name)}` }))],
    skippedTools: result.skippedTools.filter((x) => kept.some((c) => c.name === x.name)),
  };
}

export async function resolveAskMcp({ ctx = {}, threadId = null, off = null, model = null, engine = 'claude' } = {}, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  try {
    const targets = await askTargetsInPlay({ ctx, threadId }, d);
    const teams = Object.create(null);
    for (const t of targets) {
      if (t.kind === 'project') teams[t.key] = await d.cachedTeamFor({ projectKey: t.key });
      else teams[`ws:${t.id}`] = await d.cachedTeamFor({ workspaceId: t.id });
    }
    const result = await d.resolveRegistry({
      surface: 'ask', targets, teams, off: off || { sets: [], members: [] },
      toolNameLimit: toolNameLimitFor(model ? [model] : []), copyCap: ASK_MCP_COPY_CAP, taken: [], mcpTimeoutMs: MCP_STARTUP_MS.ask,
    });
    return { targets, result: mcpForEngine(result, engine) };
  } catch (err) {
    console.warn(`[worca-ask] MCP registry resolve failed (${err?.message || err}); no MCP servers this turn`);
    return { targets: [], result: EMPTY_RESULT() };
  }
}

export async function resolveAskSkills({ ctx = {}, threadId = null, off = null } = {}, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  try {
    const targets = await askTargetsInPlay({ ctx, threadId }, d);
    const teams = Object.create(null);
    for (const t of targets) {
      if (t.kind === 'project') teams[t.key] = await d.cachedSkillTeamFor({ projectKey: t.key });
      else teams[`ws:${t.id}`] = await d.cachedSkillTeamFor({ workspaceId: t.id });
    }
    const result = await d.resolveSkillRegistry({ surface: 'ask', targets, teams, off: off || { sets: [], members: [] }, skillCap: ASK_SKILL_CAP });
    return { targets, result: { ...EMPTY_SKILLS(), ...result, blocked: result.blocked ?? null } };
  } catch (err) {
    console.warn(`[worca-ask] skills resolve failed (${err?.message || err}); no skills from sets this turn`);
    return { targets: [], result: EMPTY_SKILLS() };
  }
}

// Why: An unreadable registry here would fail the whole chat turn over a few missing labels.
async function storeAndCatalog(d) {
  try {
    const snapshot = await d.readMcpStore();
    return { projects: snapshot.projects, catalog: await d.loadCatalog(snapshot) };
  } catch { return { projects: Object.create(null), catalog: [] }; }
}

export async function askMcpPromptInput({ targets, result }, deps = {}) {
  if (!result.copies.length) return null;
  const { projects, catalog } = await storeAndCatalog({ ...DEFAULT_DEPS, ...deps });
  const names = new Map();
  for (const t of targets) for (const p of t.kind === 'project' ? [t] : t.members) if (!names.has(p.key)) names.set(p.key, p.name);
  const noGeneral = (key) => Object.hasOwn(projects, key) && projects[key].includeGeneral === false;
  const general = result.copies.filter((c) => c.setId === 'general').map((c) => c.name);
  return {
    targets: targets.map((t) => ({ name: t.name, route: t.route })),
    copies: result.copies.map((c) => ({ name: c.name, description: c.description, setName: c.setName, projects: c.projects.map((k) => names.get(k) ?? k) })),
    skipped: result.skipped.map((x) => ({ copy: x.copy ?? x.serverId, setName: x.setName, reason: skipReasonText(x, catalog) })),
    noGeneral: general.length ? targets.filter((t) => (t.kind === 'project' ? noGeneral(t.key) : t.members.length > 0 && t.members.every((m) => noGeneral(m.key)))).map((t) => t.name) : [],
    generalCopies: general,
  };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const PICKER_GROUP = { general: 0, set: 1, team: 2 };

function pickerSets(mcpSets, skillSets, blocked) {
  const skillsOf = new Map(skillSets.map((s) => [s.id, s]));
  const rows = mcpSets.map((s) => ({ ...s, skills: skillsOf.get(s.id)?.skills ?? 0, startedSkills: blocked ? 0 : skillsOf.get(s.id)?.started ?? 0 }));
  const have = new Set(rows.map((s) => s.id));
  for (const s of skillSets) {
    if (!have.has(s.id)) rows.push({ id: s.id, name: s.name, group: s.group, routes: s.routes, members: 0, started: 0, skills: s.skills, startedSkills: blocked ? 0 : s.started });
  }
  return rows.map((s, i) => [s, i])
    .sort(([a, i], [b, j]) => ((PICKER_GROUP[a.group] ?? 3) - (PICKER_GROUP[b.group] ?? 3))
      || (a.group === 'team' && b.group === 'team' ? cmp(a.name, b.name) || cmp(a.id, b.id) : i - j))
    .map(([s]) => s);
}

function skillsPreview(r, engine = 'claude') {
  const codex = lockedChatEngine(engine);
  const names = codex ? codexSkillNames(r.mounted) : null;
  const blocked = codex ? null : r.blocked ?? null;
  return {
    mounted: r.mounted.map(({ dir, ...m }) => (codex ? { ...m, qualifiedName: names.get(m.qualifiedName) } : m)),
    plugins: r.plugins,
    skipped: r.skipped.map((x) => {
      const row = codex ? { ...x, qualifiedName: x.name } : x;
      return { ...row, message: skillSkipMessage(row), why: skillSkipReasonText(row), problem: SKILL_PROBLEM_REASONS.includes(x.reason) };
    }),
    started: blocked ? 0 : r.mounted.length,
    layer: { blocked, text: blocked ? skillLayerText(blocked) : null },
    newer: r.newer === true,
  };
}

export async function askMcpPreview({ ctx, threadId = null, off = null, model = null, engine = 'claude' }, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  const { result } = await resolveAskMcp({ ctx, threadId, off, model, engine }, d);
  const { result: sk } = await resolveAskSkills({ ctx, threadId, off }, d);
  const locked = lockedChatEngine(engine);
  const { catalog } = result.skipped.length ? await storeAndCatalog(d) : { catalog: [] };
  return {
    sets: pickerSets(result.sets, sk.sets, !locked && !!sk.blocked), copies: result.copies, started: result.copies.length,
    skipped: result.skipped.map((x) => ({ ...x, copy: x.copy ?? x.serverId, why: skipReasonText(x, catalog) })),
    skippedTools: result.skippedTools, newer: result.newer === true,
    skills: locked ? skillsPreview(sk, engine) : skillsPreview(sk),
  };
}

export async function askMcpJoinNotice({ before, ctx, threadId, off = null, model = null, engine = 'claude' }, deps = {}) {
  const codex = lockedChatEngine(engine);
  const next = await resolveAskMcp({ ctx, threadId, off, model, engine }, deps);
  const nextSkills = before.skills ? (await resolveAskSkills({ ctx, threadId, off }, deps)).result : null;
  const had = new Set(before.targets.filter((t) => t.kind === 'project').map((t) => t.key));
  const old = new Set(before.result.copies.map((c) => c.name));
  const oldSkills = new Set((before.skills?.mounted ?? []).map((m) => m.qualifiedName));
  const nameOf = codex && nextSkills ? ((names) => (m) => names.get(m.qualifiedName))(codexSkillNames(nextSkills.mounted)) : (m) => m.qualifiedName;
  const parts = [];
  for (const t of next.targets) {
    if (t.kind !== 'project' || t.route !== 'worktree' || had.has(t.key)) continue;
    const joined = next.result.copies.filter((c) => !old.has(c.name) && c.projects.includes(t.key)).map((c) => c.name);
    const skills = nextSkills && (codex || !nextSkills.blocked)
      ? nextSkills.mounted.filter((m) => !oldSkills.has(m.qualifiedName) && m.projects.includes(t.key)).map(nameOf) : [];
    if (joined.length && skills.length) parts.push(`${t.name}'s MCP servers (${joined.join(', ')}) and skills (${skills.join(', ')}) join from the next message`);
    else if (joined.length) parts.push(`${t.name}'s MCP servers (${joined.join(', ')}) join from the next message`);
    else if (skills.length) parts.push(`${t.name}'s skills (${skills.join(', ')}) join from the next message`);
  }
  return parts.length ? parts.join('; ') : null;
}
