import { execFile, execFileSync } from 'node:child_process';
import { devNull, homedir } from 'node:os';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { blockedGitFile, gitPlace, realFrom, worktreeEntryOf } from './git-pointer.mjs';
import { openCheckoutParent } from './mount-folder.mjs';
import { agentIdentity } from './agent-user.mjs';

const LIST_ARGS = ['config', '--list', '--show-scope', '--show-origin', '-z'];
const LIST_TIMEOUT_MS = 10_000;
const listTimeout = (budget) => (budget > 0 ? Math.min(budget, LIST_TIMEOUT_MS) : LIST_TIMEOUT_MS);
const UNTRUSTED = new Set(['local', 'worktree']);

export function noHooksPath(platform = process.platform) {
  if (platform !== 'win32') return devNull;
  return join(process.env.WORCA_HOME || join(homedir(), '.worca-cc'), 'no-hooks');
}

export function parseConfigList(out, { origin = false } = {}) {
  const parts = String(out || '').split('\0');
  const list = [];
  const step = origin ? 3 : 2;
  for (let i = 0; i + step - 1 < parts.length; i += step) {
    const kv = parts[i + step - 1];
    const nl = kv.indexOf('\n');
    list.push({ scope: parts[i], ...(origin ? { origin: parts[i + 1] } : {}),
      key: nl < 0 ? kv : kv.slice(0, nl), value: nl < 0 ? null : kv.slice(nl + 1) });
  }
  return list;
}

const norm = (key) => {
  const a = key.indexOf('.'), b = key.lastIndexOf('.');
  return a === b ? key.toLowerCase() : `${key.slice(0, a).toLowerCase()}${key.slice(a, b)}${key.slice(b).toLowerCase()}`;
};
const valueOf = (e) => (e.value == null ? 'true' : e.value);

// Why: Any other ssh option in a repository's config, like ProxyCommand or -F, could run a command.
const SAFE_WORD = /^[A-Za-z0-9_./~@%+=:,-]+$/;
const SAFE_SSH_OPT = /^(IdentitiesOnly=(yes|no)|IdentityFile=.+|Port=\d+)$/i;
export function safeLocalSshCommand(v) {
  const w = String(v ?? '').trim().split(/\s+/);
  if (w[0] !== 'ssh' || !w.every((x) => SAFE_WORD.test(x))) return false;
  for (let i = 1; i < w.length; i += 2) {
    if (w[i] === '-i' || w[i] === '-p') { if (w[i + 1] == null) return false; continue; }
    if (w[i] === '-o' && SAFE_SSH_OPT.test(w[i + 1] ?? '')) continue;
    return false;
  }
  return true;
}
const LFS = { clean: 'git-lfs clean -- %f', smudge: 'git-lfs smudge -- %f', process: 'git-lfs filter-process' };

const FIRST_WINS = [/^remote\..+\.(uploadpack|receivepack)$/, /^core\.gitproxy$/];
const NAMED = [
  [/^diff\.external$/, ''],
  [/^filter\..+\.(clean|smudge|process)$/, ''],
  [/^diff\..+\.textconv$/, 'cat'],
  // Why: An empty diff command makes a diff fail, but without this row the command an agent planted can run as worca.
  [/^diff\..+\.command$/, ''],
  [/^merge\..+\.driver$/, 'git merge-file --marker-size=%L %A %O %B'],
  [/^http\..+\.sslverify$/, 'true'],
  [/^http\..+\.curloptresolve$/, ''],
  [/^trailer\..+\.(command|cmd)$/, ''],
];

const PROXY_KEY = /^(http\.proxy|http\..+\.proxy|remote\..+\.proxy)$/;
export function envProxy(env, url = '') {
  const names = /^http:/i.test(url) ? ['http_proxy'] : ['https_proxy', 'HTTPS_PROXY'];
  for (const k of [...names, 'all_proxy', 'ALL_PROXY']) if (env?.[k]) return env[k];
  return '';
}

