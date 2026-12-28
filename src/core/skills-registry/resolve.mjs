import { RESERVED_SKILL_NAMES, SKILL_NAME_MAX, SKILL_NAME_RE, parseSkillId } from './ids.mjs';
import { loadSkillCatalog } from './catalog.mjs';
import { skillHostFacts } from './host.mjs';
import { collectSets, pluginNameFor, teamSkillMembers } from '../mcp/sets.mjs';
import { readMcpStore } from '../mcp/store.mjs';
import { cachedTeamFor, requiredSkillsOf } from '../mcp/registry.mjs';

export { pluginNameFor, requiredSkillsOf, teamSkillMembers };

export const SKILL_CAP = Object.freeze({ pipeline: 24, ask: 12 });

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byKeys = (...keys) => (a, b) => { for (const k of keys) { const d = cmp(k(a), k(b)); if (d) return d; } return 0; };
const validSkillName = (n) => typeof n === 'string' && n.length <= SKILL_NAME_MAX && SKILL_NAME_RE.test(n) && !RESERVED_SKILL_NAMES.includes(n);
const isSkillRef = (r) => !!r && typeof r === 'object' && typeof r.skill === 'string';

function teamsInput(teams) {
  const out = Object.create(null);
  for (const [key, t] of Object.entries(teams ?? {})) {
    if (!t || typeof t !== 'object' || typeof t.home !== 'string') continue;
    const all = Array.isArray(t.required) ? t.required : [];
    const split = !Array.isArray(t.requiredSkills);
    out[key] = { home: t.home, required: split ? all.filter((r) => !isSkillRef(r)) : all,
      requiredSkills: split ? all.filter(isSkillRef) : t.requiredSkills };
  }
  return out;
}

export function pluginNamesFor(sets, store = {}, takenPluginNames = []) {
  const installed = [...new Set((Array.isArray(takenPluginNames) ? takenPluginNames : []).filter((n) => typeof n === 'string'))];
  const storeSets = store?.sets ?? {};
  const storeTeams = store?.teams ?? {};
  const persisted = new Map([['general', { id: 'general', slug: null }]]);
  for (const [id, s] of Object.entries(storeSets)) if (id !== 'general') persisted.set(id, { id, slug: s?.slug ?? null });
  for (const t of Object.values(storeTeams)) if (typeof t?.id === 'string') persisted.set(t.id, { id: t.id, slug: t.slug ?? null });
  const slugs = [...Object.values(storeSets), ...Object.values(storeTeams)].map((s) => s?.slug).filter((s) => typeof s === 'string');
  const names = new Map();
  const given = new Set();
  for (const group of [[...persisted.values()], sets.filter((s) => !persisted.has(s.id))]) {
    const later = [];
    for (const set of [...group].sort(byKeys((s) => s.id))) {
      const r = pluginNameFor(set, installed);
      if (!r.renamed && !given.has(r.pluginName)) { names.set(set.id, r); given.add(r.pluginName); } else later.push(set);
    }
    for (const set of later) {
      const { pluginName } = pluginNameFor(set, [...installed, ...slugs, ...given]);
      names.set(set.id, { pluginName, renamed: true });
      given.add(pluginName);
    }
  }
  return new Map(sets.map((s) => [s.id, names.get(s.id)]));
}

