import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { worcaHome } from '../projects.mjs';
import { PROJECT_KEY_RE } from '../store.mjs';
import { withLock } from '../metrics/lock.mjs';
import { writeJsonAtomic } from '../json-atomic.mjs';
import { validateMcpDefinition, screenNonSecretValue, canonicalJson, sha256Hex, defDigest, MCP_ENV_VAR_RE, URL_SAFE_SECRET_RE, SETS_API_NOUNS } from './definitions.mjs';
import { parseSkillId, SKILL_ID_RE } from '../skills-registry/ids.mjs';
import { assignBaseNames, newSetId, slugFor, teamRecord, teamRecordsFor } from './identity.mjs';
import { isVaultRef, ownerField } from '../secrets/refs.mjs';

export class McpStoreError extends Error {
  constructor(status, message, code) {
    super(message); this.name = 'McpStoreError'; this.status = status; this.expose = true;
    if (code !== undefined) this.code = code;
  }
}
const vaultRefusal = (err) => (err?.name === 'SettingsVaultError'
  ? new McpStoreError(err.code === 'VAULT_REF_REFUSED' ? 400 : 503, err.message, err.code) : err);
const fail = (status, message, code) => { throw new McpStoreError(status, message, code); };
const NEEDS_NEWER = 'MCP registry files need a newer Worca';

export function mcpDir() { return join(worcaHome(), 'mcp'); }
export const toolNameOf = (t) => (typeof t === 'string' ? t : t && typeof t.name === 'string' ? t.name : '');

const FILES = ['servers', 'sets', 'secrets', 'tests'];
const map = () => Object.create(null);
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const orMap = (v) => (isMap(v) ? v : map());
const isTeamId = (id) => id.startsWith('team-');
const nullProto = (k, v) => (isMap(v) ? Object.assign(Object.create(null), v) : v);
const isRef = (v) => isMap(v) && typeof v.field === 'string';
const dropNonMaps = (obj) => {
  let hit = false;
  for (const [k, v] of Object.entries(obj)) if (!isMap(v)) { delete obj[k]; hit = true; }
  return hit;
};
const text = (v) => v === undefined || typeof v === 'string';
const secretOk = (r) => ((typeof r.value === 'string' && r.value !== '') || (isMap(r.value) && typeof r.value.$env === 'string')) && text(r.updatedAt);
const toolOk = (x) => typeof x === 'string' || (isMap(x) && typeof x.name === 'string');
const testOk = (t) => (t.tools === undefined || (Array.isArray(t.tools) && t.tools.every(toolOk)))
  && (t.toolDefs === undefined || (Array.isArray(t.toolDefs) && t.toolDefs.every((x) => isMap(x) && typeof x.name === 'string')))
  && text(t.at) && text(t.fingerprint) && (t.error === null || text(t.error));