export function guardEntries(list, { env = process.env, hooks = false, isolated = agentIdentity() !== null } = {}) {
  const all = (list || []).map((e) => ({ ...e, key: norm(e.key) }));
  const trusted = all.filter((e) => !UNTRUSTED.has(e.scope));
  const local = all.filter((e) => UNTRUSTED.has(e.scope));
  const lastOf = (rows, ...keys) => { let v; for (const e of rows) if (keys.includes(e.key)) v = valueOf(e); return v; };
  const refused = local.find((e) => FIRST_WINS.some((re) => re.test(e.key)))?.key ?? null;
  const worktrees = local.filter((e) => e.key === 'core.worktree').map((e) => ({ scope: e.scope, value: valueOf(e) }));
  // Why: Git reads this flag from the shared file alone, so a later false elsewhere never turns it off.
  const worktreeConfig = local.some((e) => e.key === 'extensions.worktreeconfig' && !/^(false|no|off|0|)$/i.test(valueOf(e).trim()));
  const entries = [];
  const pin = (key, fallback) => entries.push([key, lastOf(trusted, key) ?? fallback]);
  const replay = (match) => { for (const e of trusted) if (match(e.key)) entries.push([e.key, valueOf(e)]); };

  if (!hooks || isolated) entries.push(['core.hooksPath', noHooksPath()]);
  pin('core.fsmonitor', 'false');
  const localSsh = lastOf(local, 'core.sshcommand');
  entries.push(['core.sshCommand', localSsh !== undefined && safeLocalSshCommand(localSsh) ? localSsh
    : lastOf(trusted, 'core.sshcommand') ?? (env.GIT_SSH ? `'${String(env.GIT_SSH).replace(/'/g, `'\\''`)}'` : 'ssh')]);
  pin('core.askPass', '');
  entries.push(['core.editor', ':'], ['sequence.editor', ':']);
  pin('core.alternateRefsCommand', '');
  const openpgp = lastOf(trusted, 'gpg.program', 'gpg.openpgp.program') ?? 'gpg';
  entries.push(['gpg.program', openpgp], ['gpg.openpgp.program', openpgp]);
  pin('gpg.x509.program', 'gpgsm');
  pin('gpg.ssh.program', 'ssh-keygen');
  pin('gpg.ssh.defaultKeyCommand', '');
  pin('http.sslVerify', 'true');
  entries.push(['http.curloptResolve', '']); replay((k) => k === 'http.curloptresolve');
  // Why: Git runs every helper it finds: without the empty one first, the repository's own would run too.
  entries.push(['credential.helper', '']); replay((k) => /^credential\.(.+\.)?helper$/.test(k));
  entries.push(['protocol.ext.allow', 'never']);
  pin('submodule.recurse', 'false');
  pin('fetch.recurseSubmodules', 'false');
  pin('push.recurseSubmodules', 'no');

  const seen = new Set(entries.map(([k]) => norm(k)));
  for (const e of local) {
    if (seen.has(e.key)) continue;
    if (PROXY_KEY.test(e.key)) {
      seen.add(e.key);
      const url = /^http\.(.+)\.proxy$/.exec(e.key)?.[1] ?? '';
      entries.push([e.key, lastOf(trusted, e.key) ?? lastOf(trusted, 'http.proxy') ?? envProxy(env, url)]);
      continue;
    }
    const named = NAMED.find(([re]) => re.test(e.key));
    if (!named) continue;
    seen.add(e.key);
    const lfs = /^filter\.lfs\.(clean|smudge|process)$/.exec(e.key);
    const localVal = lastOf(local, e.key);
    if (lfs && localVal === LFS[lfs[1]]) { entries.push([e.key, localVal]); continue; }
    if (/curloptresolve$/.test(e.key)) { entries.push([e.key, '']); replay((k) => k === e.key); continue; }
    pin(e.key, named[1]);
  }
  return { entries, refused, worktrees, worktreeConfig };
}

// Why: System config stays trusted: with GIT_CONFIG_NOSYSTEM git can lose git-lfs and the
// credential helper, so checkouts hold bare LFS pointers and pushes fail.
export function withGitConfig(env, entries) {
  const out = { ...env };
  const n = Number.parseInt(out.GIT_CONFIG_COUNT, 10);
  let i = Number.isInteger(n) && n > 0 ? n : 0;
  for (const [k, v] of entries) { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; i++; }
  out.GIT_CONFIG_COUNT = String(i);
  return out;
}

const refusal = (cwd, key) => Object.assign(
  new Error(`worca will not run git in ${cwd}: its repository config sets ${key}, which would make git ${key === 'core.worktree'
    ? 'write files outside the checkout' : 'run a command'} as worca. Remove it (git config --unset-all ${key}) and try again.`),
  { code: 'GIT_CONFIG_REFUSED', key },
);

export function worktreeIsOwnCheckout(cwd, value, scope = 'local', worktreeConfig = false) {
  try {
    const place = gitPlace(cwd);
    if (!place) return false;
    if (scope === 'local' && !worktreeConfig && existsSync(join(place.gitDir, 'commondir'))) return true;
    return realFrom(place.gitDir, value) === place.top;
  } catch { return false; }
}

const unreadable = (cwd, why) => Object.assign(new Error(`git config could not be read in ${cwd}: ${why}`), { code: 'GIT_CONFIG_UNREADABLE' });
function refuseHeld(cwd, env) {
  const file = cwd && blockedGitFile(cwd, { ownIndex: !!env.GIT_INDEX_FILE });
  if (file) throw unreadable(cwd, `${file} is not a file`);
}
function finish(cwd, env, opts, listed) {
  if (listed.error) throw unreadable(cwd, listed.error);
  const { entries, refused, worktrees, worktreeConfig } = guardEntries(listed.list || parseConfigList(listed.stdout, { origin: true }), { env, hooks: opts.hooks });
  if (refused) throw refusal(cwd, refused);
  if (worktrees.some((w) => !worktreeIsOwnCheckout(cwd, w.value, w.scope, worktreeConfig))) throw refusal(cwd, 'core.worktree');
  return withGitConfig(env, entries);
}
const listFailure = (err, stderr) => (err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? null : (String(stderr || '').trim() || err.message));

const MEMO_TTL_MS = 30_000;
const MEMO_MAX = 256;
let RACY_MS = 2_000;
const memo = new Map();
let listings = 0;

const realOr = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
const memoKey = (cwd, env) => [realOr(cwd), ...Object.keys(env).filter((k) => /^GIT_/.test(k)
  || ['HOME', 'XDG_CONFIG_HOME', 'USERPROFILE', 'PREFIX'].includes(k)).sort().map((k) => `${k}=${env[k]}`)].join('\0');

// Why: An agent can put a file's size and mtime back, never its ctime: without ctime a planted command stays unseen.
function stampOf(p) {
  try {
    const s = statSync(p, { bigint: true });
    if (s.isDirectory()) return { id: 'dir', ns: 0n };
    return { id: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`, ns: s.mtimeNs > s.ctimeNs ? s.mtimeNs : s.ctimeNs };
  } catch (err) {
    return err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? { id: '-', ns: 0n } : null;
  }
}

function dependsOn(cwd, env, list) {
  // Why: With GIT_DIR set git reads another repository than the one watched below, so a planted command goes unseen.
  if (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_COMMON_DIR) return null;
  const files = new Set();
  let place;
  try { place = gitPlace(cwd); } catch { return null; }
  if (!place) return null;
  const { top, gitDir, common } = place;
  for (let d = realOr(cwd); ; d = dirname(d)) { files.add(join(d, '.git')); if (d === top) break; }
  for (const d of new Set([gitDir, common])) for (const f of ['config', 'config.worktree', 'HEAD', 'commondir']) files.add(join(d, f));
  const home = env.HOME || homedir();
  if (env.GIT_CONFIG_GLOBAL) files.add(resolve(env.GIT_CONFIG_GLOBAL));
  else { files.add(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'git', 'config')); files.add(join(home, '.gitconfig')); }
  if (env.GIT_CONFIG_SYSTEM) files.add(resolve(env.GIT_CONFIG_SYSTEM));
  for (const e of list) {
    let from = null;
    if (e.origin?.startsWith('file:')) {
      from = e.origin.slice(5);
      // Why: join() drops a `link/..` that git follows: the wrong file is watched, and a planted command goes unseen.
      from = isAbsolute(from) ? from : `${top}/${from}`;
      files.add(from);
    } else if (e.origin !== 'command line:') return null;
    if (!/^include(if\..*)?\.path$/i.test(e.key)) continue;
    const v = String(e.value ?? '');
    // Why: An include that cannot be located (`~user/…`) can gain a planted command unseen, so nothing is reused.
    if (!v || !from || v.startsWith('%') || (v.startsWith('~') && !v.startsWith('~/'))) return null;
    files.add(v.startsWith('~/') ? join(home, v.slice(2)) : isAbsolute(v) ? v : `${dirname(from)}/${v}`);
  }
  return [...files];
}

