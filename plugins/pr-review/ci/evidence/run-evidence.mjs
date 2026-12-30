import { spawn as nodeSpawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toolsProblem } from './host.mjs';
import { findChrome as realFindChrome, launchChrome as realLaunchChrome, connect as realConnect } from './cdp.mjs';
import { checkNonFunctional, checkPerformance, checkRoute } from './checks.mjs';
import { loadEvidenceConfig, MAP_ENTRY_MS, MAP_MAX_RUN, MAP_SCRIPT_CHECKS } from './config.mjs';
import { isOpenWarning, settleRepeat, settleWarnings, stripOwnLabels } from './repeat.mjs';
import { MAX_CHECKS, MAX_SCREENSHOTS, parseEvidenceText, statusOfChecks, checkError, EVIDENCE_VERSION, EVIDENCE_MAX_BYTES } from './format.mjs';
import { DEFAULT_CRITERIA_DIR } from '../labels-config.mjs';
import { liveCheckOf } from '../../gate/scan-checkout.mjs';

const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}(?:[~^]\d{0,3})*$/;
const HEAD = /^[0-9a-f]{40}$/;
const LOG_KEEP = 200 * 1024;
const PREPARE_MS = 60000;
const WARNINGS_LEAVE_MS = 5000;
const HAND_OVER_BY_MS = 38 * 60000;
const FLAGS = ['checkout', 'base-ref', 'head', 'out'];
const USER_FLAGS = ['app-user', 'checks-user'];
const OPTIONAL_FLAGS = ['bundle'];
const USER_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
const FORBIDDEN_GROUPS = ['sudo', 'admin', 'wheel', 'docker'];

export const BASE_CHANGED = 'a tracked file of the base copy changed after it was made, so the check was not run on it';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = String(argv[i] ?? '').replace(/^--/, '');
    if (!(FLAGS.includes(k) || USER_FLAGS.includes(k) || OPTIONAL_FLAGS.includes(k)) || argv[i + 1] === undefined) return { problem: `unknown or incomplete argument "${String(argv[i]).slice(0, 40)}"` };
    a[k] = argv[i + 1];
  }
  for (const k of FLAGS) if (!a[k]) return { problem: `--${k} is required` };
  if (!HEAD.test(a.head)) return { problem: '--head must be a 40-character commit id' };
  if (!REF.test(a['base-ref'])) return { problem: '--base-ref is not a valid branch name' };
  for (const k of USER_FLAGS) if (a[k] !== undefined && !USER_NAME.test(a[k])) return { problem: `--${k} is not a valid user name` };
  if ((a['app-user'] === undefined) !== (a['checks-user'] === undefined)) return { problem: '--app-user and --checks-user go together' };
  if (a['app-user'] !== undefined && a['app-user'] === a['checks-user']) return { problem: '--app-user and --checks-user must differ' };
  return { args: a };
}

