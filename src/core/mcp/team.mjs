import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from './definitions.mjs';
import { teamRecord, assignBaseNames } from './identity.mjs';
import { teamMembers, requiredOf, requiredSkillsOf, skipReasonText } from './registry.mjs';
import { teamSkillMembers } from './sets.mjs';
import { resolveSet } from './views.mjs';
import { readMcpStore, setTeamState, putPolicyServer, forgetTeamState, migrateServerFields, setTeamSkillState, McpStoreError } from './store.mjs';
import { loadCatalog } from './catalog.mjs';
import { cachedPolicyHomes, unreadablePolicyHomes } from '../policy/cache.mjs';
import { mcpListComplete, skillsListComplete } from '../policy/registry.mjs';
import { skillIdOf, SKILL_ID_RE } from '../skills-registry/ids.mjs';
import { loadSkillCatalog } from '../skills-registry/catalog.mjs';
import { SKILL_LIMITS } from '../skills-registry/inspect.mjs';
import { skillSkipReasonText } from '../skills-registry/texts.mjs';

const own = (m, k) => (m != null && Object.hasOwn(m, k) ? m[k] : undefined);

export function consentHash(entry, values) { return sha256Hex(canonicalJson({ entry, values })); }

const defOf = ({ name, values, ...def }) => def;
export function entryHash(e) {
  return consentHash(e.plugin ? { plugin: e.plugin, server: e.server } : defOf(e), e.values ?? {});
}

export function serverIdOf(home, e) { return e.plugin ? `plugin:${e.plugin}/${e.server}` : `policy:${home}/${e.name}`; }

export function seedValues(state, policyValues) {
  const values = { ...state.values }; const seeded = { ...state.seeded };
  for (const [k, v] of Object.entries(policyValues)) {
    if (!Object.hasOwn(values, k) || (Object.hasOwn(seeded, k) && values[k] === seeded[k])) values[k] = v;
    seeded[k] = v;
  }
  return { values, seeded };
}

export function teamRows({ slug, sha, doc }, { catalog, snapshot, pluginStates, ...host }) {
  const required = requiredOf(doc);
  const rec = own(snapshot.teams, slug) ?? teamRecord(slug, { takenSlugs: [] });
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const members = new Map(teamMembers(slug, required, catalog, rec.members ?? {}).map((m) => [m.serverId, m.state]));
  const res = resolveSet({ ...host, snapshot, catalog, setId: rec.id, team: { home: slug, required } });
  const bases = { ...snapshot.bases };
  for (const c of catalog) if (!Object.hasOwn(bases, c.id)) bases[c.id] = c.base;
  return required.map((e) => {
    const serverId = serverIdOf(slug, e);
    const hit = byId.get(serverId) ?? null;
    const st = members.get(serverId) ?? null;
    const hash = entryHash(e);
    const pluginOk = !e.plugin || own(pluginStates, e.plugin) === 'ok';
    const skip = res.skipped.find((x) => x.serverId === serverId) ?? null;
    const missing = skip?.reason.startsWith('missing:') ? hit.def.fields.find((f) => f.key === skip.reason.slice(8)) ?? null : null;
    let state;
    if (!hit) state = e.plugin ? 'needs-plugin' : 'not-installed';
    else if (!pluginOk) state = 'needs-plugin';
    else if (!st.consent) state = 'never-consented';
    else if (st.consent !== hash) state = 'changed';
    else if (!st.enabled) state = 'off';
    else if (skip) state = 'skipped';
    else state = 'ok';
    const def = e.plugin ? hit?.def ?? null : defOf(e);
    return {
      home: slug, sha, setId: rec.id, setName: rec.name, serverId, name: e.plugin ? e.server : e.name, plugin: e.plugin ?? null,
      type: def?.type ?? null, state, working: res.copies.some((c) => c.serverId === serverId), hash,
      field: missing ? missing.label : null, problem: state === 'skipped' ? skipReasonText(skip, catalog) : null, base: hit ? hit.base : assignBaseNames(bases, [serverId])[serverId],
      def, values: e.values ?? {},
      before: state === 'changed' ? { def: hit.def, values: st.seeded } : null,
      running: e.plugin ? { plugin: e.plugin, server: e.server } : hit ? { name: e.name, ...hit.def } : null,
    };
  });
}