const damaged = (name) => fail(409, `MCP registry file mcp/${name}.json is damaged; fix it or remove it`);
function readJson(name, strict) {
  let text;
  try { text = readFileSync(join(mcpDir(), `${name}.json`), 'utf8'); } catch (e) {
    if (strict && e.code !== 'ENOENT') fail(409, `MCP registry file mcp/${name}.json cannot be read (${e.code || 'error'})`, e.code);
    return map();
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let v = null;
  try { v = JSON.parse(text, nullProto); } catch {}
  if (isMap(v)) return v;
  if (strict && name !== 'tests') damaged(name);
  return map();
}

const skillNameOf = (id) => parseSkillId(id)?.name ?? null;
function readSetSkills(set) {
  if (set.skills === undefined) return;
  const ids = new Set();
  const names = new Set();
  const kept = Array.isArray(set.skills) ? set.skills.filter((k) => {
    if (!isMap(k) || typeof k.skill !== 'string' || ids.has(k.skill)) return false;
    const name = skillNameOf(k.skill);
    if (name !== null && names.has(name)) return false;
    ids.add(k.skill);
    if (name !== null) names.add(name);
    return true;
  }) : [];
  if (kept.length) set.skills = kept; else delete set.skills;
}
function readTeamSkills(t) {
  if (t.skills === undefined) return;
  if (isMap(t.skills)) dropNonMaps(t.skills);
  if (!isMap(t.skills) || !Object.keys(t.skills).length) delete t.skills;
}

function live(s, setId, serverId) {
  if (isTeamId(setId)) return Object.values(s.teams).some((t) => t.id === setId && Object.hasOwn(t.members, serverId));
  return Object.hasOwn(s.sets, setId) && s.sets[setId].members.some((m) => m.server === serverId);
}

function load(strict = false) {
  const f = Object.fromEntries(FILES.map((n) => [n, readJson(n, strict)]));
  const newer = FILES.some((n) => ['number', 'string'].includes(typeof f[n].schema) && Number(f[n].schema) > 1);
  const [servers, sets, secrets, tests] = FILES.map((n) => (newer ? map() : f[n]));
  if (strict && !newer) {
    for (const [n, k] of [['servers', 'bases'], ['servers', 'manual'], ['servers', 'policy'], ['sets', 'sets'], ['sets', 'teams'],
      ['sets', 'projects'], ['sets', 'retired'], ['secrets', 'sets']]) {
      const v = f[n][k];
      if (v !== undefined && !(k === 'retired' ? Array.isArray(v) : isMap(v))) damaged(n);
    }
  }
  const s = {
    newer,
    bases: orMap(servers.bases), manual: orMap(servers.manual), policy: orMap(servers.policy),
    sets: orMap(sets.sets), retired: Array.isArray(sets.retired) ? sets.retired.filter((id) => typeof id === 'string') : [],
    teams: orMap(sets.teams), projects: orMap(sets.projects),
    secrets: orMap(secrets.sets), tests: orMap(tests.tests),
  };
  for (const [id, base] of Object.entries(s.bases)) if (typeof base !== 'string') delete s.bases[id];
  dropNonMaps(s.manual);
  for (const [key, p] of Object.entries(s.policy)) if (!isMap(p) || !isMap(p.def)) delete s.policy[key];
  dropNonMaps(s.sets);
  for (const [id, set] of Object.entries(s.sets)) {
    if (typeof set.name !== 'string') set.name = id === 'general' ? 'General' : id;
    const seen = new Set();
    set.members = Array.isArray(set.members) ? set.members.filter((m) => isMap(m) && typeof m.server === 'string' && !seen.has(m.server) && seen.add(m.server)) : [];
    for (const m of set.members) m.values = orMap(m.values);
    readSetSkills(set);
  }
  if (!Object.hasOwn(s.sets, 'general')) s.sets.general = { name: 'General', members: [] };
  dropNonMaps(s.teams);
  for (const t of Object.values(s.teams)) {
    t.members = orMap(t.members);
    dropNonMaps(t.members);
    for (const st of Object.values(t.members)) { st.values = orMap(st.values); st.seeded = orMap(st.seeded); }
    readTeamSkills(t);
  }
  const slugs = [...Object.values(s.sets), ...Object.values(s.teams)].map((x) => x.slug).filter((x) => typeof x === 'string' && x);
  for (const [id, set] of Object.entries(s.sets)) {
    if (id === 'general') { if (typeof set.slug !== 'string') delete set.slug; }
    else if (typeof set.slug !== 'string' || !set.slug) slugs.push(set.slug = slugFor({ setId: id, source: id }, slugs));
  }
  for (const [home, t] of Object.entries(s.teams)) {
    if (typeof t.id === 'string' && typeof t.slug === 'string' && t.slug && typeof t.name === 'string') continue;
    const rec = teamRecord(home, { takenSlugs: slugs });
    if (typeof t.id !== 'string') t.id = rec.id;
    if (typeof t.slug !== 'string' || !t.slug) slugs.push(t.slug = rec.slug);
    if (typeof t.name !== 'string') t.name = rec.name;
  }
  dropNonMaps(s.projects);
  for (const p of Object.values(s.projects)) {
    p.sets = Array.isArray(p.sets) ? p.sets.filter((id) => typeof id === 'string') : [];
    if (typeof p.includeGeneral !== 'boolean') delete p.includeGeneral;
  }
  const orphans = { secrets: dropNonMaps(s.secrets), tests: dropNonMaps(s.tests) };
  for (const [setId, bySet] of Object.entries(s.secrets)) {
    if (dropNonMaps(bySet)) orphans.secrets = true;
    for (const [serverId, entry] of Object.entries(bySet)) {
      if (dropNonMaps(entry)) orphans.secrets = true;
      for (const [k, r] of Object.entries(entry)) if (!secretOk(r)) { delete entry[k]; orphans.secrets = true; }
      if (!Object.keys(entry).length || !live(s, setId, serverId)) { delete bySet[serverId]; orphans.secrets = true; }
    }
    if (!Object.keys(bySet).length) { delete s.secrets[setId]; orphans.secrets = true; }
  }
  for (const key of Object.keys(s.tests)) {
    const i = key.indexOf('|');
    if (i < 0 || !testOk(s.tests[key]) || !live(s, key.slice(0, i), key.slice(i + 1))) { delete s.tests[key]; orphans.tests = true; }
  }
  return { s, orphans };
}

export async function readMcpStore() { return load().s; }

function fileOf(name, s) {
  if (name === 'servers') return { manual: s.manual, policy: s.policy, bases: s.bases };
  if (name === 'sets') {
    const sets = { ...s.sets };
    if (!sets.general.members.length && !sets.general.skills?.length) delete sets.general;
    return { sets, retired: s.retired, teams: s.teams, projects: s.projects };
  }
  return name === 'secrets' ? { sets: s.secrets } : { tests: s.tests };
}

export const mcpSecretField = (serverId, key) => ownerField([serverId, key]);

function secretRefs(raw) {
  const out = [];
  for (const bySet of Object.values(orMap(raw?.sets))) {
    for (const [serverId, entry] of Object.entries(orMap(bySet))) {
      for (const [k, r] of Object.entries(orMap(entry))) if (isMap(r) && isVaultRef(r.value)) out.push({ ref: r.value, field: mcpSecretField(serverId, k) });
    }
  }
  return out;
}

async function vaultGate() {
  const { secretVaultEnabled, vaultInUse } = await import('../secrets/flag.mjs');
  if (!vaultInUse()) return null;
  const { assertVaultLockFree } = await import('../secrets/vault.mjs');
  assertVaultLockFree('mcp');
  return { vault: await import('../secrets/store-vault.mjs'), sealing: secretVaultEnabled() };
}

let queue = Promise.resolve();
const holding = new AsyncLocalStorage();

export function withMcpLock(fn, lockOpts) {
  if (holding.getStore()?.active) return Promise.reject(new Error('withMcpLock: MCP store operations never nest'));
  const gate = vaultGate();
  const prior = queue;
  const run = gate.then((g) => prior.then(() => withLock(join(mcpDir(), '.lock'), () => {
    const hold = { active: true };
    return holding.run(hold, async () => {
      const vault = g?.vault ?? null;
      try {
        const before = vault ? secretRefs(readJson('secrets', true)) : null;
        const { s, orphans } = load(true);
        if (s.newer) fail(409, NEEDS_NEWER);
        const tx = {
          snapshot: s,
          vault,
          sealing: !!g?.sealing,
          write: async (name, obj = fileOf(name, s)) => {
            if (!hold.active) throw new Error('withMcpLock: tx.write after the lock was released');
            writeJsonAtomic(join(mcpDir(), `${name}.json`), { schema: 1, ...obj }, { mode: 0o600 });
          },
        };
        if (orphans.secrets) await tx.write('secrets');
        if (orphans.tests) await tx.write('tests');
        const out = await fn(tx);
        if (vault) {
          const after = secretRefs(readJson('secrets', true));
          const dropped = vault.refsDropped(before, after);
          if (dropped.length || before.length || after.length) {
            const held = () => new Set(secretRefs(readJson('secrets', true)).map((r) => r.ref));
            await vault.releaseStoreRefs('mcp', dropped, { stillReferenced: (ref) => held().has(ref), sweep: true });
          }
        }
        return out;
      } finally { hold.active = false; }
    });
  }, lockOpts)));
  queue = run.catch(() => {});
  return run.catch((e) => { throw e?.code === 'LOCK_TIMEOUT' ? new McpStoreError(503, 'MCP registry is busy') : e; });
}

function literalRecords(s) {
  const out = [];
  for (const [setId, bySet] of Object.entries(s.secrets)) {
    for (const [serverId, entry] of Object.entries(bySet)) {
      for (const [key, rec] of Object.entries(entry)) {
        if (typeof rec.value === 'string' && rec.value && !isVaultRef(rec.value)) out.push({ setId, serverId, key, rec });
      }
    }
  }
  return out;
}

export function mcpSecretLiteralCount() {
  return literalRecords(load().s).length;
}

export function migrateMcpSecretLiterals(move, { beforeWrite = () => {} } = {}) {
  return withMcpLock(async (tx) => {
    const found = literalRecords(tx.snapshot);
    if (!found.length) return { moved: 0, left: 0, names: [] };
    const refs = await move(found.map((f) => ({ field: mcpSecretField(f.serverId, f.key), value: f.rec.value })));
    let moved = 0;
    const names = [];
    found.forEach((f, i) => {
      if (!isVaultRef(refs?.[i])) return;
      f.rec.value = refs[i];
      moved++;
      names.push({ set: setNameOf(tx.snapshot, f.setId), server: f.serverId, key: f.key });
    });
    if (moved) {
      beforeWrite();
      await tx.write('secrets');
    }
    return { moved, left: found.length - moved, names };
  });
}

export function mcpSecretRefs({ strict = false } = {}) {
  const { s } = load(strict);
  // Why: A newer file reads as empty: without this, the secrets export would find no
  // reference here and delete the vault that holds the only copy.
  if (strict && s.newer) fail(409, NEEDS_NEWER);
  const out = [];
  for (const [setId, bySet] of Object.entries(s.secrets)) {
    for (const [serverId, entry] of Object.entries(bySet)) {
      for (const [key, rec] of Object.entries(entry)) {
        if (isVaultRef(rec.value)) out.push({ ref: rec.value, field: mcpSecretField(serverId, key), set: setNameOf(s, setId), server: serverId, key });
      }
    }
  }
  return out;
}

const setNameOf = (s, setId) => String(s.sets?.[setId]?.name || setId);

export function restoreMcpSecretRefs(restore, { beforeWrite = () => {} } = {}) {
  return withMcpLock(async (tx) => {
    const found = [];
    for (const [setId, bySet] of Object.entries(tx.snapshot.secrets)) {
      for (const [serverId, entry] of Object.entries(bySet)) {
        for (const [key, rec] of Object.entries(entry)) if (isVaultRef(rec.value)) found.push({ setId, serverId, key, rec });
      }
    }
    if (!found.length) return { restored: 0, left: 0 };
    const values = await restore(found.map((f) => ({ field: mcpSecretField(f.serverId, f.key), ref: f.rec.value })));
    let restored = 0;
    found.forEach((f, i) => {
      const v = values?.[i];
      // Why: No text means the export did not read this secret (sealed since): writing null
      // would drop its reference, and the vault entry goes with it.
      if (typeof v !== 'string' || !v) return;
      f.rec.value = v;
      restored++;
    });
    if (restored) {
      beforeWrite();
      await tx.write('secrets');
    }
    return { restored, left: found.length - restored };
  });
}

const allSlugs = (s) => [...Object.values(s.sets), ...Object.values(s.teams)].map((x) => x.slug).filter(Boolean);
const takenIds = (s) => [...Object.keys(s.sets), ...Object.values(s.projects).flatMap((p) => p.sets), ...SETS_API_NOUNS];

function checkSetName(s, name, selfId) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || n.length > 40) fail(400, 'a set name is 1–40 characters');
  if (n.toLowerCase().startsWith('team · ')) fail(400, 'set names starting "Team · " are reserved');
  if (Object.entries(s.sets).some(([id, x]) => id !== selfId && x.name.toLowerCase() === n.toLowerCase())) fail(409, `a set named "${n}" already exists`);
  return n;
}

