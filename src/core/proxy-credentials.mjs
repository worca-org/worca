import { readFileSync, lstatSync, openSync, fstatSync, closeSync, rmSync, statSync, constants as fsc } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { randomBytes } from 'node:crypto';
import { writeJsonAtomic } from './json-atomic.mjs';
import { worcaHome } from './projects.mjs';
import { ntHash } from './ntlm.mjs';
import { resolveUpstream, upstreamLabel, AUTH_LABELS } from './upstream-proxy.mjs';
import { VAULT_MESSAGES, isVaultRef, vaultActionLine } from './secrets/refs.mjs';
import { resolveVaultRefSync, settingsVaultState } from './secrets/settings-resolver.mjs';
import { vaultUnavailableHere } from './secrets/place.mjs';

export const PROXY_LOGIN_FILE = 'proxy-login.json';
const LOCAL_PROXY_VAR = 'WORCA_EGRESS_PROXY_URL';
export const CORPORATE_PROXY_VAR = 'WORCA_CORPORATE_PROXY_URL';
const PROXY_VARS = ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'NO_PROXY', 'no_proxy'];
const MAX_NAME = 256;
const MAX_PASSWORD = 256;
const CONTROL = /[\u0000-\u001f\u007f]/;

export class ProxyLoginError extends Error {
  constructor(field, message) { super(message); this.field = field; }
}

export const NT_HASH_FIELD = 'login.ntHash';

async function storeVault(env = process.env) {
  if (vaultUnavailableHere(env)) return null;
  const { secretVaultEnabled, vaultInUse } = await import('./secrets/flag.mjs');
  if (!vaultInUse()) return null;
  const m = await import('./secrets/store-vault.mjs');
  return { ...m, sealing: secretVaultEnabled() };
}

function defaultHome() { try { return worcaHome(); } catch { return null; } }
export const proxyLoginFile = (home = defaultHome()) => (home ? join(home, PROXY_LOGIN_FILE) : null);

export function parseAccount(raw) {
  const s = String(raw ?? '').trim();
  const i = s.search(/[\\/]/);
  return i >= 0 ? { domain: s.slice(0, i).trim(), user: s.slice(i + 1).trim() } : { domain: '', user: s };
}

export function windowsAccount(env = process.env, name = userInfo().username) {
  return env.USERDOMAIN ? `${env.USERDOMAIN}\\${name}` : name;
}

export const ownerAclArgs = (file, account) => [file, '/inheritance:r', '/grant:r', `${account}:F`];

const icaclsPath = (env) => join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'icacls.exe');

function writeRecord(file, record, { platform, exec, env, beforeRename }) {
  writeJsonAtomic(file, record, {
    mode: 0o600,
    prepareTmp: platform === 'win32'
      ? (tmp) => exec(icaclsPath(env), ownerAclArgs(tmp, windowsAccount(env)), { stdio: 'ignore', windowsHide: true })
      : undefined,
    beforeRename,
  });
}

function checkAccount({ domain = '', user }) {
  const d = String(domain ?? '').trim();
  const u = String(user ?? '').trim();
  if (!u) throw new ProxyLoginError('user', 'enter the user name');
  if (u.length > MAX_NAME || CONTROL.test(u) || /[\\/]/.test(u)) throw new ProxyLoginError('user', 'the user name is not valid');
  if (d.length > MAX_NAME || CONTROL.test(d) || /[\\/]/.test(d)) throw new ProxyLoginError('domain', 'the domain is not valid');
  return { domain: d, user: u };
}

export function assertProxyLoginInput({ domain = '', user, password }) {
  const account = checkAccount({ domain, user });
  if (typeof password !== 'string' || !password) throw new ProxyLoginError('password', 'enter the password');
  if (password.length > MAX_PASSWORD) throw new ProxyLoginError('password', `the password is longer than ${MAX_PASSWORD} characters`);
  return account;
}

export function savedLoginRefusal(auth) {
  if (auth !== 'basic' && auth !== 'digest') return null;
  const mode = auth === 'digest' ? 'Digest' : 'Basic';
  return `“Login” is ${mode}, and a saved login keeps only the NT hash, which ${mode} cannot use. Choose NTLMv2 and Save first.`;
}

export async function saveProxyLogin({ domain = '', user, password }, {
  home = defaultHome(), platform = process.platform, exec = execFileSync, env = process.env, now = Date.now, upstream,
  newId = () => randomBytes(8).toString('hex'),
} = {}) {
  refuseInBox(env);
  const account = assertProxyLoginInput({ domain, user, password });
  return writeLoginVaulted({ ...account, ntHash: ntHash(password).toString('hex') }, { home, platform, exec, env, now, upstream, newId });
}