function memoGet(key) {
  const m = memo.get(key);
  if (!m) return null;
  if (Date.now() - m.at >= MEMO_TTL_MS || m.files.some((f, i) => stampOf(f)?.id !== m.stamps[i])) { memo.delete(key); return null; }
  return m.list;
}
function memoPut(key, cwd, env, list, listedAtMs) {
  const files = dependsOn(cwd, env, list);
  if (!files) return;
  const stamps = files.map(stampOf);
  // Why: A file written in the same clock tick as the listing would look unchanged later.
  const floor = BigInt(Math.floor(listedAtMs - RACY_MS)) * 1_000_000n;
  if (stamps.some((s) => !s || s.ns >= floor)) return;
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
  memo.set(key, { list, files, stamps: stamps.map((s) => s.id), at: listedAtMs });
}
const listed = (key, cwd, env, startedAt, stdout, err, stderr) => {
  listings += 1;
  if (err) return { error: listFailure(err, stderr) };
  const list = parseConfigList(stdout, { origin: true });
  memoPut(key, cwd, env, list, startedAt);
  return { list };
};

export async function guardedGitEnv(cwd, { env = process.env, hooks = false, timeout = 0, execFile: exec = execFile, platform = process.platform } = {}) {
  refuseHeld(cwd, env);
  const key = cwd && exec === execFile ? memoKey(cwd, env) : null;
  const hit = key && memoGet(key);
  if (hit) return finish(cwd, env, { hooks }, { list: hit });
  const shared = key && inflight.get(key);
  if (shared && !(timeout > 0 && timeout < shared.timeout)) {
    await shared.promise.catch(() => {});
    const now = memoGet(key);
    if (now) { joined += 1; return finish(cwd, env, { hooks }, { list: now }); }
  }
  const own = listOnce(key, cwd, env, timeout, exec, platform);
  if (key) {
    const entry = { promise: own, timeout: timeout > 0 ? timeout : Infinity };
    inflight.set(key, entry);
    own.finally(() => { if (inflight.get(key) === entry) inflight.delete(key); }).catch(() => {});
  }
  return finish(cwd, env, { hooks }, await own);
}
const inflight = new Map();
let joined = 0;
async function listOnce(key, cwd, env, timeout, exec, platform) {
  const list = () => new Promise((done) => {
    exec('git', LIST_ARGS, { cwd, env, timeout: listTimeout(timeout), killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => done({ err, stdout, stderr }));
  });
  let startedAt = Date.now();
  let r = await list();
  // Why: On Windows git cannot read a config file while another process replaces it: list it once more.
  if (r.err && platform === 'win32' && LIST_BUSY.test(String(r.stderr || ''))) {
    await new Promise((res) => setTimeout(res, LIST_RETRY_MS));
    startedAt = Date.now();
    r = await list();
  }
  return key ? listed(key, cwd, env, startedAt, r.stdout, r.err, r.stderr)
    : { stdout: r.err ? '' : r.stdout, error: r.err ? listFailure(r.err, r.stderr) : null };
}
const LIST_BUSY = /Permission denied|unable to access/i;
const LIST_RETRY_MS = 150;

export function guardedGitEnvSync(cwd, { env = process.env, hooks = false, timeout = 0 } = {}) {
  refuseHeld(cwd, env);
  const key = cwd ? memoKey(cwd, env) : null;
  const hit = key && memoGet(key);
  if (hit) return finish(cwd, env, { hooks }, { list: hit });
  const startedAt = Date.now();
  let stdout = '', error = null;
  try {
    stdout = execFileSync('git', LIST_ARGS, { cwd, env, timeout: listTimeout(timeout), killSignal: 'SIGKILL', windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 }).toString();
  } catch (err) { error = err; }
  return finish(cwd, env, { hooks }, key ? listed(key, cwd, env, startedAt, stdout, error, error?.stderr)
    : { stdout, error: error ? listFailure(error, error?.stderr) : null });
}

// Why: execFile starts git even when its signal is aborted already, so git could still write after a stop.
export const abortedGit = () => ({ ok: false, code: -1, stdout: '', stderr: 'The operation was aborted' });

export const _testing = {
  listings: () => listings,
  joined: () => joined,
  clearMemo: () => { memo.clear(); inflight.clear(); },
  setRacyMs: (ms) => { const prev = RACY_MS; RACY_MS = ms; return prev; },
};

export async function guardedWorktreeAdd(projectDir, dir, commitish, {
  branch = null, detach = false, force = false, env = process.env, configArgs = [], timeout = 120_000, signal, undo = null,
} = {}) {
  const failed = (stderr) => ({ ok: false, code: -1, stdout: '', stderr });
  const run = async (cwd, args, { place = {}, ready = async () => {} } = {}) => {
    let guarded;
    if (signal?.aborted) return abortedGit();
    try { guarded = await guardedGitEnv(cwd, { env }); await ready(); } catch (err) { return failed(err.message); }
    if (signal?.aborted) return abortedGit();
    return new Promise((done) => {
      execFile('git', [...configArgs, ...args], { cwd, env: { ...guarded, ...place }, timeout, signal, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout, stderr) => done({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || '') || (err ? String(err.message) : ''),
        }));
    });
  };
  const add = await run(projectDir, ['worktree', 'add', '--no-checkout', ...(force ? ['--force'] : []), ...(detach ? ['--detach'] : []),
    ...(branch ? ['-b', branch] : []), '--', dir, commitish]);
  if (!add.ok) return add;
  const fill = async () => {
    const replaced = `${dir} was replaced while its files were checked out; what stands there now was left alone`;
    const other = { ...failed(replaced), replaced: true };
    const parent = await openCheckoutParent(dir);
    const folder = parent && await parent.child(basename(dir)).finally(() => parent.close());
    if (!folder) return other;
    // Why: An agent can swap the folder while the guard lists its config: look again right
    // before git writes, or git writes into what stands there now.
    const stillThere = async () => { if (!(await folder.same())) throw new Error(replaced); };
    try {
      const entry = await worktreeEntryOf(folder);
      if (!entry || existsSync(join(entry, 'index'))) return other;
      // Why: Another worktree can take this place at any moment: reset --hard or
      // checkout -f here would destroy the uncommitted work in it.
      const r = await run(folder.at(), ['read-tree', '-m', '-u', 'HEAD'], { place: { GIT_DIR: entry, GIT_WORK_TREE: '.' }, ready: stillThere });
      return await folder.same() ? r : other;
    } finally { await folder.close(); }
  };
  const checkout = await fill().catch((err) => ({ ...failed(err.message), replaced: true }));
  if (checkout.ok) return { ...checkout, stdout: add.stdout + checkout.stdout, stderr: add.stderr + checkout.stderr };
  if (undo) await undo({ replaced: !!checkout.replaced });
  else if (!checkout.replaced) await run(projectDir, ['worktree', 'remove', '--force', '--', dir]);
  return checkout;
}
