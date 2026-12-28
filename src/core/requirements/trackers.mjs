import { callSource as shimCallSource, sourceTimeoutMs as shimSourceTimeoutMs, raisedTimeoutMs } from '../plugin-shim.mjs';
import { listTaskSources } from '../sources.mjs';
import { readPluginsLock } from '../plugins-lock.mjs';
import { listProfiles, configStamp } from '../plugin-config.mjs';
import { resolveProfile, listBindingsForScope } from '../source-bindings.mjs';
import { reachReason, reachSentence } from '../source-reach.mjs';
import { firstLine as firstErrLine } from '../../shared/error-text.mjs';
import { RequirementsError } from './spec.mjs';

export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_RETRY_MS = 60_000;

export const callOf = (d) => (d && typeof d.callSource === 'function' ? d.callSource : shimCallSource);
const msOf = (d) => (d && typeof d.now === 'function' ? Number(d.now()) : Date.now());

export function trackerTimeoutMs(d, conn, floorMs) {
  const lookup = d && typeof d.sourceTimeoutMs === 'function' ? d.sourceTimeoutMs : shimSourceTimeoutMs;
  let declared = null;
  try { declared = lookup(conn.plugin, conn.sourceId); } catch {}
  return raisedTimeoutMs(floorMs, declared);
}

export async function trackerCall(d, name, conn, op, args, { floorMs, verb }) {
  try {
    return await callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined, op, args, timeoutMs: trackerTimeoutMs(d, conn, floorMs) });
  } catch (err) {
    const kind = (err && err.kind) || 'plugin';
    console.error(`requirements: ${verb} op ${op} via ${conn.plugin}/${conn.sourceId} failed (${kind}):`, firstLine(err));
    if (kind === 'unimplemented') throw new RequirementsError('TRACKER', `${name || 'The tracker'} cannot ${verb} any more.`, { kind: 'unimplemented' });
    throw new RequirementsError('TRACKER', reachSentence(name, { kind, message: err && err.message }), { kind });
  }
}

export const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const options = (v) => (Array.isArray(v) ? v.filter((x) => x && x.value != null).map((x) => ({ value: String(x.value), label: String(x.label ?? x.value) })) : []);

export function connectionFrom(body, trackers) {
  const conn = { plugin: text(body.plugin, 64), sourceId: text(body.sourceId, 64), profile: text(body.profile, 64) || null };
  const t = trackers.find((x) => x.plugin === conn.plugin && x.sourceId === conn.sourceId);
  if (!t || !t.profiles.some((p) => (p.id || null) === conn.profile)) throw new RequirementsError('BAD_REQUEST', 'Choose a connection from the list.');
  return { conn, t };
}

const capCache = new Map();
const capFailed = new Map();
const capInflight = new Map();
export function _resetTrackerCaches() { capCache.clear(); capFailed.clear(); capInflight.clear(); listCache.clear(); warmLogged = false; }

export const LIST_TTL_MS = 10 * 60_000;
const listCache = new Map();
export function keptList(conn, kind, load, d = {}) {
  const key = `${kind}:${conn.plugin}/${conn.sourceId}/${conn.profile || ''}@${installOf(conn.plugin)}#${stampOf(conn.plugin)}`;
  const now = msOf(d);
  const hit = listCache.get(key);
  if (hit && now - hit.at < LIST_TTL_MS) return hit.p;
  for (const [k, e] of listCache) if (now - e.at >= LIST_TTL_MS) listCache.delete(k);
  const entry = { at: now, p: null };
  entry.p = load();
  listCache.set(key, entry);
  entry.p.catch(() => { if (listCache.get(key) === entry) listCache.delete(key); });
  return entry.p;
}
const stampOf = (plugin) => { try { return configStamp(plugin); } catch { return ''; } };

const installOf = (plugin) => {
  try {
    const e = readPluginsLock()[plugin] || {};
    return JSON.stringify([e.version ?? '', e.pinnedSha ?? '', e.linked === true, e.installedAt ?? '']);
  } catch { return ''; }
};
const connectionsOf = (s) => (s.multiProfile === true ? (s.profiles || []) : [{ id: null, label: s.displayName }]);

const NO_CAPS = Object.freeze({ export: false, import: false, ticketUpdates: false });