async function forgetUnlisted(home, cached, snap) {
  const team = own(snap.teams, home);
  const gone = [];
  if (mcpListComplete(cached.warnings)) {
    const listed = new Set(requiredOf(cached.doc).map((e) => serverIdOf(home, e)));
    gone.push(...Object.keys(team?.members ?? {}).filter((id) => !listed.has(id)));
  }
  if (skillsListComplete(cached.warnings)) {
    const listed = new Set(requiredSkillsOf(cached.doc).map(skillIdOfEntry));
    gone.push(...Object.keys(team?.skills ?? {}).filter((id) => !listed.has(id)));
  }
  if (gone.length) await forgetTeamState(home, gone);
}

export async function teamAction(action, home, serverId, { expectHash }) {
  const cached = cachedPolicyHomes().find((h) => h.slug === home);
  if (!cached) throw new McpStoreError(404, `no project here follows ${home}`);
  const required = requiredOf(cached.doc);
  const snap = await readMcpStore();
  await forgetUnlisted(home, cached, snap);
  const entry = required.find((e) => serverIdOf(home, e) === serverId);
  if (!entry) throw new McpStoreError(404, `${serverId} is not required by ${home}`);
  const hash = entryHash(entry);
  if (expectHash !== hash) throw new McpStoreError(409, 'the team definition changed, review it again');
  const hit = (await loadCatalog(snap)).find((c) => c.id === serverId);
  const st = own(own(snap.teams, home)?.members, serverId) ?? null;
  if (action === 'install' && (entry.plugin || hit)) throw new McpStoreError(409, entry.plugin ? `${entry.server} comes with plugin ${entry.plugin}` : `${entry.name} is already installed`);
  if (action !== 'install' && !hit) throw new McpStoreError(409, `${serverId} is not installed`);
  if (action === 'turn-on' && st?.consent && st.consent !== hash) throw new McpStoreError(409, 'the team definition changed; Update it first');
  if (action === 'update' && !(st?.consent && st.consent !== hash)) throw new McpStoreError(409, 'nothing to update');
  let replaced = false;
  if (!entry.plugin) {
    const key = `${home}/${entry.name}`;
    const stored = own(snap.policy, key);
    if (stored?.hash !== hash) {
      await putPolicyServer(key, { def: defOf(entry), hash });
      if (stored) { await migrateServerFields(serverId, stored.def, defOf(entry)); replaced = true; }
    }
  }
  const cur = own(own((await readMcpStore()).teams, home)?.members, serverId) ?? { enabled: false, values: {}, seeded: {}, consent: null };
  const nonSecret = new Set((entry.plugin ? hit.def : defOf(entry)).fields.filter((f) => !f.secret).map((f) => f.key));
  const seeds = Object.fromEntries(Object.entries(entry.values ?? {}).filter(([k]) => nonSecret.has(k)));
  await setTeamState(home, serverId, { ...seedValues(cur, seeds), consent: hash, ...(action === 'update' ? {} : { enabled: true }) });
  const setId = (own(snap.teams, home) ?? teamRecord(home, { takenSlugs: [] })).id;
  const t = await import('./test.mjs');
  if (action === 'update' || replaced) void t.retestServers((id) => id === serverId);
  else t.retestInBackground([`${setId}|${serverId}`]);
  return { setId, serverId };
}

export async function teamForget(home) {
  const cached = cachedPolicyHomes().find((h) => h.slug === home);
  if (cached ? !mcpListComplete(cached.warnings) : unreadablePolicyHomes().has(home)) {
    throw new McpStoreError(409, `this Worca cannot read every MCP server the policy of ${home} lists; nothing was removed`);
  }
  if (cached && !skillsListComplete(cached.warnings)) {
    throw new McpStoreError(409, `this Worca cannot read every skill the policy of ${home} lists; nothing was removed`);
  }
  if (!cached || (!requiredOf(cached.doc).length && !requiredSkillsOf(cached.doc).length)) return forgetTeamState(home);
  return forgetUnlisted(home, cached, await readMcpStore());
}

export function skillConsentHash({ plugin, skill }) { return sha256Hex(canonicalJson({ plugin, skill })); }

export function isTeamSkillId(id) { return typeof id === 'string' && SKILL_ID_RE.test(id) && id.startsWith('skill:plugin:'); }

const skillIdOfEntry = (e) => skillIdOf({ source: 'plugin', plugin: e.plugin, name: e.skill });

