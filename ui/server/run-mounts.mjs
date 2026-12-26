// ui/server/run-mounts.mjs — the skills and MCP servers a run would load, for a start's preview and its opt-outs.
import path from 'node:path';
import os from 'node:os';
import { listProjects } from '../../src/core/projects.mjs';
import { getProjectsRoot } from '../../src/core/settings.mjs';
import { resolveRegistry, cachedTeamFor, toolNameLimitFor } from '../../src/core/mcp/registry.mjs';
import { MEMBERSHIP_KEY_RE } from '../../src/core/mcp/definitions.mjs';
import { loadCatalog } from '../../src/core/mcp/catalog.mjs';
import { readWorkspace, WORKSPACE_KEY_RE } from '../../src/core/workspaces.mjs';
import { projectKey, PROJECT_KEY_RE } from '../../src/core/store.mjs';
import * as runSkillResolve from '../../src/core/skills-registry/resolve.mjs';
import { previewSetSkillNames } from '../../src/core/run-context.mjs';
import * as runSkillHost from '../../src/core/skills-registry/host.mjs';

export function createRunMounts(ctx) {
/** `mcpOptOut` (D16): at most 100 '<setId>|<serverId>' or '<setId>|<skillId>' entries (the membership
 *  key grammar the skills registry widened), de-duplicated. */
function parseMcpOptOut(v) {
  if (v == null) return { list: [] };
  if (!Array.isArray(v) || v.length > 100 || !v.every((e) => typeof e === 'string' && MEMBERSHIP_KEY_RE.test(e))) {
    return { error: 'mcpOptOut must be at most 100 "<setId>|<serverId>" or "<setId>|<skillId>" entries' };
  }
  return { list: [...new Set(v)] };
}

/** The Team set's skill input of a resolver target (skills §4.2): P3's cachedSkillTeamFor over the policy cache (a
 *  project's policy, or a workspace's policy home while it is still a member), as `{ home, required: skills.required }`. */
async function skillTeamFor(target) {
  const t = await runSkillResolve.cachedSkillTeamFor(target.kind === 'project' ? { projectKey: target.key } : { workspaceId: target.id });
  return t?.requiredSkills?.length ? { home: t.home, required: t.requiredSkills } : null;
}

/** The set skills a run on the target would mount (§4.5): the resolver over the run's input. On Claude the layer
 *  is `sideload-disabled` when this host's managed settings forbid --plugin-dir (the CLI's own flag support is
 *  probed at run start). Another engine mounts them in `.agents/skills`: `agentNames` maps each one's
 *  qualifiedName to the name it would get there. */
async function skillRunPreview(target, { optOut = [], engine = 'claude' } = {}) {
  const team = await skillTeamFor(target);
  const result = await runSkillResolve.resolveSkillRegistry({
    surface: 'pipeline', targets: [target], teams: { [target.kind === 'project' ? target.key : `ws:${target.id}`]: team },
    optOut, skillCap: runSkillResolve.SKILL_CAP.pipeline,
  });
  if (engine !== 'claude') {
    const keys = new Set(target.kind === 'project' ? [target.key] : target.members.map((m) => m.key));
    const dirs = (await listProjects()).filter((p) => keys.has(p.key)).map((p) => p.path);
    const root = getProjectsRoot();
    if (root && path.resolve(root) !== path.resolve(os.homedir())) dirs.push(root);
    const agentNames = await previewSetSkillNames({ dirs, homeDir: os.homedir(),
      setSkills: result.mounted.map((m) => ({ key: m.qualifiedName, name: m.name, prefix: `${m.setSlug || m.pluginName}-` })) });
    return { result, team, blocked: null, agentNames };
  }
  const blocked = result.mounted.length && runSkillHost.skillHostFacts().sideloadDisabled ? 'sideload-disabled' : null;
  return { result, team, blocked };
}

const mcpWorkspaceTarget = (ws) => ({
  kind: 'workspace', id: ws.id, name: ws.name, rank: 0,
  members: ws.projectPaths.map((d) => ({ key: projectKey(d), name: path.basename(d) })),
});

/** The resolver target of a `{ projectKey } | { workspaceId }` body: undefined when malformed, null when unknown. */
async function mcpTargetOf(t) {
  if (!t || typeof t !== 'object') return undefined;
  if (typeof t.projectKey === 'string' && PROJECT_KEY_RE.test(t.projectKey) && t.workspaceId === undefined) {
    const p = (await listProjects()).find((x) => x.key === t.projectKey);
    return p ? { kind: 'project', key: p.key, name: p.name, rank: 0 } : null;
  }
  if (typeof t.workspaceId === 'string' && WORKSPACE_KEY_RE.test(t.workspaceId) && t.projectKey === undefined) {
    const ws = await readWorkspace(t.workspaceId);
    return ws ? mcpWorkspaceTarget(ws) : null;
  }
  return undefined;
}

/** One pipeline target through the resolver, its Team set from the policy cache; `opts` = the rest of the input. */
async function mcpResolve(target, opts = {}) {
  const project = target.kind === 'project';
  const team = await cachedTeamFor(project ? { projectKey: target.key } : { workspaceId: target.id });
  const result = await resolveRegistry({ surface: 'pipeline', targets: [target], teams: { [project ? target.key : `ws:${target.id}`]: team }, ...opts });
  return { result, team };
}

/** What a run on the target would start (§5.6: `models` sets the tool-name limit). */
async function mcpRunPreview(target, { optOut = [], models = [] } = {}) {
  const [{ result, team }, catalog] = await Promise.all([mcpResolve(target, { optOut, toolNameLimit: toolNameLimitFor(models) }), loadCatalog()]);
  return { result, catalog, team };
}

/** The opt-out entries that are memberships of the target's sets (unknown ones are dropped). A
 *  registry fault keeps the list as sent: it must not block the run, whose own resolution matches
 *  the opt-out by exact key (and adds nothing when it fails too). */
async function knownMcpOptOut(list, target) {
  if (!list.length) return list;
  let result, skills;
  // Why: On a fault keep the opt-outs as sent: without them the run starts servers the person turned off.
  try { [{ result }, { result: skills }] = await Promise.all([mcpResolve(target), skillRunPreview(target)]); } catch { return list; }
  const known = new Set([...result.copies, ...result.skipped].map((m) => `${m.setId}|${m.serverId}`));
  for (const m of skills.mounted) known.add(`${m.setId}|${m.id}`);
  for (const s of skills.skipped) known.add(`${s.setId}|${s.skillId}`);
  return list.filter((k) => known.has(k));
}

return { parseMcpOptOut, skillRunPreview, mcpWorkspaceTarget, mcpTargetOf, mcpRunPreview, knownMcpOptOut };
}