export async function createSet(name) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    const n = checkSetName(s, name);
    const id = newSetId(n, { taken: takenIds(s), retired: s.retired });
    const slug = slugFor({ setId: id, source: id }, allSlugs(s));
    s.sets[id] = { name: n, slug, members: [] };
    await tx.write('sets');
    return { id, name: n, slug };
  });
}

function userSet(s, id, verb) {
  if (id === 'general' || isTeamId(id)) fail(400, `${id === 'general' ? 'General' : 'a Team set'} cannot be ${verb}`);
  if (!Object.hasOwn(s.sets, id)) fail(404, `no MCP set "${id}"`);
  return s.sets[id];
}

export async function renameSet(id, name) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    userSet(s, id, 'renamed').name = checkSetName(s, name, id);
    await tx.write('sets');
  });
}

export async function deleteSet(id) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    userSet(s, id, 'deleted');
    delete s.sets[id];
    s.retired.push(id);
    for (const p of Object.values(s.projects)) if (Array.isArray(p.sets)) p.sets = p.sets.filter((x) => x !== id);
    await tx.write('sets');
    if (Object.hasOwn(s.secrets, id)) { delete s.secrets[id]; await tx.write('secrets'); }
    const tests = Object.keys(s.tests).filter((k) => k.startsWith(`${id}|`));
    for (const k of tests) delete s.tests[k];
    if (tests.length) await tx.write('tests');
  });
}