export function saveProxyLoginPlain({ domain = '', user, password }, {
  home = defaultHome(), platform = process.platform, exec = execFileSync, env = process.env, now = Date.now, upstream,
  newId = () => randomBytes(8).toString('hex'),
} = {}) {
  refuseInBox(env);
  const account = assertProxyLoginInput({ domain, user, password });
  return writeLogin({ ...account, ntHash: ntHash(password).toString('hex') }, { home, platform, exec, env, now, upstream, newId });
}

export const SIDECAR_LOGIN_TEXT = 'In this container the corporate proxy login lives in the egress sidecar, not in Worca\'s box. '
  + 'Log in with `worca container proxy login` on the host (or `worca proxy login` inside the box), never by writing proxy-login.json here.';
function refuseInBox(env) {
  if (env && typeof env.WORCA_EGRESS_API_URL === 'string' && env.WORCA_EGRESS_API_URL.trim()) throw new ProxyLoginError('sidecar', SIDECAR_LOGIN_TEXT);
}

const newRecord = (fields, hash, { now, upstream, newId }) => ({ v: 1, id: newId(), domain: fields.domain, user: fields.user,
  ntHash: hash, savedAt: new Date(now()).toISOString(), rejected: null, ...(upstream ? { upstream: String(upstream) } : {}) });

function writeLogin(fields, { home, platform, exec, env, now, upstream, newId = () => randomBytes(8).toString('hex') }) {
  const file = proxyLoginFile(home);
  if (!file) throw new ProxyLoginError('home', 'Worca has no home folder to save the login in');
  const record = newRecord(fields, fields.ntHash, { now, upstream, newId });
  writeRecord(file, record, { platform, exec, env });
  return loginView(record);
}

async function writeLoginVaulted(fields, { home, platform, exec, env, now, upstream, newId }) {
  const file = proxyLoginFile(home);
  if (!file) throw new ProxyLoginError('home', 'Worca has no home folder to save the login in');
  let hash = fields.ntHash;
  const vault = await storeVault(env);
  let recheck = () => {};
  if (vault?.sealing) {
    const r = await vault.sealStoreSecrets('proxy', [{ field: NT_HASH_FIELD, value: hash, current: undefined }],
      { home, nothingVaulted: () => !storedRef(home), subject: 'The login' });
    hash = r.values[0];
    recheck = r.recheck;
  }
  // Why: No await before the write: a vault made in between would leave this hash in the file as plain text.
  recheck();
  const previous = vault ? storedRef(home) : null;
  const record = newRecord(fields, hash, { now, upstream, newId });
  writeRecord(file, record, { platform, exec, env });
  if (previous && previous !== hash) {
    await vault.releaseStoreRefs('proxy', [{ ref: previous, field: NT_HASH_FIELD }],
      { home, stillReferenced: (ref) => storedRef(home) === ref, graceMs: vault.LOCKLESS_GRACE_MS, scope: () => true });
  }
  return loginView(record);
}