export function resolveSkillSets({
  surface, targets = [], teams = {}, store, optOut = [], off = { sets: [], members: [] }, takenPluginNames = [],
  skillCap = SKILL_CAP[surface],
}) {
  const ask = surface === 'ask';
  const cap = Number.isSafeInteger(skillCap) && skillCap >= 0 ? skillCap : (ask ? SKILL_CAP.ask : SKILL_CAP.pipeline);
  const catalogList = Array.isArray(store?.catalog) ? store.catalog : [];
  const catalog = new Map(catalogList.map((e) => [e.id, e]));
  const snap = { sets: {}, teams: {}, projects: {}, ...store, catalog: catalogList, skillCatalog: catalogList };
  const sets = collectSets({ ask, targets, teams: teamsInput(teams), store: snap });
  const names = pluginNamesFor([...sets.values()], snap, takenPluginNames);
  const opted = new Set(ask ? [] : optOut);
  const offSets = new Set(ask ? off?.sets ?? [] : []);
  const offMembers = new Set(ask ? off?.members ?? [] : []);
  const nameOf = (skillId) => catalog.get(skillId)?.name ?? parseSkillId(skillId)?.name ?? skillId;

  const memberships = [];
  for (const set of sets.values()) {
    const seen = new Set();
    for (const k of Array.isArray(set.skills) ? set.skills : []) {
      if (!k || typeof k.skillId !== 'string' || seen.has(k.skillId)) continue;
      seen.add(k.skillId);
      memberships.push({ set, skillId: k.skillId, team: k.team === true, consent: k.consent ?? null, enabled: k.enabled === true });
    }
  }
  const keepGroup = (set) => (set.group === 'set' ? 0 : set.group === 'team' ? 1 : 2);
  memberships.sort(byKeys((m) => keepGroup(m.set), (m) => (m.set.group === 'set' ? m.set.rank : 0), (m) => m.set.name,
    (m) => m.set.id, (m) => nameOf(m.skillId), (m) => m.skillId));

  const skipped = [];
  const skip = (m, reason) => {
    const { pluginName } = names.get(m.set.id);
    const name = nameOf(m.skillId);
    skipped.push({ setId: m.set.id, setName: m.set.name, pluginName, qualifiedName: `${pluginName}:${name}`, skillId: m.skillId, name, reason });
  };
  const kept = [];
  const namesBySet = new Map();
  for (const m of memberships) {
    const entry = catalog.get(m.skillId);
    const key = `${m.set.id}|${m.skillId}`;
    const reason = !entry ? 'missing-skill'
      : entry.pluginEnabled === false ? 'plugin-disabled'
      : entry.valid === false || !validSkillName(entry.name) || typeof entry.dir !== 'string' ? 'invalid-skill'
      : m.team && !m.consent ? 'needs-consent'
      : !m.enabled ? 'off'
      : opted.has(key) ? 'opted-out'
      : offSets.has(m.set.id) || offMembers.has(key) ? 'chat-off' : null;
    if (reason) { skip(m, reason); continue; }
    const taken = namesBySet.get(m.set.id) ?? new Set();
    if (taken.has(entry.name)) { skip(m, 'name-taken'); continue; }
    namesBySet.set(m.set.id, taken.add(entry.name));
    kept.push({ m, entry });
  }
  for (const k of kept.slice(cap)) skip(k.m, 'cap');

  const mounted = kept.slice(0, cap).map(({ m, entry }) => {
    const { pluginName } = names.get(m.set.id);
    return {
      id: m.skillId, name: entry.name, qualifiedName: `${pluginName}:${entry.name}`, pluginName,
      setId: m.set.id, setName: m.set.name, setSlug: m.set.slug ?? null, dir: entry.dir,
      projects: [...m.set.projects].sort(), description: entry.description ?? '', plugin: entry.plugin ?? null,
    };
  }).sort(byKeys((x) => x.qualifiedName, (x) => x.setId));
  const plugins = [];
  for (const x of mounted) {
    let p = plugins.find((q) => q.setId === x.setId);
    if (!p) plugins.push((p = { setId: x.setId, setName: x.setName, pluginName: x.pluginName, renamedPlugin: names.get(x.setId).renamed, skills: [] }));
    p.skills.push(x.name);
  }
  const pickerGroup = (set) => (set.group === 'general' ? 0 : set.group === 'set' ? 1 : 2);
  return {
    mounted,
    plugins: plugins.sort(byKeys((p) => p.pluginName)),
    skipped: skipped.sort(byKeys((x) => x.setId, (x) => x.skillId)),
    sets: [...sets.values()]
      .sort(byKeys(pickerGroup, (x) => (x.group === 'set' ? x.rank : 0), (x) => x.name, (x) => x.id))
      .map((x) => ({
        id: x.id, name: x.name, group: x.group,
        routes: [...x.routes].sort(byKeys(([, r]) => r.rank, ([p]) => p)).map(([project, r]) => ({ project, route: r.route })),
        skills: memberships.filter((m) => m.set === x).length,
        started: mounted.filter((s) => s.setId === x.id).length,
        pluginName: names.get(x.id).pluginName, renamedPlugin: names.get(x.id).renamed,
      })),
  };
}

const emptySkills = (extra) => ({ mounted: [], plugins: [], skipped: [], sets: [], ...extra });
const storeOf = (snap, catalog) => ({ catalog, sets: snap.sets, teams: snap.teams, projects: snap.projects });
const blockedBy = (facts) => (facts.sideloadDisabled ? 'sideload-disabled' : null);

export async function resolveSkillRegistry(opts = {}, { readStore = readMcpStore, loadSkills = loadSkillCatalog, hostFacts = skillHostFacts } = {}) {
  const snap = await readStore();
  if (snap.newer) return emptySkills({ newer: true, blocked: null });
  const facts = hostFacts();
  const catalog = await loadSkills();
  return { ...resolveSkillSets({ ...opts, store: storeOf(snap, catalog), takenPluginNames: facts.installedPluginNames }),
    newer: false, blocked: blockedBy(facts) };
}

export function cachedSkillTeamFor(target, deps = {}) {
  return cachedTeamFor(target, deps);
}