export async function duplicateSet(id, name, { team } = {}) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    let members;
    let skills;
    if (isTeamId(id)) {
      if (typeof team?.home !== 'string' || !Array.isArray(team.members)) fail(400, 'duplicating a Team set needs its home and members');
      const rec = Object.hasOwn(s.teams, team.home) ? s.teams[team.home] : null;
      if ((rec?.id ?? teamRecord(team.home).id) !== id) fail(404, `no Team set "${id}" for ${team.home}`);
      members = [...new Set(team.members)].map((server) => {
        const st = rec && Object.hasOwn(rec.members, server) ? rec.members[server] : null;
        return { server, enabled: st?.enabled === true, values: structuredClone(st?.values ?? {}), ...(st?.pending === true ? { pending: true } : {}) };
      });
      skills = [...new Set(Array.isArray(team.skills) ? team.skills : [])].map((skill) => {
        const st = rec?.skills && Object.hasOwn(rec.skills, skill) ? rec.skills[skill] : null;
        return { skill, enabled: st?.enabled === true && st.pending !== true };
      });
    } else {
      if (!Object.hasOwn(s.sets, id)) fail(404, `no MCP set "${id}"`);
      members = structuredClone(s.sets[id].members);
      skills = structuredClone(s.sets[id].skills ?? []);
    }
    const n = checkSetName(s, name);
    const newId = newSetId(n, { taken: takenIds(s), retired: s.retired });
    const slug = slugFor({ setId: newId, source: newId }, allSlugs(s));
    await persistBases(tx, members.map((m) => m.server));
    const from = Object.hasOwn(s.secrets, id) ? s.secrets[id] : map();
    const secrets = map();
    for (const m of members) if (Object.hasOwn(from, m.server)) secrets[m.server] = structuredClone(from[m.server]);
    if (tx.vault) await copyVaulted(tx, secrets);
    if (Object.keys(secrets).length) { s.secrets[newId] = secrets; await tx.write('secrets'); }
    s.sets[newId] = { name: n, slug, members, ...(skills.length ? { skills } : {}) };
    await tx.write('sets');
    return { id: newId, name: n, slug };
  });
}

async function copyVaulted(tx, secrets) {
  const refs = [];
  for (const [server, entry] of Object.entries(secrets)) {
    for (const [key, rec] of Object.entries(entry)) if (isVaultRef(rec.value)) refs.push({ server, key, rec });
  }
  if (!refs.length) return;
  let fresh;
  try {
    fresh = await tx.vault.copyStoreRefs('mcp', refs.map((r) => ({ ref: r.rec.value, field: mcpSecretField(r.server, r.key) })));
  } catch (err) { throw vaultRefusal(err); }
  refs.forEach((r, i) => {
    if (fresh[i]) { r.rec.value = fresh[i]; return; }
    delete secrets[r.server][r.key];
    if (!Object.keys(secrets[r.server]).length) delete secrets[r.server];
  });
}

