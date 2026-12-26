import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { agentIdentity, claimExtrasDir, claimForAgent } from './agent-user.mjs';
import { currentOwner } from './billing.mjs';
import { writeJsonAtomic } from './fs-atomic.mjs';
import { readJsonToChange } from './json-store.mjs';
import { worcaHome } from './projects.mjs';
import { isObj } from '../shared/is.mjs';

const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
const warned = new Set();
function warnOnce(text) {
  if (warned.has(text)) return;
  warned.add(text);
  console.warn(`[worca] agent pool: ${text}`);
}

export function agentPool(env = process.env) {
  const users = String(env.WORCA_AGENT_POOL || '').split(',').map((s) => s.trim()).filter((u) => USER_RE.test(u));
  const homes = String(env.WORCA_AGENT_HOMES || '').trim();
  if (!users.length || !isAbsolute(homes)) return null;
  const runGids = {};
  for (const pair of String(env.WORCA_AGENT_RUN_GIDS || '').split(',')) {
    const [u, g] = pair.trim().split(':');
    const gid = Number(g);
    if (USER_RE.test(u || '') && Number.isInteger(gid) && gid > 0) runGids[u] = gid;
  }
  return Object.keys(runGids).length ? { users, homes, runGids } : { users, homes };
}

export function assignPoolUser(person, users, assignments = {}) {
  if (assignments[person] && users.includes(assignments[person])) return { user: assignments[person], assignments, shared: false };
  const taken = new Set(Object.values(assignments));
  const free = users.find((u) => !taken.has(u));
  if (free) return { user: free, assignments: { ...assignments, [person]: free }, shared: false };
  return { user: sharedPoolUser(person, users), assignments, shared: true };
}

const sharedPoolUser = (person, users) => users[createHash('sha256').update(person).digest().readUInt32BE(0) % users.length];

function stateFile() { return join(worcaHome(), 'agent-pool.json'); }

const POOL_FILE = { holds: (v) => isObj(v.people ?? {}) };

export function agentIdentityFor(person, env = process.env, { file = null } = {}) {
  const base = agentIdentity(env);
  if (!base) return null;
  const pool = agentPool(env);
  const who = typeof person === 'string' ? person.trim().toLowerCase() : '';
  if (!pool || !who || who === 'local' || !who.includes('@')) return base;
  const f = file || stateFile();
  let before = null;
  try { before = readJsonToChange(f, POOL_FILE).people ?? {}; }
  catch (err) { warnOnce(`${err.message}. Until then people can share an agent user, and their agents can read each other's processes.`); }
  const r = before ? assignPoolUser(who, pool.users, before) : { user: sharedPoolUser(who, pool.users), assignments: before, shared: true };
  if (r.assignments !== before) {
    try { writeJsonAtomic(f, { people: r.assignments }, { mode: 0o600 }); }
    catch (err) { console.warn(`[worca] agent pool: could not save the assignment for ${who}: ${err.message}`); }
  }
  if (before && r.shared) warnOnce(`all ${pool.users.length} agent users are assigned; more people now share one. Their agents can read each other's processes.`);
  const runGid = pool.runGids?.[r.user];
  return { user: r.user, home: join(pool.homes, r.user), gid: base.gid, dedicated: !r.shared, ...(runGid ? { runGid } : {}) };
}

export function claimRunDir(dir, { owner = currentOwner(), env = process.env, file = null, mode, sharedFallback = false } = {}) {
  claimForAgent(dir, agentIdentityFor(owner, env, { file }), { mode, sharedFallback: sharedFallback && !agentPool(env) });
}

export function shareFailureReason(error) {
  return typeof error?.code === 'string' && error.code ? error.code : 'UNKNOWN';
}

export function claimRunExtras(dir, { owner = currentOwner(), env = process.env, poolFile = null, ...opts } = {}) {
  return claimExtrasDir(dir, agentIdentityFor(owner, env, { file: poolFile }), opts);
}