export function saveProxyLoginHash({ domain = '', user, ntHash: hash }, {
  home = defaultHome(), platform = process.platform, exec = execFileSync, env = process.env, now = Date.now, upstream,
} = {}) {
  refuseInBox(env);
  const account = checkAccount({ domain, user });
  const hex = String(hash ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new ProxyLoginError('ntHash', 'the NT hash must be 32 hexadecimal characters');
  return writeLogin({ ...account, ntHash: hex }, { home, platform, exec, env, now, upstream });
}

export function parseLoginRecord(text) {
  let r;
  try { r = JSON.parse(String(text)); } catch { return { error: 'the login file is not valid JSON' }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 'the login file is not a JSON object' };
  let account;
  try { account = checkAccount({ domain: r.domain ?? '', user: r.user }); } catch (err) { return { error: `the login file: ${err.message}` }; }
  if (typeof r.ntHash !== 'string' || !/^[0-9a-f]{32}$/i.test(r.ntHash.trim())) return { error: 'the login file has no ntHash of 32 hexadecimal characters' };
  return { id: 'managed', ...account, ntHash: Buffer.from(r.ntHash.trim(), 'hex'),
    savedAt: typeof r.savedAt === 'string' ? r.savedAt : '', rejected: null };
}

function readLoginRecord({ home = defaultHome(), platform = process.platform, uid = process.getuid?.() } = {}) {
  const file = proxyLoginFile(home);
  if (!file) return null;
  const notPlain = { error: `${PROXY_LOGIN_FILE} is not a plain file; run worca proxy login again` };
  const cannot = (err) => (err && err.code === 'ENOENT' ? null
    : { error: `${PROXY_LOGIN_FILE} cannot be read (${err && err.code ? err.code : 'error'})` });
  // Why: Check and read through one handle: a file swapped in after a check by path would pass as the login.
  if (platform === 'win32') {
    try { if (lstatSync(file).isSymbolicLink()) return notPlain; } catch (err) { return cannot(err); }
  }
  let fd;
  try { fd = openSync(file, fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0)); } catch (err) {
    return err && (err.code === 'ELOOP' || err.code === 'EMLINK') ? notPlain : cannot(err);
  }
  let text;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return notPlain;
    if (platform !== 'win32') {
      if (uid !== undefined && st.uid !== uid) return { error: `${PROXY_LOGIN_FILE} belongs to another user; run worca proxy login again` };
      const mode = st.mode & 0o777;
      if (mode & 0o077) return { error: `${PROXY_LOGIN_FILE} can be read by other users (mode ${mode.toString(8)}); run worca proxy login again` };
    }
    text = readFileSync(fd, 'utf8');
  } catch (err) {
    return cannot(err);
  } finally {
    closeSync(fd);
  }
  let r;
  try { r = JSON.parse(text); } catch { return { error: `${PROXY_LOGIN_FILE} is not valid JSON; run worca proxy login again` }; }
  if (!r || r.v !== 1 || typeof r.user !== 'string' || !r.user || typeof r.ntHash !== 'string') {
    return { error: `${PROXY_LOGIN_FILE} is not a Worca proxy login; run worca proxy login again` };
  }
  return { record: r };
}

// Why: A file that others can read still names its vault entry: skipped, a logout would leave the secret in the vault.
export function storedRef(home = defaultHome()) {
  const file = proxyLoginFile(home);
  try {
    if (!file || !lstatSync(file).isFile()) return null;
    const ref = JSON.parse(readFileSync(file, 'utf8'))?.ntHash;
    return isVaultRef(ref) ? ref : null;
  } catch { return null; }
}

export function readProxyLogin({ home = defaultHome(), platform = process.platform, uid = process.getuid?.() } = {}) {
  const raw = readLoginRecord({ home, platform, uid });
  if (!raw || raw.error) return raw;
  const r = raw.record;
  let hash = r.ntHash;
  if (isVaultRef(hash)) {
    const got = resolveVaultRefSync(hash, { store: 'proxy', field: NT_HASH_FIELD });
    if (got.code) {
      const code = got.code === 'locked' ? 'store-locked' : got.code;
      return { error: `The saved login cannot be read: ${VAULT_MESSAGES[code] ?? VAULT_MESSAGES['unknown-ref']}.${vaultActionLine(code)}` };
    }
    hash = got.value;
  }
  if (!/^[0-9a-f]{32}$/.test(hash)) {
    return { error: `${PROXY_LOGIN_FILE} is not a Worca proxy login; run worca proxy login again` };
  }
  const rejected = r.rejected && typeof r.rejected === 'object' ? { at: String(r.rejected.at || ''), upstream: String(r.rejected.upstream || '') } : null;
  return { id: String(r.id || ''), domain: String(r.domain || ''), user: r.user, ntHash: Buffer.from(hash, 'hex'),
    savedAt: String(r.savedAt || ''), rejected, ...keptUpstream(r) };
}

function keptUpstream(r) {
  return typeof r?.upstream === 'string' && r.upstream ? { upstream: r.upstream } : {};
}

export async function clearProxyLogin({ home = defaultHome(), env = process.env } = {}) {
  const file = proxyLoginFile(home);
  if (!file) return false;
  const vault = await storeVault(env);
  try { lstatSync(file); } catch { return false; }
  const ref = vault ? storedRef(home) : null;
  rmSync(file, { force: true });
  if (ref) {
    await vault.releaseStoreRefs('proxy', [{ ref, field: NT_HASH_FIELD }],
      { home, stillReferenced: (r) => storedRef(home) === r, graceMs: vault.LOCKLESS_GRACE_MS, scope: () => true });
  }
  return true;
}

export function clearProxyLoginPlain({ home = defaultHome() } = {}) {
  const file = proxyLoginFile(home);
  if (!file) return false;
  try { lstatSync(file); } catch { return false; }
  rmSync(file, { force: true });
  return true;
}

// Why: Thrown when the file changed before the rename: without that check a login saved meanwhile is lost.
const STALE = Symbol('stale login');