export async function setProjectAssignment(projectKey, { sets, includeGeneral } = {}) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) fail(400, 'invalid project key');
    if (!Array.isArray(sets) || typeof includeGeneral !== 'boolean') fail(400, 'expected { sets: [set ids], includeGeneral: true|false }');
    const ids = [...new Set(sets)];
    for (const id of ids) {
      if (typeof id !== 'string') fail(400, 'sets must hold set ids');
      if (id === 'general' || !Object.hasOwn(s.sets, id)) fail(400, `"${id}" is not a set that can be assigned`);
    }
    s.projects[projectKey] = { sets: ids, includeGeneral };
    await tx.write('sets');
  });
}

async function persistBases(tx, ids) {
  const added = assignBaseNames(tx.snapshot.bases, ids);
  if (Object.keys(added).length) { Object.assign(tx.snapshot.bases, added); await tx.write('servers'); }
}

const newTeamState = () => ({ enabled: false, values: map(), seeded: map(), consent: null });
const ensureTeam = (s, home) => {
  if (!Object.hasOwn(s.teams, home)) s.teams[home] = { ...teamRecord(home, { takenSlugs: allSlugs(s) }), members: map() };
  return s.teams[home];
};

function setSecretsEntry(s, setId, serverId, entry) {
  if (Object.keys(entry).length) {
    if (!Object.hasOwn(s.secrets, setId)) s.secrets[setId] = map();
    s.secrets[setId][serverId] = entry;
  } else if (Object.hasOwn(s.secrets, setId)) {
    delete s.secrets[setId][serverId];
    if (!Object.keys(s.secrets[setId]).length) delete s.secrets[setId];
  }
}

export async function putMember(setId, serverId, { enabled, values, secrets } = {}, { team, def } = {}) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (!isMap(def) || !Array.isArray(def.fields)) fail(400, 'the server definition is required');
    if (enabled !== undefined && typeof enabled !== 'boolean') fail(400, 'enabled must be true or false');
    if (values !== undefined && !isMap(values)) fail(400, 'values must be an object');
    if (secrets !== undefined && !isMap(secrets)) fail(400, 'secrets must be an object');
    const fields = map();
    for (const f of def.fields) fields[f.key] = f;
    const home = isTeamId(setId) ? team?.home : null;
    let target;
    if (isTeamId(setId)) {
      if (typeof home !== 'string') fail(400, 'a Team set write needs its home');
      const rec = Object.hasOwn(s.teams, home) ? s.teams[home] : null;
      if ((rec?.id ?? teamRecord(home).id) !== setId) fail(404, `no Team set "${setId}" for ${home}`);
      target = rec && Object.hasOwn(rec.members, serverId) ? rec.members[serverId] : null;
    } else {
      if (!Object.hasOwn(s.sets, setId)) fail(404, `no MCP set "${setId}"`);
      target = s.sets[setId].members.find((m) => m.server === serverId) ?? null;
    }
    const before = target ?? (home ? newTeamState() : { server: serverId, enabled: true, values: map() });
    const next = { ...before, enabled: enabled ?? before.enabled, values: { ...before.values } };
    delete next.pending;
    for (const [k, v] of Object.entries(values ?? {})) {
      if (v === undefined) continue;
      if (!Object.hasOwn(fields, k) || fields[k].secret) fail(400, `values.${k}: not a non-secret field of this server`);
      if (v === null) { delete next.values[k]; continue; }
      const bad = screenNonSecretValue(v);
      if (bad) fail(400, `values.${k}: ${bad}`);
      next.values[k] = v;
    }
    const prev = Object.hasOwn(s.secrets, setId) && Object.hasOwn(s.secrets[setId], serverId) ? s.secrets[setId][serverId] : map();
    const nextSecrets = { ...prev };
    const inUrl = new Set((Array.isArray(def.url) ? def.url : [def.url]).filter(isRef).map((r) => r.field));
    const now = new Date().toISOString();
    const typed = [];
    for (const [k, v] of Object.entries(secrets ?? {})) {
      if (v === undefined || (isMap(v) && v.set === true)) continue;
      if (!Object.hasOwn(fields, k) || !fields[k].secret) fail(400, `secrets.${k}: not a secret field of this server`);
      if (v === null) { delete nextSecrets[k]; continue; }
      if (isMap(v) && typeof v.$env === 'string') {
        if (!MCP_ENV_VAR_RE.test(v.$env)) fail(400, `secrets.${k}: $env must name a variable matching ^MCP_[A-Z0-9_]{1,60}$`);
        nextSecrets[k] = { value: { $env: v.$env }, updatedAt: now };
      } else if (typeof v === 'string' && v) {
        if (v.includes(String.fromCharCode(0))) fail(400, `secrets.${k}: may not contain a NUL character`);
        if (inUrl.has(k) && !URL_SAFE_SECRET_RE.test(v)) fail(400, `secrets.${k}: the URL uses it, so only letters, digits and . _ ~ - are allowed`);
        nextSecrets[k] = { value: v, updatedAt: now };
        typed.push(k);
      } else fail(400, `secrets.${k}: expected text, { "$env": "MCP_…" } or null`);
    }
    if (tx.vault && tx.sealing && typed.length) {
      // Why: Seal while the lock is held: the sweep of another locked write deletes every vault entry
      // that secrets.json does not name yet, and the new secret would be lost.
      try {
        const sealed = await tx.vault.sealStoreSecrets('mcp', typed.map((k) => ({
          field: mcpSecretField(serverId, k), value: nextSecrets[k].value, current: Object.hasOwn(prev, k) ? prev[k].value : undefined,
        })), { nothingVaulted: () => !secretRefs(readJson('secrets')).length, subject: 'The secret' });
        sealed.recheck();
        typed.forEach((k, i) => { nextSecrets[k] = { value: sealed.values[i], updatedAt: now }; });
      } catch (err) { throw vaultRefusal(err); }
    }
    const setsChanged = !target || canonicalJson(target) !== canonicalJson(next);
    const secretsChanged = canonicalJson(prev) !== canonicalJson(nextSecrets);
    if (!setsChanged && !secretsChanged) return;
    await persistBases(tx, [serverId]);
    const place = (m) => {
      if (home) { ensureTeam(s, home).members[serverId] = m; return; }
      const members = s.sets[setId].members;
      const i = members.findIndex((x) => x.server === serverId);
      if (i < 0) members.push(m); else members[i] = m;
    };
    if (setsChanged && secretsChanged) { place({ ...before, pending: true }); await tx.write('sets'); }
    if (secretsChanged) { setSecretsEntry(s, setId, serverId, nextSecrets); await tx.write('secrets'); }
    if (setsChanged) { place(next); await tx.write('sets'); }
  });
}

