import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from '../core/async-util.mjs';
import { readJsonToChange, rewriteJson } from '../core/json-store.mjs';
import { assertNetworkProxyInput, mergeNetworkProxy } from '../core/settings.mjs';
import { readProxyLogin, clearProxyLoginPlain, markLoginRejected, parseLoginRecord } from '../core/proxy-credentials.mjs';
import { parseUpstreamUrl, resolveUpstream, upstreamLabel } from '../core/upstream-proxy.mjs';

export const SETTINGS_FILE = 'proxy-settings.json';

function holds({ enabled, upstream }) {
  if (enabled === false || !String(upstream ?? '').trim()) return true;
  const { error } = typeof upstream === 'string' ? parseUpstreamUrl(upstream) : { error: '"upstream" is no text' };
  return !error || `names a proxy that cannot be used (${error})`;
}

export function assertSidecarSettings(patch) {
  if (patch && typeof patch === 'object' && !Array.isArray(patch) && Object.prototype.hasOwnProperty.call(patch, 'fixedPort')) {
    throw new Error('networkProxy.fixedPort does not apply to the egress sidecar: it listens on its own port');
  }
  assertNetworkProxyInput(patch);
}

export function previewSidecarSettings(current, patch) {
  assertSidecarSettings(patch);
  const next = mergeNetworkProxy(current, patch);
  const held = holds(next);
  if (held !== true) throw new Error(`networkProxy ${held}`);
  return next;
}

const readSettings = (dataDir) => readJsonToChange(join(dataDir, SETTINGS_FILE), { holds });

export function writeSidecarSettings(dataDir, next) {
  rewriteJson(join(dataDir, SETTINGS_FILE), next || {}, { mode: 0o600, holds });
}

const filled = (settings) => !!settings && Object.keys(settings).length > 0;

const fileSig = (file) => { try { const st = statSync(file); return `${st.ino}|${st.mtimeMs}|${st.size}`; } catch (err) { return err.code || 'error'; } };

export function createSettingsSource({ dataDir, waitMs = 1000 }) {
  const look = () => {
    if (!dataDir) return { settings: {}, problem: null };
    try { return { settings: readSettings(dataDir), problem: null }; } catch (err) { return { problem: err.message }; }
  };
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
  let confirmed = false;
  const use = (settings) => { held = { settings, problem: null }; confirmed = true; };
  return {
    current: () => held.settings ?? {},
    problem: () => held.problem,
    known: () => !!held.settings,
    poll() {
      const found = look();
      if (!settled(found)) return;
      if (found.problem) held = { ...held, ...found }; else use(found.settings);
    },
    doubt() {
      const found = look();
      if (found.problem) return found.problem;
      return confirmed && JSON.stringify(found.settings) === JSON.stringify(held.settings) ? null : 'the proxy settings are still being read';
    },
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

const upstreamFrom = (env, np) => (np && np.enabled === false ? null : resolveUpstream({ env, settings: np, login: null }));

export function upstreamLabelOf(env, np) {
  const up = upstreamFrom(env, np);
  return up && !up.error ? upstreamLabel(up.host, up.port) : null;
}

export function createLoginSource({ dataDir, env, settings, loginFile = null, onDrop = () => {}, now = Date.now }) {
  let managedCache = { sig: '', rec: null };
  const refusals = new Map();
  const withRefusal = (rec) => (refusals.has(rec.id) ? { ...rec, rejected: refusals.get(rec.id) } : rec);
  function readManaged() {
    const sig = fileSig(loginFile);
    if (sig !== managedCache.sig) {
      let rec;
      try { rec = parseLoginRecord(readFileSync(loginFile, 'utf8')); } catch (err) { rec = { error: `WORCA_EGRESS_LOGIN_FILE cannot be read (${err.code || 'error'})` }; }
      if (rec && rec.error && !rec.error.startsWith('WORCA_EGRESS_LOGIN_FILE')) rec = { error: `WORCA_EGRESS_LOGIN_FILE: ${rec.error}` };
      if (rec.error) return rec;
      managedCache = { sig, rec: { ...rec, id: `managed ${sig}` } };
    }
    return withRefusal(managedCache.rec);
  }
  return {
    managed: !!loginFile,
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
    markRejected(id, upstream) {
      if (!id) return;
      let written = false;
      try { written = !loginFile && markLoginRejected(id, { home: dataDir, upstream, now }); } catch {}
      if (!written) refusals.set(id, { at: new Date(now()).toISOString(), upstream });
    },
  };
}
