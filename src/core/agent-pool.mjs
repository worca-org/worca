// src/core/agent-pool.mjs
// One agent user per signed-in person (credential broker, docs/credential-broker.md).
// With a single `worca-agent`, every person's agents share one uid and can read each
// other's processes — including the broker token in a live spawn's environment. The
// entrypoint creates a pool (worca-agent-01..16, WORCA_AGENT_POOL) and a HOME for each
// (WORCA_AGENT_HOMES/<user>); this module gives each person a user of their own, for good:
// Claude Code keeps a person's sessions in that user's HOME, so a resumed chat or run must
// land on the same one. Assignments are stored in <worca home>/agent-pool.json.
//
// Nobody in particular ('local', no signed-in person) keeps the shared WORCA_AGENT_USER.
// More people than users: the rest share by a stable hash, with one warning — still
// better than one uid for everyone, and the operator can raise the pool. The same sharing while agent-pool.json
// cannot be read: who has which user is not known then, so nobody is given one as their own.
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

/** {users, homes, runGids?} when a pool is configured, else null. `runGids` maps a pool user to
 *  its own group (WORCA_AGENT_RUN_GIDS "user:gid,…", docker/entrypoint.sh), which a run's folders
 *  get (claimRunDir). Pure: reads only `env`. */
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

/**
 * The pool user for `person` given the current assignments. Pure.
 * @returns {{user:string, assignments:Record<string,string>, shared:boolean}}
 */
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

/**
 * The agent identity for work `person` owns: their pool user (and its HOME), or the shared
 * agent user when there is no pool or no person, or null when agents run as the server.
 * @param {string|null} person  a lower-cased email, 'local', or null
 */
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
  // dedicated: this person's user is theirs alone (not the shared fallback, not hash-shared)
  const runGid = pool.runGids?.[r.user];
  return { user: r.user, home: join(pool.homes, r.user), gid: base.gid, dedicated: !r.shared, ...(runGid ? { runGid } : {}) };
}

/** Give one run's own folder (its store pipelines/<run> dir, runs/<id>) to the agent user of the
 *  work it belongs to: `currentOwner()` inside a run (agent-user.mjs claimForAgent). Throws when `dir` is a link or a
 *  folder another user made first (1.1): the run must not go on in it. `mode` and `sharedFallback` are for a design's
 *  folders (runs pass neither). `sharedFallback` takes effect only when no pool is configured (`agentPool(env)` is
 *  null: every agent is the one shared agent user). Under a pool, an identity without a run group (no owner, 'local',
 *  a pool without run groups) is left as it is: the shared group would hand the folder to every pool user's agent. */
export function claimRunDir(dir, { owner = currentOwner(), env = process.env, file = null, mode, sharedFallback = false } = {}) {
  claimForAgent(dir, agentIdentityFor(owner, env, { file }), { mode, sharedFallback: sharedFallback && !agentPool(env) });
}

/** A log-safe reason for a failed share: the error's string `code`, else 'UNKNOWN'. Never the message, which can carry
 *  internal paths (/proc/self/fd/…) and uid/gid details. */
export function shareFailureReason(error) {
  return typeof error?.code === 'string' && error.code ? error.code : 'UNKNOWN';
}

/** A run's attached files (`<pipeline>/extras/`) for the agent claimRunDir gave the run folder to: the folder and each
 *  file in its group, fd-safe (agent-user.mjs claimExtrasDir). Throws when the folder is a link or not worca's; returns
 *  the files it could not claim. */
export function claimRunExtras(dir, { owner = currentOwner(), env = process.env, poolFile = null, ...opts } = {}) {
  return claimExtrasDir(dir, agentIdentityFor(owner, env, { file: poolFile }), opts);
}