export async function deleteMember(setId, serverId) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (isTeamId(setId)) fail(400, 'Team set members are not removed by hand');
    if (!Object.hasOwn(s.sets, setId)) fail(404, `no MCP set "${setId}"`);
    const members = s.sets[setId].members;
    const i = members.findIndex((m) => m.server === serverId);
    if (i < 0) fail(404, `${serverId} is not in this set`);
    members.splice(i, 1);
    await tx.write('sets');
    if (Object.hasOwn(s.secrets, setId) && Object.hasOwn(s.secrets[setId], serverId)) { setSecretsEntry(s, setId, serverId, {}); await tx.write('secrets'); }
    const key = `${setId}|${serverId}`;
    if (Object.hasOwn(s.tests, key)) { delete s.tests[key]; await tx.write('tests'); }
  });
}

export async function recordTest(setId, serverId, { at, ok, tools, toolDefs, error, fingerprint }) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (!live(s, setId, serverId)) return false;
    s.tests[`${setId}|${serverId}`] = { at, ok, tools, error, fingerprint, ...(toolDefs ? { toolDefs } : {}) };
    await tx.write('tests');
    return true;
  });
}

export function testFingerprint({ def, code = null, values = {}, secrets = {} }) {
  if (code === 'linked') return randomBytes(8).toString('hex');
  return sha256Hex(canonicalJson({ def: sha256Hex(canonicalJson(def)), code, values, secrets })).slice(0, 16);
}

function checkManual(name, raw) {
  const { def, errors } = validateMcpDefinition(raw, { name, source: 'manual' });
  if (!def) throw Object.assign(new McpStoreError(400, errors.join('; ')), { errors });
  return def;
}

function checkFreeName(s, name, catalogNames) {
  const held = Object.entries(s.bases).some(([id, base]) => base === name && id !== `manual:${name}`);
  if (Object.hasOwn(s.manual, name) || held || catalogNames.includes(name)) {
    fail(409, `the name "${name}" is taken; choose another`);
  }
}

export async function addManualServer(name, rawDef, { catalogNames = [] } = {}) {
  const def = checkManual(name, rawDef);
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    checkFreeName(s, name, catalogNames);
    s.manual[name] = def;
    Object.assign(s.bases, assignBaseNames(s.bases, [`manual:${name}`]));
    await tx.write('servers');
    return def;
  });
}

export async function addManualServers(list, { catalogNames = [] } = {}) {
  if (!Array.isArray(list) || !list.length) fail(400, 'nothing to add');
  const defs = list.map((x) => checkManual(x.name, x.def));
  const names = list.map((x) => x.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) fail(409, `the name "${twice}" is taken; choose another`);
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    for (const n of names) checkFreeName(s, n, catalogNames);
    names.forEach((n, i) => { s.manual[n] = defs[i]; });
    Object.assign(s.bases, assignBaseNames(s.bases, names.map((n) => `manual:${n}`)));
    await tx.write('servers');
    return defs;
  });
}

