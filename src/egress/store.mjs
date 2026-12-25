// src/egress/store.mjs — what the egress sidecar keeps on its own volume (docs/network-proxy.md, "Worca in a
// container"): the corporate proxy settings and the saved login. Nothing here is ever in Worca's box.
//
//   <dataDir>/proxy-settings.json   { upstream, auth, noProxy, timeouts, enabled }: the networkProxy shape of
//                                   settings.json, without fixedPort (the sidecar listens on its own port).
//   <dataDir>/proxy-login.json      the saved login, the record and file guards of src/core/proxy-credentials.mjs,
//                                   plus `upstream`: the host:port it was saved for. A login whose `upstream`
//                                   is not the proxy in use is deleted, never sent (bound to its proxy).
//   WORCA_EGRESS_LOGIN_FILE         managed mode: the operator's login, {domain, user, ntHash} (from `worca proxy
//                                   hash`), read-only. Every write call is then refused.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from '../core/async-util.mjs';
import { readJsonToChange, rewriteJson } from '../core/json-store.mjs';
import { assertNetworkProxyInput, mergeNetworkProxy } from '../core/settings.mjs';
import { readProxyLogin, clearProxyLoginPlain, markLoginRejected, parseLoginRecord } from '../core/proxy-credentials.mjs';
import { parseUpstreamUrl, resolveUpstream, upstreamLabel } from '../core/upstream-proxy.mjs';

export const SETTINGS_FILE = 'proxy-settings.json';

/** Whether the settings name a proxy that can be used, or none. A slip in it is a damaged file: read as no proxy, the traffic
 *  would leave the corporate one and the login would go. */
function holds({ enabled, upstream }) {
  if (enabled === false || !String(upstream ?? '').trim()) return true;
  const { error } = typeof upstream === 'string' ? parseUpstreamUrl(upstream) : { error: '"upstream" is no text' };
  return !error || `names a proxy that cannot be used (${error})`;
}

/** Validate a settings patch strictly (settings.mjs rules, and no fixedPort). @throws {Error} */
export function assertSidecarSettings(patch) {
  if (patch && typeof patch === 'object' && !Array.isArray(patch) && Object.prototype.hasOwnProperty.call(patch, 'fixedPort')) {
    throw new Error('networkProxy.fixedPort does not apply to the egress sidecar: it listens on its own port');
  }
  assertNetworkProxyInput(patch);
}

/** The merged settings `patch` would give, validated. Pure. @throws {Error} */
export function previewSidecarSettings(current, patch) {
  assertSidecarSettings(patch);
  const next = mergeNetworkProxy(current, patch);
  const held = holds(next);   // what a person wrote in the file stays in `next`, and nothing Worca writes may be a damaged file
  if (held !== true) throw new Error(`networkProxy ${held}`);
  return next;
}

const readSettings = (dataDir) => readJsonToChange(join(dataDir, SETTINGS_FILE), { holds });

export function writeSidecarSettings(dataDir, next) {
  rewriteJson(join(dataDir, SETTINGS_FILE), next || {}, { mode: 0o600, holds });
}

const filled = (settings) => !!settings && Object.keys(settings).length > 0;

/** Tells one file, as it was written once, from the next one at the same path; the error's code when there is none. */
const fileSig = (file) => { try { const st = statSync(file); return `${st.ino}|${st.mtimeMs}|${st.size}`; } catch (err) { return err.code || 'error'; } };

/**
 * The settings a sidecar goes by: what the file held when it could last be read, kept in memory. Everything asks here and
 * never the file, because the login is bound to the proxy the settings name: a read that fails once, or a file that is empty
 * or away for a moment while an editor saves it, would end the login and move the traffic to another proxy.
 * @param {{dataDir: string|null, waitMs?: number}} o `dataDir` null: there is no such file (managed mode), so no settings.
 *   `waitMs`: how long an editor may leave the file empty while it saves it
 */