export function markLoginRejected(id, { upstream = '', home = defaultHome(), platform = process.platform, exec = execFileSync,
  env = process.env, now = Date.now } = {}) {
  const raw = readLoginRecord({ home, platform });
  const cur = raw?.record;
  if (!cur || !id || String(cur.id || '') !== id || (cur.rejected && typeof cur.rejected === 'object')) return false;
  const stillOurs = () => { const again = readLoginRecord({ home, platform }); if (!again?.record || String(again.record.id || '') !== id) throw STALE; };
  try {
    writeRecord(proxyLoginFile(home), { v: 1, id: String(cur.id), domain: String(cur.domain || ''), user: cur.user, ntHash: cur.ntHash,
      savedAt: String(cur.savedAt || ''), rejected: { at: new Date(now()).toISOString(), upstream }, ...keptUpstream(cur) },
    { platform, exec, env, beforeRename: stillOurs });
  } catch (err) {
    if (err === STALE) return false;
    throw err;
  }
  return true;
}

export function proxyLoginLiteral({ home = defaultHome(), platform = process.platform, uid = process.getuid?.() } = {}) {
  const raw = readLoginRecord({ home, platform, uid });
  if (!raw) return null;
  if (raw.error) return { insecure: true };
  // Why: A login with an upstream belongs to the egress sidecar, which
  // cannot read the vault: moved there it is lost to it.
  if (keptUpstream(raw.record).upstream) return null;
  const hash = raw.record.ntHash;
  return hash && !isVaultRef(hash) ? { id: String(raw.record.id || ''), value: hash } : null;
}

export function restoreProxyLoginRef({ home = defaultHome(), id, ref, value }, { platform = process.platform, exec = execFileSync,
  env = process.env } = {}) {
  const same = (r) => !!r && String(r.id || '') === id && r.ntHash === ref;
  const cur = readLoginRecord({ home, platform })?.record;
  if (!same(cur)) return false;
  const stillOurs = () => { if (!same(readLoginRecord({ home, platform })?.record)) throw STALE; };
  try {
    writeRecord(proxyLoginFile(home), { v: 1, id: String(cur.id), domain: String(cur.domain || ''), user: cur.user, ntHash: value,
      savedAt: String(cur.savedAt || ''), rejected: cur.rejected && typeof cur.rejected === 'object' ? cur.rejected : null,
      ...keptUpstream(cur) },
    { platform, exec, env, beforeRename: stillOurs });
  } catch (err) {
    if (err === STALE) return false;
    throw err;
  }
  return true;
}

export function storedLogin({ home = defaultHome(), platform = process.platform } = {}) {
  const r = readLoginRecord({ home, platform })?.record;
  return r ? { id: String(r.id || ''), ntHash: r.ntHash } : null;
}

export function swapProxyLoginLiteral({ home = defaultHome(), id, value, ref }, { beforeWrite = () => {}, platform = process.platform,
  exec = execFileSync, env = process.env } = {}) {
  const same = (r) => !!r && String(r.id || '') === id && r.ntHash === value;
  const cur = readLoginRecord({ home, platform })?.record;
  if (!same(cur)) return false;
  const stillOurs = () => { if (!same(readLoginRecord({ home, platform })?.record)) throw STALE; };
  beforeWrite();
  try {
    writeRecord(proxyLoginFile(home), { v: 1, id: String(cur.id), domain: String(cur.domain || ''), user: cur.user, ntHash: ref,
      savedAt: String(cur.savedAt || ''), rejected: cur.rejected && typeof cur.rejected === 'object' ? cur.rejected : null,
      ...keptUpstream(cur) },
    { platform, exec, env, beforeRename: stillOurs });
  } catch (err) {
    if (err === STALE) return false;
    throw err;
  }
  return true;
}

export function loginView(r) {
  return { id: r.id, domain: r.domain, user: r.user, label: r.domain ? `${r.domain}\\${r.user}` : r.user,
    savedAt: r.savedAt, rejected: r.rejected || null };
}