function migrate(s, serverId, def) {
  const secret = map();
  for (const f of def.fields) secret[f.key] = f.secret;
  const prune = (obj, keepSecret) => {
    let hit = false;
    for (const k of Object.keys(obj ?? {})) if (!Object.hasOwn(secret, k) || secret[k] !== keepSecret) { delete obj[k]; hit = true; }
    return hit;
  };
  const dirty = { sets: false, secrets: false };
  for (const set of Object.values(s.sets)) for (const m of set.members) if (m.server === serverId && prune(m.values, false)) dirty.sets = true;
  for (const t of Object.values(s.teams)) {
    if (!Object.hasOwn(t.members, serverId)) continue;
    const values = prune(t.members[serverId].values, false);
    const seeded = prune(t.members[serverId].seeded, false);
    if (values || seeded) dirty.sets = true;
  }
  for (const [setId, bySet] of Object.entries(s.secrets)) {
    if (!Object.hasOwn(bySet, serverId) || !prune(bySet[serverId], true)) continue;
    setSecretsEntry(s, setId, serverId, bySet[serverId]);
    dirty.secrets = true;
  }
  return dirty;
}

async function writeMigration(tx, dirty) {
  if (dirty.sets) await tx.write('sets');
  if (dirty.secrets) await tx.write('secrets');
}

export async function editManualServer(name, rawDef, { expect } = {}) {
  const def = checkManual(name, rawDef);
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (!Object.hasOwn(s.manual, name)) fail(404, `no manual MCP server "${name}"`);
    if (expect !== undefined && defDigest(s.manual[name]) !== expect) fail(409, `${name} changed since this card was made; ask the chat again`);
    await writeMigration(tx, migrate(s, `manual:${name}`, def));
    s.manual[name] = def;
    await tx.write('servers');
    return def;
  });
}

export async function migrateServerFields(serverId, oldDef, newDef) {
  return withMcpLock(async (tx) => writeMigration(tx, migrate(tx.snapshot, serverId, newDef)));
}

export async function removeServerEverywhere(serverId, { expect } = {}) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (expect !== undefined) {
      const name = serverId.slice(serverId.indexOf(':') + 1);
      if (!serverId.startsWith('manual:') || !Object.hasOwn(s.manual, name)) fail(404, `no manual MCP server "${name}"`);
      if (defDigest(s.manual[name]) !== expect) fail(409, `${name} changed since this card was made; ask the chat again`);
    }
    let sets = false;
    for (const set of Object.values(s.sets)) {
      const kept = set.members.filter((m) => m.server !== serverId);
      if (kept.length !== set.members.length) { set.members = kept; sets = true; }
    }
    for (const t of Object.values(s.teams)) if (Object.hasOwn(t.members, serverId)) { delete t.members[serverId]; sets = true; }
    if (sets) await tx.write('sets');
    const setIds = Object.keys(s.secrets).filter((id) => Object.hasOwn(s.secrets[id], serverId));
    for (const id of setIds) setSecretsEntry(s, id, serverId, {});
    if (setIds.length) await tx.write('secrets');
    const tests = Object.keys(s.tests).filter((k) => k.slice(k.indexOf('|') + 1) === serverId);
    for (const k of tests) delete s.tests[k];
    if (tests.length) await tx.write('tests');
    const rest = serverId.slice(serverId.indexOf(':') + 1);
    const defs = serverId.startsWith('manual:') ? s.manual : serverId.startsWith('policy:') ? s.policy : null;
    if (defs && Object.hasOwn(defs, rest)) { delete defs[rest]; await tx.write('servers'); }
  });
}

export async function assignBases(ids, { homes = [] } = {}) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    const added = assignBaseNames(s.bases, ids);
    if (Object.keys(added).length) { Object.assign(s.bases, added); await tx.write('servers'); }
    const records = Object.entries(teamRecordsFor(s.teams, homes, allSlugs(s)));
    for (const [h, rec] of records) s.teams[h] = { ...rec, members: map() };
    if (records.length) await tx.write('sets');
    return added;
  });
}

export async function setTeamState(homeSlug, serverId, patch) {
  return withMcpLock(async (tx) => {
    await persistBases(tx, [serverId]);
    const members = ensureTeam(tx.snapshot, homeSlug).members;
    const st = Object.hasOwn(members, serverId) ? members[serverId] : (members[serverId] = newTeamState());
    for (const k of ['enabled', 'values', 'seeded', 'consent']) if (patch[k] !== undefined) st[k] = patch[k];
    await tx.write('sets');
  });
}

export async function putPolicyServer(key, { def, hash }) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    s.policy[key] = { def, hash, installedAt: new Date().toISOString() };
    Object.assign(s.bases, assignBaseNames(s.bases, [`policy:${key}`]));
    await tx.write('servers');
  });
}

export async function forgetTeamState(homeSlug, serverIds) {
  if (serverIds !== undefined && !Array.isArray(serverIds)) fail(400, 'serverIds must be an array of server ids');
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (!Object.hasOwn(s.teams, homeSlug)) return;
    const t = s.teams[homeSlug];
    const hit = (id) => serverIds === undefined || serverIds.includes(id);
    if (serverIds === undefined) delete s.teams[homeSlug];
    else {
      for (const id of Object.keys(t.members)) if (hit(id)) delete t.members[id];
      for (const id of Object.keys(t.skills ?? {})) if (hit(id)) delete t.skills[id];
      if (t.skills && !Object.keys(t.skills).length) delete t.skills;
    }
    await tx.write('sets');
    if (serverIds !== undefined && serverIds.length && serverIds.every((id) => typeof id === 'string' && id.startsWith('skill:'))) return;
    if (Object.hasOwn(s.secrets, t.id)) for (const id of Object.keys(s.secrets[t.id])) if (hit(id)) setSecretsEntry(s, t.id, id, {});
    await tx.write('secrets');
    for (const k of Object.keys(s.tests)) if (k.startsWith(`${t.id}|`) && hit(k.slice(t.id.length + 1))) delete s.tests[k];
    await tx.write('tests');
  });
}