export function createSettingsSource({ dataDir, waitMs = 1000 }) {
  const look = () => {
    if (!dataDir) return { settings: {}, problem: null };
    try { return { settings: readSettings(dataDir), problem: null }; } catch (err) { return { problem: err.message }; }
  };
  // Two looks can each fall in a moment in which an editor has the file empty or away. So for one that holds nothing its own
  // time counts too, and it takes a look more: one that is away has no time, and some file systems keep whole seconds only.
  let seen = null;
  let looks = 0;
  const settled = (found) => {
    const nothing = !!dataDir && !found.problem && !filled(found.settings);
    const sig = JSON.stringify([found, nothing && fileSig(join(dataDir, SETTINGS_FILE))]);
    looks = sig === seen ? looks + 1 : 1;
    seen = sig;
    return looks >= (nothing ? 3 : 2);
  };
  let held = look();
  settled(held);
  let confirmed = false;   // the settings in use were found twice, or a login or a Save put them there
  const use = (settings) => { held = { settings, problem: null }; confirmed = true; };
  return {
    current: () => held.settings ?? {},
    /** Why the file, though there, cannot be used, or null. */
    problem: () => held.problem,
    /** False while the file could not be read since the start: which proxy is to be used is not known then. */
    known: () => !!held.settings,
    /** Looks at the file. What stands there counts once it reads the same twice, nothing when it does so three times. */
    poll() {
      const found = look();
      if (!settled(found)) return;
      if (found.problem) held = { ...held, ...found }; else use(found.settings);
    },
    /** Why no login may be deleted by what the settings in use say, or null. The file must say the same now: a person may
     *  put a login and the settings it is for in place together, and the login may be found first. */
    doubt() {
      const found = look();
      if (found.problem) return found.problem;
      return confirmed && JSON.stringify(found.settings) === JSON.stringify(held.settings) ? null : 'the proxy settings are still being read';
    },
    /** What a login or a Save starts from: the file as it is now, in use from then on. One that holds nothing may be one
     *  that is being saved, so it is read up to twice more, a moment apart.
     *  @throws {import('../core/json-store.mjs').UnreadableJsonError} */
    async toChange() {
      let settings = readSettings(dataDir);
      for (let more = 2; more && !filled(settings) && (!confirmed || filled(held.settings)); more--) {
        await sleep(waitMs);
        settings = readSettings(dataDir);
      }
      use(settings);
      return settings;
    },
    save(settings) {
      writeSidecarSettings(dataDir, settings);
      use(settings);
    },
  };
}

/** The env the upstream resolves from: the sidecar's own HTTP(S)_PROXY / NO_PROXY. */
const upstreamFrom = (env, np) => (np && np.enabled === false ? null : resolveUpstream({ env, settings: np, login: null }));

/** "host:port" of the corporate proxy `np` (over `env`) points at, or null. */
export function upstreamLabelOf(env, np) {
  const up = upstreamFrom(env, np);
  return up && !up.error ? upstreamLabel(up.host, up.port) : null;
}

/**
 * The login source of a sidecar. `current()` returns what readProxyLogin returns (null | {error} | record), with
 * the bound-to-its-proxy rule applied: a saved login for another host:port than the one in `settings` is deleted and
 * `onDrop` told (kept, not sent and {error} while that is in doubt, or while it cannot be deleted).
 * Managed: the operator's file, read whenever it changed, with an id of its own for each new file.
 * @param {{dataDir: string, env: object, settings: ReturnType<typeof createSettingsSource>, loginFile?: string|null,
 *   onDrop?: (why: string) => void, now?: () => number}} o
 */
export function createLoginSource({ dataDir, env, settings, loginFile = null, onDrop = () => {}, now = Date.now }) {
  let managedCache = { sig: '', rec: null };
  const refusals = new Map();   // login id → its rejection, when no file holds it
  const withRefusal = (rec) => (refusals.has(rec.id) ? { ...rec, rejected: refusals.get(rec.id) } : rec);
  function readManaged() {
    const sig = fileSig(loginFile);
    if (sig !== managedCache.sig) {
      let rec;
      try { rec = parseLoginRecord(readFileSync(loginFile, 'utf8')); } catch (err) { rec = { error: `WORCA_EGRESS_LOGIN_FILE cannot be read (${err.code || 'error'})` }; }
      if (rec && rec.error && !rec.error.startsWith('WORCA_EGRESS_LOGIN_FILE')) rec = { error: `WORCA_EGRESS_LOGIN_FILE: ${rec.error}` };
      if (rec.error) return rec;   // not kept: a later read may find the file well
      managedCache = { sig, rec: { ...rec, id: `managed ${sig}` } };
    }
    return withRefusal(managedCache.rec);
  }
  return {
    managed: !!loginFile,
    /** The sig the watcher compares, so a rotated operator file is picked up. */
    managedSig: () => (loginFile ? fileSig(loginFile) : ''),
    current() {
      if (loginFile) return readManaged();
      const rec = readProxyLogin({ home: dataDir });
      if (!rec || rec.error) return rec;
      const label = upstreamLabelOf(env, settings.current());
      if (!rec.upstream || rec.upstream !== label) {
        const doubt = settings.doubt();
        if (doubt) return { error: doubt };
        try { clearProxyLoginPlain({ home: dataDir }); } catch (err) {
          return { error: `it is for ${rec.upstream || 'no proxy'} and could not be deleted (${err.code || 'error'})` };
        }
        onDrop(rec.upstream
          ? `the saved login for ${rec.user} was for ${rec.upstream}, and the corporate proxy is now ${label || 'not set'}, so it was deleted; log in again`
          : `the saved login for ${rec.user} names no corporate proxy, so it was deleted; log in again`);
        return null;
      }
      return withRefusal(rec);
    },
    /** Remember that the corporate proxy refused login `id`, so it is not sent again: in the saved login's file, or in memory
     *  when that cannot be written (the operator's file never is). */
    markRejected(id, upstream) {
      if (!id) return;
      let written = false;
      try { written = !loginFile && markLoginRejected(id, { home: dataDir, upstream, now }); } catch { /* a full disk */ }
      if (!written) refusals.set(id, { at: new Date(now()).toISOString(), upstream });
    },
  };
}