// Why: The vault state is part of the key: a login read while the vault was locked is read again once it opens.
export function watchProxyLogin(onChange, { home = defaultHome(), intervalMs = 1000 } = {}) {
  const file = proxyLoginFile(home);
  if (!file) return () => {};
  // Why: fs.watchFile takes its first look late and misses a save made before it. The vault
  // state counts too: a login read while it was locked must be read again.
  const sig = () => {
    const vault = settingsVaultState().loaded ? 'v' : '-';
    try { const st = statSync(file); return `${st.ino}|${st.mtimeMs}|${st.ctimeMs}|${st.size}|${vault}`; } catch (err) { return `${err && err.code ? err.code : 'error'}|${vault}`; }
  };
  let last = sig();
  const timer = setInterval(() => {
    const cur = sig();
    if (cur === last) return;
    last = cur;
    // Why: A throw in this timer has nobody to catch it and would end the server.
    try { onChange(); } catch {}
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function redactProxyLine(text) {
  return String(text)
    .replace(/(proxy-authorization:\s*)[^\r\n]*/gi, '$1[redacted]')
    .replace(/\b(NTLM|Basic|Negotiate)\s+[A-Za-z0-9+/=]{16,}/g, '$1 [redacted]')
    .replace(/\b[0-9a-f]{32}\b/gi, '[redacted]')
    .replace(/(\/\/[^:/@\s]+:)[^@\s]+@/g, '$1[redacted]@');
}

export function upstreamEnv(env = process.env) {
  if (!env[LOCAL_PROXY_VAR]) return env;
  const out = { ...env };
  for (const k of [...PROXY_VARS, LOCAL_PROXY_VAR, CORPORATE_PROXY_VAR]) delete out[k];
  return out;
}

export const STATE_TEXT = Object.freeze({
  ready: 'ready', 'no-login': 'no login saved', 'needs-login': 'needs login', 'not-configured': 'not set up', error: 'cannot be used', off: 'off',
});

export const MANAGED_REJECTED_FIX = 'The operator manages this login: they must replace the login file (WORCA_EGRESS_LOGIN_FILE) with a working one.';

const when = (iso) => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'at an unknown time');

export function stateLine(st) {
  const who = st.login ? ` as ${st.login.label}` : '';
  const via = st.upstream ? ` via ${st.upstream} (${st.authLabel})` : '';
  switch (st.state) {
    case 'off': return st.upstream
      ? `${STATE_TEXT.off}: Worca connects directly. Turn on Use a corporate proxy to use ${st.upstream}.`
      : `${STATE_TEXT.off}: turn on Use a corporate proxy, enter its host and port, then Save.`;
    case 'ready': return `${STATE_TEXT.ready}:${via}${who}.`;
    case 'no-login': return `${STATE_TEXT['no-login']}:${via}. Log in with your domain, user name and password.`;
    case 'needs-login': return `${STATE_TEXT['needs-login']}: the corporate proxy rejected the saved login${st.login ? ` for ${st.login.label}` : ''} ${when(st.login && st.login.rejected && st.login.rejected.at)}, so Worca sends no credentials. ${st.managed ? MANAGED_REJECTED_FIX : 'Log in again (worca proxy login).'}`;
    case 'error': return `${STATE_TEXT.error}: ${st.error}`;
    default: return `${STATE_TEXT['not-configured']}: enter the corporate proxy host and port, then Save (or set HTTPS_PROXY).`;
  }
}

export function proxyState({ env = process.env, networkProxy, login = readProxyLogin(), live = null, expectRunning = false,
  localUrl = null, enabled = true, unusable = null } = {}) {
  const saved = login && !login.error ? login : null;
  const base = { login: saved ? loginView(saved) : null, loginError: login && login.error ? login.error : null,
    running: !!live, restartNeeded: false, warnings: [], localUrl };
  const done = (st) => ({ ...st, line: stateLine(st) });
  const up = resolveUpstream({ env, settings: networkProxy, login: saved });
  if (!enabled) {
    const where = up && !up.error
      ? { upstream: upstreamLabel(up.host, up.port), source: up.source, auth: up.auth, authLabel: AUTH_LABELS[up.auth] } : {};
    return done({ ...base, state: 'off', text: STATE_TEXT.off, ...where });
  }
  if (unusable) return done({ ...base, state: 'error', text: STATE_TEXT.error, error: unusable });
  if (!up) return done({ ...base, state: 'not-configured', text: STATE_TEXT['not-configured'] });
  if (up.error) return done({ ...base, state: 'error', text: STATE_TEXT.error, source: up.source, error: up.error });
  const tripped = live ? live.state === 'tripped' : !!(up.login && up.login.rejected);
  const state = tripped ? 'needs-login' : up.auth === 'none' ? 'no-login' : 'ready';
  return done({ ...base, state, text: STATE_TEXT[state], upstream: upstreamLabel(up.host, up.port), source: up.source,
    auth: up.auth, authLabel: AUTH_LABELS[up.auth], warnings: up.warnings, restartNeeded: expectRunning && !live });
}