export function teamSkillRows({ slug, sha, doc }, { catalog, snapshot, pluginStates }) {
  const required = requiredSkillsOf(doc);
  const rec = own(snapshot.teams, slug) ?? teamRecord(slug, { takenSlugs: [] });
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const members = new Map(teamSkillMembers(slug, required, catalog, rec.skills ?? {}).map((m) => [m.skillId, m.state]));
  return required.map((e) => {
    const skillId = skillIdOfEntry(e);
    const hit = byId.get(skillId) ?? null;
    const st = members.get(skillId) ?? null;
    const hash = skillConsentHash(e);
    const consented = st?.consent === hash;
    const on = consented && st.enabled === true && !st.pending;
    let state; let problem = null;
    if (own(pluginStates, e.plugin) !== 'ok') state = 'needs-plugin';
    else if (!hit) { state = 'skipped'; problem = `${e.plugin} does not ship a skill named ${e.skill}`; }
    else if (!hit.valid) {
      state = 'skipped';
      problem = skillSkipReasonText({ setId: rec.id, setName: rec.name, skillId, name: e.skill, reason: 'invalid-skill' });
    } else if (!consented) state = 'never-consented';
    else if (!on) state = 'off';
    else state = 'ok';
    const working = !!hit && hit.pluginEnabled !== false && hit.valid === true && on;
    return {
      home: slug, sha, setId: rec.id, setName: rec.name, skillId, name: e.skill, plugin: e.plugin, state, working, hash, problem,
      code: hit?.code ?? null, files: hit?.files ?? 0, bytes: hit?.bytes ?? 0, scripts: hit?.scripts ?? [], shellBlocks: hit?.shellBlocks ?? 0,
      description: hit?.description ?? '',
    };
  });
}

function cachedSkillEntry(home, skillId) {
  if (!isTeamSkillId(skillId)) throw new McpStoreError(400, 'skillId must be a plugin skill id');
  const cached = cachedPolicyHomes().find((h) => h.slug === home);
  if (!cached) throw new McpStoreError(404, `no project here follows ${home}`);
  return { cached, entry: requiredSkillsOf(cached.doc).find((e) => skillIdOfEntry(e) === skillId) ?? null };
}

export async function teamSkillAction(action, home, skillId, { expectHash }) {
  if (action !== 'turn-on') throw new McpStoreError(400, `unknown Team skill action ${action}`);
  const { cached, entry } = cachedSkillEntry(home, skillId);
  const snap = await readMcpStore();
  await forgetUnlisted(home, cached, snap);
  if (!entry) throw new McpStoreError(404, `${skillId} is not required by ${home}`);
  const hash = skillConsentHash(entry);
  if (expectHash !== hash) throw new McpStoreError(409, 'the team definition changed, review it again');
  if (!(await loadSkillCatalog()).some((c) => c.id === skillId)) throw new McpStoreError(409, `${skillId} is not installed`);
  await setTeamSkillState(home, skillId, { consent: hash, enabled: true });
  return { setId: (own(snap.teams, home) ?? teamRecord(home, { takenSlugs: [] })).id, skillId };
}

export async function teamSkillConsent(home, skillId) {
  const { cached, entry } = cachedSkillEntry(home, skillId);
  if (!entry) throw new McpStoreError(404, `${skillId} is not required by ${home}`);
  const hit = (await loadSkillCatalog()).find((c) => c.id === skillId);
  if (!hit) throw new McpStoreError(409, `${skillId} is not installed`);
  const rec = own((await readMcpStore()).teams, home) ?? teamRecord(home, { takenSlugs: [] });
  let skillMd = '';
  try {
    const file = join(hit.dir, 'SKILL.md');
    const st = lstatSync(file);
    if (st.isFile() && st.size <= SKILL_LIMITS.fileBytes) skillMd = readFileSync(file, 'utf8');
  } catch {}
  return {
    home, sha: cached.sha ?? null, setId: rec.id, setName: rec.name, skillId, name: entry.skill, plugin: entry.plugin,
    hash: skillConsentHash(entry), code: hit.code ?? null, description: hit.description ?? '', files: hit.files, bytes: hit.bytes,
    scripts: hit.scripts, shellBlocks: hit.shellBlocks, allowedTools: hit.frontmatter?.allowedTools ?? null,
    hooks: hit.frontmatter?.hooks === true, pluginRootRefs: hit.frontmatter?.pluginRootRefs === true, skillMd,
  };
}