const isPluginSkillId = (id) => typeof id === 'string' && SKILL_ID_RE.test(id) && id.startsWith('skill:plugin:');

export async function putSkillMember(setId, skillId, { enabled } = {}, { team, entry } = {}) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (typeof skillId !== 'string' || !SKILL_ID_RE.test(skillId)) fail(400, 'invalid skill id');
    if (!isMap(entry) || entry.id !== skillId) fail(400, 'the skill catalog entry is required');
    if (enabled !== undefined && typeof enabled !== 'boolean') fail(400, 'enabled must be true or false');
    if (isTeamId(setId)) {
      const home = team?.home;
      if (typeof home !== 'string') fail(400, 'a Team set write needs its home');
      const rec = Object.hasOwn(s.teams, home) ? s.teams[home] : null;
      if ((rec?.id ?? teamRecord(home).id) !== setId) fail(404, `no Team set "${setId}" for ${home}`);
      if (!isPluginSkillId(skillId)) fail(400, 'Team set skills are plugin skills');
      const before = rec?.skills && Object.hasOwn(rec.skills, skillId) ? rec.skills[skillId] : null;
      const next = { ...(before ?? { enabled: false, consent: null }), enabled: enabled ?? before?.enabled === true };
      delete next.pending;
      if (before && canonicalJson(before) === canonicalJson(next)) return;
      const t = ensureTeam(s, home);
      if (!t.skills) t.skills = map();
      t.skills[skillId] = next;
      await tx.write('sets');
      return;
    }
    if (!Object.hasOwn(s.sets, setId)) fail(404, `no MCP set "${setId}"`);
    const set = s.sets[setId];
    const list = set.skills ?? [];
    const i = list.findIndex((k) => k.skill === skillId);
    const name = skillNameOf(skillId);
    if (i < 0 && list.some((k) => skillNameOf(k.skill) === name)) fail(409, `a skill named "${name}" is already in this set`);
    const before = i < 0 ? null : list[i];
    const next = { ...(before ?? { skill: skillId }), enabled: enabled ?? (before ? before.enabled === true : true) };
    delete next.pending;
    if (before && canonicalJson(before) === canonicalJson(next)) return;
    set.skills = i < 0 ? [...list, next] : list.map((k, j) => (j === i ? next : k));
    await tx.write('sets');
  });
}

export async function deleteSkillMember(setId, skillId) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    if (typeof skillId !== 'string') fail(400, 'invalid skill id');
    if (isTeamId(setId)) fail(400, 'Team set skills are not removed by hand');
    if (!Object.hasOwn(s.sets, setId)) fail(404, `no MCP set "${setId}"`);
    const set = s.sets[setId];
    const kept = (set.skills ?? []).filter((k) => k.skill !== skillId);
    if (kept.length === (set.skills ?? []).length) fail(404, `${skillId} is not in this set`);
    if (kept.length) set.skills = kept; else delete set.skills;
    await tx.write('sets');
  });
}

export async function removeSkillEverywhere(skillId) {
  return withMcpLock(async (tx) => {
    const s = tx.snapshot;
    let hit = false;
    for (const set of Object.values(s.sets)) {
      if (!set.skills) continue;
      const kept = set.skills.filter((k) => k.skill !== skillId);
      if (kept.length === set.skills.length) continue;
      hit = true;
      if (kept.length) set.skills = kept; else delete set.skills;
    }
    for (const t of Object.values(s.teams)) {
      if (!t.skills || !Object.hasOwn(t.skills, skillId)) continue;
      hit = true;
      delete t.skills[skillId];
      if (!Object.keys(t.skills).length) delete t.skills;
    }
    if (hit) await tx.write('sets');
  });
}

export async function setTeamSkillState(homeSlug, skillId, patch) {
  if (typeof homeSlug !== 'string') fail(400, 'a Team set write needs its home');
  if (!isPluginSkillId(skillId)) fail(400, 'Team set skills are plugin skills');
  if (!isMap(patch)) fail(400, 'patch must be an object');
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') fail(400, 'enabled must be true or false');
  if (patch.consent !== undefined && patch.consent !== null && typeof patch.consent !== 'string') fail(400, 'consent must be text or null');
  return withMcpLock(async (tx) => {
    const t = ensureTeam(tx.snapshot, homeSlug);
    if (!t.skills) t.skills = map();
    const st = Object.hasOwn(t.skills, skillId) ? t.skills[skillId] : (t.skills[skillId] = { enabled: false, consent: null });
    for (const k of ['enabled', 'consent']) if (patch[k] !== undefined) st[k] = patch[k];
    await tx.write('sets');
  });
}