async function probe(s, first, d) {
  try {
    const caps = await callOf(d)({ plugin: s.plugin, sourceId: s.sourceId, op: 'capabilities', args: { inputs: {} },
      profile: first.id || undefined, timeoutMs: PROBE_TIMEOUT_MS });
    return { keep: true, caps: { export: !!(caps && caps.export === true), import: !!(caps && caps.import === true),
      ticketUpdates: !!(caps && caps.ticketUpdates === true) } };
  } catch (err) {
    return { keep: (err && err.kind) === 'unimplemented', caps: NO_CAPS };
  }
}

async function capsOf(s, first, d) {
  const key = `${s.plugin}/${s.sourceId}@${installOf(s.plugin)}`;
  if (capCache.has(key)) return capCache.get(key);
  const failKey = `${s.plugin}/${s.sourceId}/${first.id || ''}`;
  if (capFailed.has(failKey) && msOf(d) - capFailed.get(failKey) < PROBE_RETRY_MS) return NO_CAPS;
  if (!capInflight.has(key)) {
    capInflight.set(key, probe(s, first, d).then((r) => {
      if (r.keep) { capCache.set(key, r.caps); capFailed.delete(failKey); } else capFailed.set(failKey, msOf(d));
      return r.caps;
    }).finally(() => capInflight.delete(key)));
  }
  return capInflight.get(key);
}

export async function trackersWith(cap, d = {}) {
  let sources = [];
  try { sources = listTaskSources().filter((s) => s.type === 'plugin'); } catch { return []; }
  const found = await Promise.all(sources.map(async (s) => {
    const conns = connectionsOf(s);
    if (!conns.length || !(await capsOf(s, conns[0], d))[cap]) return null;
    return { plugin: s.plugin, sourceId: s.sourceId, name: s.displayName, multiProfile: s.multiProfile === true,
      profiles: conns.map((p) => ({ id: p.id || null, label: String(p.label || p.id || s.displayName) })) };
  }));
  return found.filter(Boolean);
}

export function heardMove(c) {
  const caps = capCache.get(`${c.plugin}/${c.sourceId}@${installOf(c.plugin)}`);
  return !caps || caps.ticketUpdates === true;
}

let warmLogged = false;
export function warmTrackerProbe({ enabled = true, d = {}, log = console.warn } = {}) {
  if (!enabled) return null;
  const fail = (err) => { if (!warmLogged) { warmLogged = true; try { log(`requirements: warming the tracker probe failed: ${firstLine(err)}`); } catch {} } };
  try { return trackersWith('import', d).then(() => undefined, fail); } catch (err) { fail(err); return Promise.resolve(); }
}

export const bindingsOf = (scope) => { try { return listBindingsForScope(scope.scopeType, scope.scopeKey); } catch { return []; } };

export function defaultConnection(scope, trackers, { memberKeys = [] } = {}) {
  if (!trackers || !trackers.length) return null;
  const bound = new Set(bindingsOf(scope).map((b) => `${b.plugin}/${b.sourceId}`));
  const isBound = (t) => bound.has(`${t.plugin}/${t.sourceId}`);
  const order = [...trackers.filter(isBound), ...trackers.filter((t) => !isBound(t))];
  for (const t of order) {
    if (!t.multiProfile) continue;
    const r = resolveProfile({ scopeType: scope.scopeType, scopeKey: scope.scopeKey, plugin: t.plugin, sourceId: t.sourceId, memberKeys,
      available: t.profiles.map((p) => p.id) });
    if (r.profile) return { plugin: t.plugin, sourceId: t.sourceId, profile: r.profile };
  }
  const t = order[0];
  return { plugin: t.plugin, sourceId: t.sourceId, profile: t.profiles[0].id || null };
}

export { reachReason, reachSentence };

export const sameConn = (a, b) => !!a && !!b && a.plugin === b.plugin && a.sourceId === b.sourceId && (a.profile || null) === (b.profile || null);

export function sourceName(conn) {
  try {
    const s = listTaskSources().find((x) => x.type === 'plugin' && x.plugin === conn.plugin && x.sourceId === conn.sourceId);
    return (s && s.displayName) || conn.plugin;
  } catch { return conn.plugin; }
}
export function connectionLabel(conn) {
  if (!conn.profile) return sourceName(conn);
  try { return (listProfiles(conn.plugin).find((p) => p.id === conn.profile) || {}).label || conn.profile; } catch { return conn.profile; }
}

export const firstLine = (err) => firstErrLine(err, 200);
