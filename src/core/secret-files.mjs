import { readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { agentIdentity } from './agent-user.mjs';

export const BOX_SECRET_FILES = Object.freeze(['WORCA_BROKER_SECRET_FILE', 'WORCA_EGRESS_SECRET_FILE', 'WORCA_GH_APP_KEY_FILE']);

const records = new Map();

export function recordSecretFile(name, path, { stat = statSync } = {}) {
  try {
    const st = stat(path);
    records.set(name, { path, mode: st.mode & 0o777, uid: Number.isInteger(st.uid) ? st.uid : null });
  } catch (e) { records.set(name, { path, error: e && e.code ? e.code : 'error' }); }
}

export function _resetSecretFiles() { records.clear(); probeLogged = false; }
export function recordedSecretFile(name) { return records.get(name) || null; }

export function secretFileProblem(name, rec, uid) {
  if (!rec || rec.error || typeof rec.mode !== 'number') return null;
  const owner = uid !== null && uid !== undefined && rec.uid !== null && rec.uid !== undefined ? rec.uid : null;
  const open = (rec.mode & 0o077) !== 0;
  const foreign = owner !== null && owner !== uid;
  if (!open && !foreign) return null;
  const how = (rec.mode & 0o044) ? 'readable' : 'writable';
  const what = [open ? `is ${how} by its group or by others (mode 0${rec.mode.toString(8).padStart(3, '0')})` : null,
    foreign ? `is owned by uid ${owner}, not by the user Worca runs as (uid ${uid})` : null].filter(Boolean).join(' and ');
  return `${name} ${what}: ${rec.path}. Agents run under their own users and could read it. `
    + `Make it mode 0600, owned by Worca's user: chown ${uid ?? 1000}:${uid ?? 1000} ${rec.path} && chmod 600 ${rec.path} `
    + '(on the host, for a compose secret file). See docs/credential-broker.md.';
}

const ENV_INSTEAD = Object.freeze({ WORCA_BROKER_SECRET_FILE: 'WORCA_BROKER_SECRET', WORCA_EGRESS_SECRET_FILE: 'WORCA_EGRESS_SECRET',
  WORCA_GH_APP_KEY_FILE: 'WORCA_GH_APP_KEY_B64' });

export function sudoAccessProbe(user, { spawn = spawnSync } = {}) {
  const run = (args) => { try { return spawn('sudo', ['-n', '-u', user, '--', ...args], { stdio: 'ignore', timeout: 5000 }); } catch { return { status: 1, error: true }; } };
  const t = run(['true']);
  if (t.error || t.status !== 0) return null;
  return (path) => { const r = run(['cat', '--', path]); return !r.error && r.status === 0; };
}

export function mountFsType(path, { readMounts = () => readFileSync('/proc/mounts', 'utf8') } = {}) {
  let text = '';
  try { text = String(readMounts()); } catch { return null; }
  const unescape = (s) => s.replace(/\\([0-7]{3})/g, (_m, o) => String.fromCharCode(parseInt(o, 8)));
  let best = null;
  for (const line of text.split('\n')) {
    const [, at, type] = line.split(' ');
    if (!at || !type) continue;
    const mp = unescape(at);
    const inside = mp === '/' || path === mp || path.startsWith(mp.endsWith('/') ? mp : `${mp}/`);
    if (inside && (!best || mp.length >= best.mp.length)) best = { mp, type };
  }
  return best ? best.type : null;
}

export function unenforcedProblem(name, path, { user = 'worca-agent', read = true, fsType = null } = {}) {
  const fs = fsType === 'fakeowner' ? 'it is on Docker Desktop\'s fakeowner file system, where every user sees itself as the owner'
    : 'Docker Desktop on macOS and Windows does this';
  const seen = read ? `the agent user ${user} could read ${path}, although its mode and owner say it cannot`
    : `${path} is on a fakeowner mount, and Worca could not check it as an agent user`;
  return `${name}: ${seen}. This mount does not enforce file ownership (${fs}). `
    + `Run the shared profile on a Linux Docker host, or supply the secret as the ${ENV_INSTEAD[name] || 'matching'} value instead of a file. `
    + 'See docs/shared-instance.md.';
}

let probeLogged = false;

export function secretFileRefusals({ env = process.env, uid = typeof process.getuid === 'function' ? process.getuid() : null, names = BOX_SECRET_FILES,
  probe = sudoAccessProbe, fsType = mountFsType, log = (l) => console.warn(l) } = {}) {
  const id = agentIdentity(env);
  if (!id) return [];
  const out = [];
  let reader;
  for (const n of names) {
    const rec = records.get(n);
    const p = secretFileProblem(n, rec, uid);
    if (p) { out.push(p); continue; }
    if (!rec || rec.error || typeof rec.mode !== 'number') continue;
    if (reader === undefined) { try { reader = probe(id.user) || null; } catch { reader = null; } }
    const type = fsType(rec.path);
    if (reader) { if (reader(rec.path)) out.push(unenforcedProblem(n, rec.path, { user: id.user, read: true, fsType: type })); continue; }
    if (!probeLogged) { probeLogged = true; log(`[worca-ui] secrets: cannot start a command as ${id.user} to check the secret files, so only their mode and owner were checked`); }
    if (type === 'fakeowner') out.push(unenforcedProblem(n, rec.path, { user: id.user, read: false, fsType: type }));
  }
  return out;
}