const sudo = (args) => execFileSync('sudo', ['-n', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function realUserReady(user, { other } = {}) {
  try {
    sudo(['-u', user, 'true']);
    const groups = execFileSync('id', ['-Gn', user], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split(/\s+/);
    if (groups.some((g) => FORBIDDEN_GROUPS.includes(g))) return { ok: false, why: 'the user is in a group that gives it more rights' };
    if (other && groups.includes(other)) return { ok: false, why: "the user is in the other user's group" };
    return { ok: true };
  } catch (e) { return { ok: false, why: String(e?.message ?? e).slice(0, 200) }; }
}

export async function realEndUser(user, run = sudo, wait = sleep) {
  for (let i = 0; i < 20; i++) {
    try { run(['pkill', '-KILL', '-u', user]); } catch {}
    let out = '';
    try { out = run(['pgrep', '-c', '-u', user]); } catch (e) { out = String(e?.stdout ?? ''); }
    if (String(out).trim() === '0') return true;
    await wait(100);
  }
  return false;
}

function realKill(pid, signal, user) {
  if (!user) return process.kill(pid, signal);
  return sudo(['-u', user, 'kill', `-${String(signal).replace(/^SIG/, '')}`, '--', String(pid)]);
}

function sudoBuffer(args, timeout = 5000) {
  return execFileSync('sudo', ['-n', ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 1024 * 1024 });
}

export async function realReadHandover(user, file, run = sudoBuffer) {
  let buf;
  try {
    buf = run(['-u', user, 'dd', `if=${file}`, 'iflag=nofollow,nonblock', 'bs=65536', 'count=5', 'status=none'], 5000);
  } catch (e) {
    return /No such file/.test(String(e?.stderr ?? e?.message ?? '')) ? null : { bad: 'the checks file is a link or could not be opened' };
  }
  if (buf.length > EVIDENCE_MAX_BYTES) return { bad: `the checks file is larger than ${EVIDENCE_MAX_BYTES} bytes` };
  return buf.toString('utf8');
}

const realHandOver = (user, paths) => { sudo(['chown', '-R', '-h', '-P', `${user}:`, ...paths]); };

const realRemoveRoot = (root) => { sudo(['rm', '-rf', '--', root]); };

const gitExec = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function tailLog(file) {
  try {
    if (statSync(file).size <= LOG_KEEP) return;
    const buf = readFileSync(file);
    writeFileSync(file, buf.subarray(buf.length - LOG_KEEP));
  } catch {}
}

function hashPath(root, rel) {
  const abs = join(root, rel);
  const st = lstatSync(abs);
  if (st.isSymbolicLink()) return `l:${createHash('sha256').update(readlinkSync(abs)).digest('hex')}`;
  if (st.isFile()) return `f:${createHash('sha256').update(readFileSync(abs)).digest('hex')}`;
  throw new Error('not a file');
}

function readChecksFile(file) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (e) { return e?.code === 'ENOENT' ? null : { bad: 'the checks file is a link or could not be opened' }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { bad: 'the checks file is not a regular file' };
    if (st.size > EVIDENCE_MAX_BYTES) return { bad: `the checks file is larger than ${EVIDENCE_MAX_BYTES} bytes` };
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const n = readSync(fd, buf, got, st.size - got, got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got).toString('utf8');
  } catch { return { bad: 'the checks file could not be read' }; } finally { try { closeSync(fd); } catch {} }
}

function recordTree(root, listing) {
  const record = new Map();
  for (const line of listing.split('\0')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (line.slice(0, tab).split(' ')[1] === 'commit') continue;
    const rel = line.slice(tab + 1);
    record.set(rel, hashPath(root, rel));
  }
  return record;
}

const cleanText = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);
const cleanName = (s) => String(s).replace(/[^A-Za-z0-9 ._:/#()-]/g, '_').slice(0, 80) || 'Check';
const cleanRoute = (s) => String(s).replace(/[^A-Za-z0-9/#?=&._-]/g, '_').slice(0, 200);

export function settleChecks(all) {
  const settle = (c, i) => {
    const err = checkError(c, i);
    if (!err) return c;
    const invalid = { id: c?.id, kind: c?.kind, name: 'Invalid check result', status: 'fail', detail: cleanText(`invalid check result: ${err}`, 400) };
    return checkError(invalid, i) ? { ...invalid, id: `invalid-${i + 1}`, kind: 'functional' } : invalid;
  };
  const byId = new Map();
  for (const c of all) {
    const first = byId.get(c?.id);
    const check = settle(c, first ? first.i : byId.size);
    if (!first) byId.set(c?.id, { i: byId.size, check });
    else if (check.status === 'fail' && first.check.status !== 'fail') first.check = check;
  }
  const checks = [...byId.values()].map((x) => x.check);
  const status = statusOfChecks(checks);
  if (checks.length <= MAX_CHECKS) return { checks, status, cut: 0 };
  const room = MAX_CHECKS - 1;
  const rank = (c) => (c.status === 'fail' ? 0 : c.status === 'not-run' ? 1 : c.status === 'warn' ? 2 : 3);
  const keep = new Set(checks.map((c, i) => ({ c, i })).sort((x, y) => rank(x.c) - rank(y.c) || x.i - y.i).slice(0, room).map((x) => x.c));
  const dropped = checks.filter((c) => !keep.has(c));
  const failed = dropped.filter((c) => c.status === 'fail').length;
  const notRun = dropped.filter((c) => c.status === 'not-run').length;
  const note = { id: 'checks-cut', kind: 'functional', name: 'Checks not shown', status: failed ? 'fail' : notRun ? 'not-run' : 'warn',
    detail: `${dropped.length} more checks ran and are not shown; ${failed || 'none'} of them failed${notRun ? `; ${notRun} of them did not run` : ''}` };
  return { checks: [...checks.filter((c) => keep.has(c)), note], status, cut: dropped.length };
}

export async function main(argv, deps = {}) {
  const d = {
    spawn: nodeSpawn,
    exec: gitExec,
    findChrome: realFindChrome,
    launchChrome: realLaunchChrome,
    connect: realConnect,
    now: Date.now,
    fetch: globalThis.fetch,
    kill: realKill,
    userReady: realUserReady,
    endUser: realEndUser,
    removeUserRoot: realRemoveRoot,
    handOver: realHandOver,
    toolsSafe: ({ chrome }) => { const why = toolsProblem({ chrome }); return why ? { ok: false, why } : { ok: true }; },
    readHandover: realReadHandover,
    ...deps,
  };
  const parsed = parseArgs(argv);
  if (parsed.problem) {
    console.error(`pr-review browser checks: ${parsed.problem}`);
    return 2;
  }
  const { 'base-ref': baseRef, head, out, bundle, 'app-user': appUser, 'checks-user': checksUser } = parsed.args;
  const checkout = resolve(parsed.args.checkout);
  const users = Boolean(appUser);
  const criteriaDir = DEFAULT_CRITERIA_DIR;
  const startedAt = Date.now();
  mkdirSync(out, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'pr-review-evidence-'));
  const home = join(out, '..', 'evidence-home');
  mkdirSync(home, { recursive: true });

  const groups = [];
  const shots = [];
  let checks = [];
  let verdict = { status: null, reason: null };

  let endedOk = null;
  const endUserOnce = async () => {
    if (!users) return true;
    if (endedOk === null) {
      let app = false;
      let checksOk = false;
      try { app = (await d.endUser(appUser)) === true; } catch {}
      try { checksOk = (await d.endUser(checksUser)) === true; } catch {}
      endedOk = app && checksOk;
    }
    return endedOk;
  };

  let session = null;
  let chrome = null;
  let browserClosed = false;
  const closeBrowser = async () => {
    if (browserClosed) return;
    browserClosed = true;
    try { session?.close?.(); } catch {}
    try { await chrome?.close?.(); } catch {}
  };

  const write = async (status, reason = null, { skipEnd = false } = {}) => {
    await closeBrowser();
    if (users && !skipEnd && !(await endUserOnce())) { status = 'error'; reason = 'user-unavailable'; }
    const body = { version: EVIDENCE_VERSION, status, ...(reason ? { reason } : {}), head, base: baseRef, checks: [], screenshots: [] };
    body.screenshots = shots.slice(0, MAX_SCREENSHOTS);
    for (const c of checks) if (c?.screenshot && !body.screenshots.includes(c.screenshot)) delete c.screenshot;
    const settled = settleChecks(checks);
    body.checks = settled.checks;
    if (settled.cut) console.log(`pr-review browser checks: ${settled.cut} checks are not shown (the list holds ${MAX_CHECKS})`);
    if (status === null) body.status = settled.status;
    if (body.status === 'error' && !body.reason) body.reason = 'no-pass';
    let text = JSON.stringify(body, null, 2);
    let again = parseEvidenceText(text, { head });
    if (!again.ok) {
      console.log(`pr-review browser checks: the result did not validate: ${again.error}`);
      body.status = 'error';
      body.reason = 'command-failed';
      body.checks = [];
      body.screenshots = [];
      text = JSON.stringify(body, null, 2);
      again = parseEvidenceText(text, { head });
    }
    writeFileSync(join(out, 'evidence.json'), text);
    const ev = again.evidence ?? { status: 'error', checks: [] };
    const failed = ev.checks.filter((c) => c.status === 'fail').length;
    console.log(`pr-review browser checks: ${ev.status}: ${ev.checks.length} checks, ${failed} failed`);
  };

  let userRoot = null;
  let libDir = null;
  const makeLib = (dir) => {
    try {
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o755);
      const here = dirname(fileURLToPath(import.meta.url));
      for (const name of ['user.mjs', 'cdp.mjs']) {
        copyFileSync(join(here, name), join(dir, name));
        chmodSync(join(dir, name), 0o644);
      }
      return dir;
    } catch { return null; }
  };
  const libEnv = () => (libDir ? { PR_REVIEW_USER_LIB: join(libDir, 'user.mjs') } : {});
  const roleDir = (role) => join(userRoot, role);
  const env = (extra = {}, role = 'app') => ({ PATH: process.env.PATH ?? '', LANG: process.env.LANG ?? 'C.UTF-8', CI: 'true', HOME: userRoot ? join(roleDir(role), 'home') : home, TMPDIR: userRoot ? join(roleDir(role), 'tmp') : tmp, ...extra });
  const userOf = (role) => (role === 'checks' ? checksUser : appUser);

  const spawnProject = (cmd, cwd, childEnv, fd, role = 'app') => (users
    ? d.spawn('sudo', ['-n', '-u', userOf(role), 'env', '-i', ...Object.entries(childEnv).map(([k, v]) => `${k}=${v}`), 'sh', '-c', cmd], { cwd, detached: true, stdio: ['ignore', fd, fd] })
    : d.spawn('sh', ['-c', cmd], { cwd, env: childEnv, detached: true, stdio: ['ignore', fd, fd] }));

  let checksSeq = 0;
  const checksFile = (role = 'app') => (userRoot ? join(roleDir(role), 'handover', `checks-${++checksSeq}.json`) : join(mkdtempSync(join(tmp, 'checks-')), 'checks.json'));

  const runCommand = (cmd, cwd, childEnv, logFile, timeoutMs, role = 'app') => new Promise((resolve) => {
    const fd = openSync(logFile, 'a');
    const child = spawnProject(cmd, cwd, childEnv, fd, role);
    child.user = users ? userOf(role) : undefined;
    groups.push(child);
    let timer;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { closeSync(fd); } catch {}
      tailLog(logFile);
      resolve(r);
    };
    child.on('exit', (code) => finish({ code: code ?? 1, timedOut: false }));
    child.on('error', () => finish({ code: 1, timedOut: false }));
    timer = setTimeout(() => { stopGroup(child); finish({ code: 1, timedOut: true }); }, timeoutMs);
  });

  // Why: the build is made here, where no key is, and only run later. The project's files are read as the user that owns them.
  const packBuild = async (side, dir, role) => {
    if (!bundle) return;
    const part = join(bundle, `${side}.part`);
    try {
      mkdirSync(bundle, { recursive: true });
      const fd = openSync(part, 'w');
      const args = ['-C', dir, '--exclude=./.git', '-cf', '-', '.'];
      const child = users ? d.spawn('sudo', ['-n', '-u', userOf(role), 'tar', ...args], { stdio: ['ignore', fd, 'ignore'] }) : d.spawn('tar', args, { stdio: ['ignore', fd, 'ignore'] });
      const code = await new Promise((r) => { child.on('exit', r); child.on('error', () => r(1)); });
      closeSync(fd);
      if (code !== 0) throw new Error('tar failed');
      renameSync(part, join(bundle, `${side}.tar`));
    } catch {
      rmSync(part, { force: true });
      console.log(`pr-review browser checks: the ${side} build could not be packed`);
    }
  };

  function stopGroup(child) {
    try { d.kill(-child.pid, 'SIGKILL', child.user); } catch {}
  }

  async function startApp(config, cwd, logName, role = 'app') {
    const port = await freePort();
    const base = config.url.replace('{port}', String(port));
    const fd = openSync(join(out, logName), 'a');
    const child = spawnProject(config.start, cwd, env({ PORT: String(port) }, role), fd, role);
    child.user = users ? userOf(role) : undefined;
    try { closeSync(fd); } catch {}
    groups.push(child);
    let exited = false;
    child.on('exit', () => { exited = true; });
    child.on('error', () => { exited = true; });
    const readyUrl = new URL(config.readyPath, base).toString();
    await new Promise((r) => setImmediate(r));
    const until = Date.now() + config.timeouts.readyMs;
    while (Date.now() < until) {
      if (exited) return { reason: 'start-failed' };
      try {
        const res = await d.fetch(readyUrl, { signal: AbortSignal.timeout(2000) });
        if (res.status >= 200 && res.status < 400) return { base };
      } catch {}
      await sleep(Math.min(500, Math.max(0, until - Date.now())));
    }
    return { reason: exited ? 'start-failed' : 'not-ready' };
  }

  function baseScript(dir, script) {
    try {
      const real = realpathSync(join(dir, script));
      return statSync(real).isFile() && real.startsWith(realpathSync(dir) + sep) ? real : null;
    } catch { return null; }
  }

  function makeCopy(dir, rev) {
    const sha = String(d.exec(['rev-parse', '--verify', `${rev}^{commit}`], checkout)).trim();
    d.exec(['clone', '--local', '--no-hardlinks', '--no-checkout', '--quiet', '-c', 'core.hooksPath=/dev/null', '--', checkout, dir], checkout);
    d.exec(['-c', 'core.hooksPath=/dev/null', 'fetch', '--quiet', 'origin', '+refs/remotes/origin/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*'], dir);
    d.exec(['-c', 'core.hooksPath=/dev/null', 'checkout', '--quiet', '--detach', sha], dir);
  }

  try {
    if (users) {
      for (const [name, other] of [[appUser, checksUser], [checksUser, appUser]]) {
        const ready = await d.userReady(name, { other });
        if (!ready?.ok) {
          console.log(`pr-review browser checks: the user ${name} cannot be used: ${cleanText(ready?.why, 200)}`);
          await write('error', 'user-unavailable', { skipEnd: true });
          return 0;
        }
      }
    }
    const chromePath = d.findChrome();
    if (users) {
      let tools;
      try { tools = await d.toolsSafe({ chrome: chromePath }); } catch (e) { tools = { ok: false, why: String(e?.message ?? e) }; }
      if (!tools?.ok) {
        console.log(`pr-review browser checks: a tool the runner runs can be changed by other users: ${cleanText(tools?.why, 200)}`);
        await write('error', 'user-unavailable', { skipEnd: true });
        return 0;
      }
    }
    const live = liveCheckOf({ cwd: checkout, base: `origin/${baseRef}`, criteriaDir, exec: (a) => d.exec(a, checkout) });
    if (!live.required) { await write('not-needed'); return 0; }

    const loaded = loadEvidenceConfig({ cwd: checkout, base: `origin/${baseRef}`, criteriaDir });
    if (loaded.missing) { await write('not-configured'); return 0; }
    if (loaded.invalid) {
      console.log(`pr-review browser checks: ${cleanText(loaded.invalid, 500)}`);
      await write('error', 'invalid-config');
      return 0;
    }
    const config = loaded.config;

    let baseTree = null;
    const copies = [];
    const entriesById = new Map((config.checks ?? []).map((e) => [e.id, e]));
    const matched = (live.checks ?? []).map((id) => entriesById.get(id)).filter(Boolean);
    const copyOfBase = (name, rev) => {
      const dir = userRoot ? join(userRoot, 'checks', name) : join(tmp, name);
      makeCopy(dir, rev);
      const copy = { dir, record: null };
      copies.push(copy);
      try { copy.record = recordTree(dir, d.exec(['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], dir)); } catch {}
      return dir;
    };
    const ensureBaseTree = () => {
      baseTree ??= (async () => {
        try {
          return { dir: copyOfBase('base', `origin/${baseRef}`) };
        } catch { return { error: 'the base could not be built' }; }
      })();
      return baseTree;
    };
    const baseChanged = () => {
      try {
        return copies.some(({ dir, record }) => record === null || [...record].some(([rel, hash]) => hashPath(dir, rel) !== hash));
      } catch { return true; }
    };
    const needsBase = Boolean(config.prepare) || matched.some((e) => e.script) || config.routes.length > 0 || matched.some((e) => e.page)
      || (config.performance.enabled && config.performance.compareBase);
    if (users) {
      userRoot = mkdtempSync(join(tmpdir(), 'pr-review-evidence-users-'));
      chmodSync(userRoot, 0o755);
      for (const role of ['app', 'checks']) { mkdirSync(join(userRoot, role)); chmodSync(join(userRoot, role), 0o755); }
    }
    if (needsBase) await ensureBaseTree();
    if (users) {
      makeCopy(join(userRoot, 'app', 'pr'), 'HEAD');
      for (const name of ['home', 'tmp', 'handover']) mkdirSync(join(userRoot, 'app', name));
      for (const name of ['home', 'tmp', 'handover']) mkdirSync(join(userRoot, 'checks', name));
      chmodSync(join(userRoot, 'checks', 'handover'), 0o700);
      libDir = makeLib(join(userRoot, 'checks', 'lib'));
      await d.handOver(appUser, ['pr', 'home', 'tmp', 'handover'].map((n) => join(userRoot, 'app', n)));
      await d.handOver(checksUser, ['base', 'lib', 'home', 'tmp', 'handover'].map((n) => join(userRoot, 'checks', n)).filter((p) => existsSync(p)));
    }
    if (!users) libDir = makeLib(join(tmp, 'lib'));
    const projectDir = userRoot ? join(userRoot, 'app', 'pr') : checkout;

    if (config.setup.trim()) {
      const s = await runCommand(config.setup, projectDir, env({ PORT: '0' }), join(out, 'setup.log'), config.timeouts.setupMs);
      if (s.code !== 0) { await write('error', 'setup-failed'); return 0; }
    }
    await packBuild('head', projectDir, 'app');

    // Why: a page the script could not get ready is still named by the check that finds it covered.
    const prepareApp = async (url, logName) => {
      if (!config.prepare) return;
      const tree = await ensureBaseTree();
      const abs = tree.error || baseChanged() ? null : baseScript(tree.dir, config.prepare);
      if (!abs) { console.log('pr-review browser checks: the prepare script is not on the base branch'); return; }
      const r = await runCommand(`node "${abs}"`, tree.dir, env({ PORT: '0', PR_REVIEW_BASE_URL: url }, 'checks'), join(out, logName), PREPARE_MS, 'checks');
      if (r.code !== 0) console.log(`pr-review browser checks: the prepare script ${r.timedOut ? 'ran out of time' : `ended with code ${r.code}`}`);
    };

    const app = await startApp(config, projectDir, 'app.log');
    if (!app.base) { await write('error', app.reason); return 0; }
    await prepareApp(app.base, 'prepare.log');

    if (!chromePath) { await write('error', 'browser-missing'); return 0; }
    chrome = await d.launchChrome({ chrome: chromePath, userDataDir: join(tmp, 'chrome') });
    session = await d.connect(chrome);

    const saveShot = (prefix = '', scope = null) => async (name, buf) => {
      const file = `${prefix}${name}`;
      if (scope?.dead || shots.length >= MAX_SCREENSHOTS) return;
      writeFileSync(join(out, file), buf);
      shots.push(file);
    };

    const scopeOf = () => {
      const scope = { dead: false, targets: [] };
      scope.session = {
        send: async (method, params, sid) => {
          if (scope.dead) throw new Error('the check was cut');
          const res = await session.send(method, params, sid);
          if (method === 'Target.createTarget' && res?.targetId) scope.targets.push(res.targetId);
          return res;
        },
        on: (event, fn) => session.on(event, (...a) => { if (!scope.dead) fn(...a); }),
      };
      scope.cut = () => {
        scope.dead = true;
        for (const targetId of scope.targets) Promise.resolve(session.send('Target.closeTarget', { targetId })).catch(() => {});
      };
      return scope;
    };

    const deadline = d.now() + config.timeouts.checksMs;
    const realDeadline = Date.now() + config.timeouts.checksMs;
    const entryMs = d.entryMs ?? MAP_ENTRY_MS;
    let timedOut = false;
    const overTime = () => timedOut || (timedOut = d.now() > deadline);
    const ENTRY_CAP = Symbol('entry cap');
    const withinTime = async (fn, capMs) => {
      const left = Math.max(1, realDeadline - Date.now());
      const capped = capMs !== undefined && capMs < left;
      let timer;
      const limit = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), capped ? capMs : left); });
      try {
        const r = await Promise.race([fn(), limit]);
        if (r === 'timeout') {
          if (capped) return ENTRY_CAP;
          timedOut = true;
          return null;
        }
        return r;
      } finally { clearTimeout(timer); }
    };

    let baseAppUrl = null;
    let baseAppTry = null;
    // Why: a branch that is behind its base is compared with the commit it started from, so a later fix on the base is not held against it.
    const startTree = async () => {
      const tip = String(d.exec(['rev-parse', '--verify', `origin/${baseRef}^{commit}`], checkout)).trim();
      const from = String(d.exec(['merge-base', `origin/${baseRef}`, 'HEAD'], checkout)).trim();
      if (!HEAD.test(from) || from === tip) return ensureBaseTree();
      const dir = copyOfBase('start', from);
      if (users) await d.handOver(checksUser, [dir]);
      return { dir };
    };
    let baseBuildTry = null;
    const ensureBaseBuild = () => {
      baseBuildTry ??= (async () => {
        let tree;
        try { tree = await startTree(); } catch { tree = { error: 'the base could not be built' }; }
        if (tree.error) return tree;
        if (baseChanged()) return { error: BASE_CHANGED, changed: true };
        if (config.setup.trim()) {
          const st = await runCommand(config.setup, tree.dir, env({ PORT: '0' }, 'checks'), join(out, 'base-setup.log'), config.timeouts.setupMs, 'checks');
          if (st.code !== 0) return { error: 'the base could not be built' };
          if (baseChanged()) return { error: BASE_CHANGED, changed: true };
        }
        return tree;
      })();
      return baseBuildTry;
    };
    const ensureBaseApp = () => {
      baseAppTry ??= (async () => {
        const tree = await ensureBaseBuild();
        if (tree.error) return tree;
        const started = await startApp(config, tree.dir, 'base-app.log', 'checks');
        if (!started.base) return { error: 'the base could not be built' };
        await prepareApp(started.base, 'base-prepare.log');
        if (baseChanged()) return { error: BASE_CHANGED, changed: true };
        baseAppUrl = started.base;
        return { base: started.base };
      })();
      return baseAppTry;
    };

    const notRun = (u, detail) => ({ id: u.id, kind: u.kind, name: cleanName(u.name), status: 'not-run', ...(detail ? { detail } : {}), ...(u.route ? { route: cleanRoute(u.route) } : {}) });
    const failed = (list) => list.some((c) => c.status === 'fail');

    const phase = async (u, name, url) => {
      try {
        const scope = scopeOf();
        const got = await withinTime(() => u.run(url, { phase: name, scope }), u.entry ? entryMs : undefined);
        if (got === ENTRY_CAP || got === null) scope.cut();
        return got;
      } catch (e) {
        return [{ id: u.id, kind: u.kind, name: cleanName(u.name), status: 'fail', detail: cleanText(`the check could not run: ${e.message}`, 300) }];
      }
    };

    const changedBase = (u) => notRun(u, BASE_CHANGED);

    const compareWarnings = async (u, list) => {
      if (u.compare !== 'warnings' || !list.some(isOpenWarning)) return list;
      const cap = Math.min(realDeadline - Date.now(), deadline - d.now()) - WARNINGS_LEAVE_MS;
      if (cap <= 0) return settleWarnings(list, null);
      const got = await withinTime(async () => {
        const b = await ensureBaseApp();
        return b.error ? null : phase(u, 'base', b.base);
      }, cap);
      return settleWarnings(list, Array.isArray(got) && !baseChanged() ? got : null);
    };

    const repeatUnit = async (u) => {
      const first = await phase(u, 'first', app.base);
      if (u.tampered?.()) return [changedBase(u)];
      if (first === null) return null;
      if (first === ENTRY_CAP) return [notRun(u, `it ran out of its ${Math.round(entryMs / 1000)} s`)];
      if (!failed(first)) return first;
      if (overTime()) return settleRepeat({ first, repeat: null, base: null, baseError: null });
      if (u.tampered?.()) return [changedBase(u)];
      const again = await phase(u, 'repeat', app.base);
      if (u.tampered?.()) return [changedBase(u)];
      const repeat = Array.isArray(again) && !timedOut ? again : null;
      if (!repeat || !failed(repeat)) return settleRepeat({ first, repeat, base: null, baseError: null });
      const b = await withinTime(ensureBaseApp);
      if (b === null) return settleRepeat({ first, repeat: null, base: null, baseError: null });
      if (b.changed) return [changedBase(u)];
      if (b.error) return settleRepeat({ first, repeat, base: null, baseError: b.error });
      if (u.tampered?.()) return [changedBase(u)];
      const onBase = await phase(u, 'base', b.base);
      if (u.tampered?.()) return [changedBase(u)];
      if (onBase === ENTRY_CAP) return settleRepeat({ first, repeat, base: null, baseError: `it ran out of its ${Math.round(entryMs / 1000)} s on the base` });
      if (!Array.isArray(onBase) || timedOut) return settleRepeat({ first, repeat, base: null, baseError: 'the checks ran out of time' });
      if (baseChanged()) return [changedBase(u)];
      return settleRepeat({ first, repeat, base: onBase, baseError: null });
    };

    const units = [];
    config.routes.forEach((r, i) => units.push({
      id: `route-${i + 1}`, kind: 'functional', name: `Route ${r.path}`, route: r.path, managed: true,
      run: async (url, { phase: ph, scope }) => [await checkRoute(scope.session, { baseUrl: url, route: r, allowStatus: config.allowStatus, shotName: `route-${i + 1}`, index: i + 1, saveShot: ph === 'first' ? saveShot('', scope) : undefined })],
    }));
    if (config.functional.command) {
      units.push({
        id: 'cmd-not-run', kind: 'functional', name: 'Project checks',
        run: async () => {
          const file = checksFile();
          const cmdEnv = env({ PORT: '0', PR_REVIEW_BASE_URL: app.base, PR_REVIEW_CHECKS_OUT: file, CHROME_BIN: chromePath, ...libEnv() });
          const r = await runCommand(config.functional.command, projectDir, cmdEnv, join(out, 'functional.log'), Math.max(1, realDeadline - Date.now()));
          if (r.timedOut) { timedOut = true; return []; }
          return await commandChecks(file, r.code);
        },
      });
    }

    const mapUnit = (entry, i) => {
      const over = i >= MAP_MAX_RUN ? `over the limit of ${MAP_MAX_RUN} map checks per pull request` : null;
      if (entry.page) {
        return {
          id: `${entry.id}-route`, kind: 'functional', name: entry.name, route: entry.page.path, managed: true, compare: 'warnings', entry: true, skip: over,
          run: async (url, { phase: ph, scope }) => {
            const shot = ph === 'first' ? saveShot('', scope) : undefined;
            const route = { path: entry.page.path, name: entry.name, selector: entry.page.selector };
            const head = await checkRoute(scope.session, { baseUrl: url, route, allowStatus: config.allowStatus, shotName: `${entry.id}-route`, saveShot: shot });
            const nf = await checkNonFunctional(scope.session, { baseUrl: url, route: entry.page, widths: [1280, 375], shotEvery: true, saveShot: shot ? (name, buf) => shot(`${entry.id}-${name}`, buf) : undefined });
            return [{ ...head, id: `${entry.id}-route` }, ...nf.map((c) => ({ ...c, id: `${entry.id}-${c.id}`.slice(0, 60), ...(c.screenshot ? { screenshot: `${entry.id}-${c.screenshot}` } : {}) }))];
          },
        };
      }
      const unit = {
        id: `${entry.id}-exit`, kind: 'functional', name: entry.name, managed: true, entry: true, skip: over,
        changed: false,
        tampered: () => unit.changed || baseChanged(),
        run: (url, { phase: ph }) => runScript(entry, url, ph, unit),
      };
      return unit;
    };
    matched.forEach((e, i) => { if (e.page) units.push(mapUnit(e, i)); });
    matched.forEach((e, i) => { if (e.script) units.push(mapUnit(e, i)); });

    async function runScript(entry, url, ph, unit) {
      const u = { id: `${entry.id}-exit`, kind: 'functional', name: entry.name };
      const tree = await ensureBaseTree();
      if (tree.error) return [notRun(u, 'the base branch could not be checked out')];
      const abs = baseScript(tree.dir, entry.script);
      if (!abs) return [notRun(u, 'the script is not on the base branch')];
      let compareUrl = baseAppUrl;
      let headUrl = url;
      if (ph === 'base') compareUrl = url;
      else if (entry.compare) {
        const b = await ensureBaseApp();
        if (b.changed) return [notRun(u, BASE_CHANGED)];
        if (b.error) return [notRun(u, 'it needs the running base, which could not be built')];
        compareUrl = b.base;
      }
      if (baseChanged()) { unit.changed = true; return []; }
      const file = checksFile('checks');
      const scriptEnv = env({ PORT: '0', PR_REVIEW_BASE_URL: headUrl, PR_REVIEW_CHECKS_OUT: file, CHROME_BIN: chromePath, ...libEnv(), ...(compareUrl ? { PR_REVIEW_COMPARE_URL: compareUrl } : {}) }, 'checks');
      const left = Math.max(1, realDeadline - Date.now());
      const r = await runCommand(`node "${abs}"`, tree.dir, scriptEnv, join(out, `${entry.id}.log`), Math.min(entryMs, left), 'checks');
      if (r.timedOut) {
        if (entryMs < left) return [notRun(u, `it ran out of its ${Math.round(entryMs / 1000)} s`)];
        timedOut = true;
        return null;
      }
      return await commandChecks(file, r.code, { prefix: entry.id, max: MAP_SCRIPT_CHECKS, name: entry.name, silentIsNotRun: true, role: 'checks' });
    }

    if (config.nonfunctional.enabled) {
      config.nonfunctional.routes.forEach((p, i) => units.push({
        id: `nf-${i + 1}`, kind: 'nonfunctional', name: `Quality ${p}`, route: p, managed: true, compare: 'warnings',
        run: async (url, { phase: ph, scope }) => {
          const prefix = i === 0 ? '' : `r${i + 1}-`;
          const list = await checkNonFunctional(scope.session, { baseUrl: url, route: { path: p, selector: config.routes.find((r) => r.path === p)?.selector }, widths: config.nonfunctional.widths, saveShot: ph === 'first' ? saveShot(prefix, scope) : undefined });
          return list.map((c) => ({ ...c, id: `${prefix}${c.id}`.slice(0, 60), ...(c.screenshot ? { screenshot: `${prefix}${c.screenshot}` } : {}) }));
        },
      }));
    }
    if (config.performance.enabled) {
      units.push({
        id: 'perf-1', kind: 'performance', name: 'Performance', route: config.performance.routes[0],
        run: async () => {
          let compareBaseUrl;
          if (config.performance.compareBase) {
            const b = await ensureBaseApp();
            if (b.changed) return [notRun({ id: 'perf-1', kind: 'performance', name: 'Performance', route: config.performance.routes[0] }, BASE_CHANGED)];
            compareBaseUrl = b.base;
          }
          const got = await checkPerformance(session, { baseUrl: app.base, routes: config.performance.routes, reps: config.performance.reps, compareBaseUrl });
          if (compareBaseUrl && baseChanged()) return [notRun({ id: 'perf-1', kind: 'performance', name: 'Performance', route: config.performance.routes[0] }, BASE_CHANGED)];
          return got;
        },
      });
    }

    function stripDetail(raw) {
      const { detail, ...rest } = raw;
      const text = stripOwnLabels(detail);
      return text ? { ...rest, detail: text } : rest;
    }

    async function commandChecks(file, code, { prefix = 'cmd', max = MAX_CHECKS - 40, name = 'Project checks', silentIsNotRun = false, role = 'app' } = {}) {
      const silent = (detail) => [{ id: `${prefix}-exit`, kind: 'functional', name, status: 'not-run', detail }];
      const text = role === 'checks' && users ? await d.readHandover(checksUser, file) : readChecksFile(file);
      if (text !== null && typeof text === 'object') return [{ id: `${prefix}-invalid`, kind: 'functional', name, status: 'fail', detail: cleanText(`invalid check output: ${text.bad}`, 400) }];
      if (text === null) {
        if (code === 0 && silentIsNotRun) return silent('the script exited 0 and wrote no checks');
        return code === 0 ? [] : [{ id: `${prefix}-exit`, kind: 'functional', name, status: 'fail', detail: `the command exited with code ${code} and wrote no checks` }];
      }
      const kept = [];
      let problem = null;
      let list;
      try { list = JSON.parse(text); } catch { list = null; }
      if (!Array.isArray(list)) problem = 'the checks file is not a list';
      else if (list.length === 0 && code === 0 && silentIsNotRun) return silent('the script wrote an empty list of checks');
      else {
        const seen = new Set();
        for (const raw of list) {
          const entry = raw !== null && typeof raw === 'object' && typeof raw.detail === 'string' ? stripDetail(raw) : raw;
          if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.id !== 'string' || entry.id === 'exit' || entry.id === 'invalid') { problem ??= 'a check has no usable id'; continue; }
          const c = { ...entry, id: `${prefix}-${entry.id}` };
          delete c.screenshot;
          const checkProblem = checkError(c, 0);
          if (checkProblem) { problem ??= checkProblem; continue; }
          if (seen.has(c.id)) { problem ??= 'a check id repeats'; continue; }
          seen.add(c.id);
          kept.push(c);
        }
      }
      if (kept.length > max) {
        kept.length = max - 1;
        problem ??= `more than ${max - 1} checks`;
      }
      if (problem) kept.push({ id: `${prefix}-invalid`, kind: 'functional', name, status: 'fail', detail: cleanText(`invalid check output: ${problem}`, 400) });
      if (code !== 0 && !kept.some((c) => c.status === 'fail')) kept.push({ id: `${prefix}-exit`, kind: 'functional', name, status: 'fail', detail: `the command exited with code ${code}` });
      return kept;
    }

    const warned = [];
    for (const u of units) {
      if (u.skip) {
        checks.push(notRun(u, u.skip));
        continue;
      }
      if (overTime()) {
        checks.push({ ...notRun(u), id: u.id.startsWith('cmd-') ? 'cmd-not-run' : u.id });
        continue;
      }
      let result = null;
      if (u.managed) {
        result = await repeatUnit(u);
        if (result && u.compare) warned.push([u, checks.length, result.length]);
      }
      else {
        try {
          result = await withinTime(u.run);
        } catch (e) {
          result = [{ id: u.id, kind: u.kind, name: cleanName(u.name), status: 'fail', detail: cleanText(`the check could not run: ${e.message}`, 300) }];
        }
      }
      if (result === null) checks.push(notRun(u));
      else checks.push(...result);
    }
    // Why: the base is asked last, so a slow one never takes time from the checks of the head.
    for (const [u, at, n] of warned) checks.splice(at, n, ...await compareWarnings(u, checks.slice(at, at + n)));
    if (bundle) {
      const handOver = async () => {
        const built = await ensureBaseBuild();
        if (built.error) console.log(`pr-review browser checks: no base build to hand over: ${cleanText(built.error, 200)}`);
        else await packBuild('base', built.dir, 'checks');
      };
      const left = HAND_OVER_BY_MS - (Date.now() - startedAt);
      await Promise.race([handOver().catch(() => {}), sleep(Math.max(0, left))]);
    }
    verdict = timedOut ? { status: 'error', reason: 'timeout' } : { status: null, reason: null };
    await write(verdict.status, verdict.reason);
    return 0;
  } catch (e) {
    console.log(`pr-review browser checks: ${cleanText(e.message, 300)}`);
    try { await write('error', 'command-failed'); } catch {}
    return 0;
  } finally {
    await closeBrowser();
    for (const g of groups) stopGroup(g);
    if (userRoot) {
      await endUserOnce();
      try { await d.removeUserRoot(userRoot); } catch {}
    }
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
