#!/usr/bin/env node
// Usage: npm test -- [--tier fast|slow|all] [--shard i/n] [--related [--base REF]] [--concurrency N]
// [--write-timings] [--timings-out F] [--failures-out F] [--measure-tails] [files [--test-name-pattern P]]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quarantinedPaths, readQuarantine } from './quarantine.mjs';
import { changedFiles, relatedTests } from './test-related.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PER_FILE_S = 0.5;
const SUITE_TIMEOUT_MIN = 60;
const LOCK_POLL_MS = 2000;
const SUITE_STALE_MS = 2 * SUITE_TIMEOUT_MIN * 60_000;

const readJson = (rel, dflt) => { try { return JSON.parse(readFileSync(join(ROOT, rel), 'utf8')); } catch { return dflt; } };
const globRe = (g) => new RegExp('^' + g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');

export function selectFiles({ all, tier = 'all', tiers = {}, quarantined = new Set() }) {
  const slow = (tiers.slow || []).map(globRe);
  const keep = new Set(tiers.keepFast || []);
  const isSlow = (f) => !keep.has(f) && slow.some((re) => re.test(f));
  const kept = all.filter((f) => !quarantined.has(f));
  if (tier === 'fast') return kept.filter((f) => !isSlow(f));
  if (tier === 'slow') return kept.filter(isSlow);
  return kept;
}

export function tierFiles(root, tier) {
  const all = readdirSync(join(root, 'test')).filter((f) => f.endsWith('.mjs')).sort().map((f) => `test/${f}`);
  let tiers = {};
  try { tiers = JSON.parse(readFileSync(join(root, 'test', 'tiers.json'), 'utf8')); } catch {}
  const quarantined = quarantinedPaths(readQuarantine(root), 'test');
  return { files: selectFiles({ all, tier, tiers, quarantined }), left: all.filter((f) => quarantined.has(f)).length };
}

export function filesToRun(root, o) {
  return o.files.length ? { files: o.files, left: 0 } : tierFiles(root, o.tier);
}

export function fallbackWeight(timings) {
  const known = Object.values(timings);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
}

export function untimedWarning(files, timings) {
  const n = files.filter((f) => !(f in timings)).length;
  if (!n) return null;
  return `${n} test ${n === 1 ? 'file has' : 'files have'} no recorded timing: each is priced at the mean recorded time `
    + `(${fallbackWeight(timings).toFixed(2)} s) until the weekly Refresh test timings PR measures it`;
}

export const annotateUntimed = (env, shard) => env.GITHUB_ACTIONS === 'true' && (!shard || shard.startsWith('1/'));

export function planShards(files, timings, n) {
  const mean = fallbackWeight(timings);
  const w = (f) => (timings[f] ?? mean) + PER_FILE_S;
  // Why: Not localeCompare: a shard under another locale would plan differently and test files go unrun.
  const order = [...files].sort((a, b) => w(b) - w(a) || (a < b ? -1 : a > b ? 1 : 0));
  const shards = Array.from({ length: n }, () => ({ load: 0, files: [] }));
  for (const f of order) {
    let min = shards[0];
    for (const s of shards) if (s.load < min.load) min = s;
    min.load += w(f);
    min.files.push(f);
  }
  return shards.map((s) => s.files);
}

export function mergeTimings(base, measured, exists) {
  const merged = Object.assign({}, base, ...measured);
  return Object.fromEntries(Object.keys(merged).filter(exists).sort().map((k) => [k, merged[k]]));
}

export const writeTimings = (root, timings) =>
  writeFileSync(join(root, 'test', 'timings.json'), JSON.stringify(timings, null, 1) + '\n');

export function failureRecord({ tier, shard, node, files }) {
  return { version: 1, tier, shard, node, files: [...new Set(files)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}

export function parseArgs(argv, env = process.env) {
  const o = { tier: 'all', shard: null, writeTimings: false, timingsOut: null, failuresOut: null, measureTails: false, concurrency: null, related: false, base: null, namePattern: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--tier') o.tier = value();
    else if (a === '--shard') o.shard = value();
    else if (a === '--concurrency') o.concurrency = Number(value());
    else if (a === '--write-timings') o.writeTimings = true;
    else if (a === '--timings-out') o.timingsOut = value();
    else if (a === '--failures-out') o.failuresOut = value();
    else if (a === '--measure-tails') o.measureTails = true;
    else if (a === '--related') o.related = true;
    else if (a === '--base') o.base = value();
    else if (a === '--test-name-pattern') o.namePattern = value();
    else if (a.startsWith('--')) throw new Error(`unknown flag ${a}`);
    else o.files.push(a.replace(/\\/g, '/'));
  }
  if (!['fast', 'slow', 'all'].includes(o.tier)) throw new Error(`bad --tier "${o.tier}" (want fast|slow|all)`);
  if (o.concurrency !== null && !(Number.isInteger(o.concurrency) && o.concurrency > 0)) throw new Error('--concurrency needs a positive integer');
  const envCap = Number(env.WORCA_TEST_CONCURRENCY);
  if (o.concurrency === null && Number.isInteger(envCap) && envCap > 0) o.concurrency = envCap;
  if (o.base && !o.related) throw new Error('--base needs --related');
  if (o.related && o.files.length) throw new Error('--related picks its own files: drop the file list');
  if (o.namePattern !== null && !o.files.length) throw new Error('--test-name-pattern needs a file list');
  if (!o.shard && !o.files.length && !o.related) o.shard = env.WORCA_TEST_SHARD || null;
  return o;
}

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

export function tryFullSuiteLock(file, me = { pid: process.pid, cwd: ROOT, at: Date.now() }) {
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(file, JSON.stringify(me), { flag: 'wx' }); return { ok: true }; } catch (e) { if (e.code !== 'EEXIST') return { ok: true }; }
    let holder = null;
    // Why: Another suite can be writing or removing this file right now: unreadable is not yet stale.
    try { holder = JSON.parse(readFileSync(file, 'utf8')); } catch {}
    // Why: A lock file made a moment ago is still empty: taken over at once, two full suites would run.
    let fresh = false;
    try { fresh = Date.now() - statSync(file).mtimeMs < 10_000; } catch { continue; }
    if (holder ? alive(holder.pid) && Date.now() - holder.at < SUITE_STALE_MS : fresh) return { ok: false, holder };
    try { rmSync(file, { force: true }); } catch { return { ok: true }; }
  }
  return { ok: false, holder: null };
}

export function releaseFullSuiteLock(file, pid = process.pid) {
  try { if (JSON.parse(readFileSync(file, 'utf8')).pid === pid) rmSync(file, { force: true }); } catch {}
}

export function fullSuiteLockFile(env = process.env, platform = process.platform, uid = process.getuid?.()) {
  if (env.WORCA_TEST_LOCK_FILE) return env.WORCA_TEST_LOCK_FILE;
  return platform === 'win32' ? join(tmpdir(), 'worca-cc-full-suite.lock') : `/tmp/worca-cc-full-suite-${uid}.lock`;
}

export function needsFullSuiteLock(o, env = process.env) {
  return !o.files.length && !o.shard && !env.CI && !/^(1|true|yes)$/i.test(env.WORCA_TEST_NO_LOCK || '');
}

async function waitForFullSuiteLock(file) {
  let told = false;
  for (;;) {
    const r = tryFullSuiteLock(file);
    if (r.ok) return;
    if (!told) {
      const h = r.holder;
      console.log(`waiting for another full test suite to finish${h ? ` (pid ${h.pid} in ${h.cwd}, started ${new Date(h.at).toTimeString().slice(0, 8)})` : ''}: one full suite runs at a time on this machine. Let this run wait, or stop this run (never the other suite) and run only the related tests (node tools/test.mjs --related)`);
      told = true;
    }
    await new Promise((r) => setTimeout(r, LOCK_POLL_MS));
  }
}

function runSuite(args, opts, timeoutMs) {
  return new Promise((resolveP) => {
    const group = process.platform !== 'win32';
    const child = spawn(process.execPath, args, { ...opts, stdio: 'inherit', detached: group });
    const kill = (sig) => { try { if (group) process.kill(-child.pid, sig); else child.kill(sig); } catch {} };
    let timedOut = false, interrupted = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`\nThe test suite ran past its ${Math.round(timeoutMs / 60000)} min limit (WORCA_TEST_SUITE_TIMEOUT_MIN): stopped it and every test process.`);
      kill('SIGKILL');
    }, timeoutMs);
    // Why: The suite has its own process group, so Ctrl-C does not reach it: without this it runs on.
    const forward = (sig) => () => { interrupted = true; kill(sig); };
    const onInt = forward('SIGINT'), onTerm = forward('SIGTERM');
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
      resolveP({ code: signal ? 1 : (code ?? 1), timedOut, interrupted });
    });
  });
}

export function suiteTmp(tmp, { platform = process.platform, outsideRoot = '/tmp', pid = process.pid, uid = process.getuid?.() ?? null, minAgeMs = SUITE_STALE_MS, now = Date.now } = {}) {
  const root = platform !== 'win32' && /(^|\/)\.worca-cc\//.test(`${tmp}/`) ? outsideRoot : tmp;
  let names = [];
  try { names = readdirSync(root); } catch {}
  for (const name of names) {
    const m = /^worca-cc-test-tmp-(\d+)-/.exec(name);
    if (!m || alive(Number(m[1]))) continue;
    const p = join(root, name);
    // Why: A folder a test left read-only cannot be removed: that must not stop every later suite.
    try { const st = lstatSync(p); if (st.isDirectory() && (uid === null || st.uid === uid) && Math.max(0, now() - st.birthtimeMs) >= minAgeMs) rmSync(p, { recursive: true, force: true }); } catch {}
  }
  try { return mkdtempSync(join(root, `worca-cc-test-tmp-${pid}-`)); } catch { return null; }
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (o.related) {
    let r;
    try { r = relatedTests(ROOT, changedFiles(ROOT, o.base || 'HEAD')); } catch (e) { console.error(e.message); process.exit(2); }
    if (r.full) console.log(`related: ${r.reason}, running the full suite`);
    else if (!r.tests.length) { console.log('related: no test file depends on the changed files'); process.exit(0); }
    else { console.log(`related: ${r.tests.length} test files`); o.files = r.tests; }
  }
  let picked;
  try { picked = filesToRun(ROOT, o); } catch (e) { console.error(e.message); process.exit(2); }
  let files = picked.files;
  if (picked.left) console.log(`quarantine: ${picked.left} test files left out (test/quarantine.json)`);
  const timings = readJson('test/timings.json', {});
  const warning = o.files.length ? null : untimedWarning(files, timings);
  if (warning) console.log(`${annotateUntimed(process.env, o.shard) ? '::warning::' : ''}${warning}`);
  if (o.shard) {
    const m = /^(\d+)\/(\d+)$/.exec(o.shard);
    if (!m || +m[1] < 1 || +m[1] > +m[2]) { console.error(`bad shard "${o.shard}" (want i/n)`); process.exit(2); }
    files = planShards(files, timings, +m[2])[+m[1] - 1];
    console.log(`shard ${o.shard}: ${files.length} files`);
  } else {
    files = planShards(files, timings, 1)[0];
  }
  if (!files.length) { console.error('no test files selected'); process.exit(2); }

  const lockFile = fullSuiteLockFile();
  const locked = needsFullSuiteLock(o);
  if (locked) {
    await waitForFullSuiteLock(lockFile);
    process.on('exit', () => releaseFullSuiteLock(lockFile));
  }
  const ownTmp = suiteTmp(tmpdir());
  const tmpBase = ownTmp ?? tmpdir();
  const home = mkdtempSync(join(tmpBase, 'worca-cc-test-home-'));
  const work = mkdtempSync(join(tmpBase, 'worca-cc-test-run-'));
  const scoped = o.files.length > 0;
  const testHome = scoped ? join(work, 'worca-home') : join(ROOT, '.worca-cc-test');
  if (!scoped) rmSync(testHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const listFile = join(work, 'files.json');
  const timingsOut = join(work, 'timings.json');
  const measure = o.writeTimings || o.timingsOut;
  const failuresFile = join(work, 'failures.json');
  let progress = null;
  if (process.env.WORCA_TEST_PROGRESS || process.env.WORCA_TEST_NOTIFY) {
    try {
      const { progressOptions, startProgress } = await import('./test-progress.mjs');
      const show = progressOptions(o);
      const mean = fallbackWeight(timings);
      if (show.progress || show.notify) progress = startProgress({ show, root: ROOT, files, weightOf: (f) => (timings[f] ?? mean) + PER_FILE_S, workDir: work });
    } catch (e) { console.error(`test progress is off: ${e.message}`); }
  }
  writeFileSync(listFile, JSON.stringify({ files, concurrency: o.concurrency, timingsOut: measure ? timingsOut : null,
    measureTails: o.measureTails, ...(progress ? { progress: progress.child } : {}),
    ...(o.failuresOut ? { failuresOut: failuresFile } : {}), ...(o.namePattern !== null ? { testNamePatterns: [o.namePattern] } : {}) }));

  const env = { ...process.env, WORCA_HOME: scoped ? testHome : '.worca-cc-test', HOME: home, USERPROFILE: home,
    WORCA_NO_REAL_CLAUDE_LOG: join(testHome, 'real-claude-spawns.log'),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' ') };
  // Why: Each variable removed below would aim tests at a developer's real settings, git config or tokens.
  delete env.WORCA_SETTINGS_FILE;
  delete env.WORCA_HOST_PID;
  delete env.WORCA_FLAGS;
  delete env.WORCA_KIT;
  delete env.WORCA_TEST_CONCURRENCY;
  for (const k of ['WORCA_TEST_PROGRESS', 'WORCA_TEST_PROGRESS_DIR', 'WORCA_TEST_NOTIFY']) delete env[k];
  env.WORCA_GIT ??= '1';
  delete env.CLAUDE_CONFIG_DIR;
  delete env.NODE_TEST_CONTEXT;
  if (ownTmp) {
    env.TMPDIR = ownTmp;
    if (process.platform === 'win32') for (const name of ['TEMP', 'TMP']) env[Object.keys(env).find((k) => k.toUpperCase() === name) || name] = ownTmp;
  }
  // Why: A temp HOME does not hide these: a developer's own git config could send a test to a real remote.
  for (const k of Object.keys(env)) if (/^(GIT_CONFIG_(GLOBAL|SYSTEM|PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)|XDG_CONFIG_HOME)$/.test(k)) delete env[k];
  // Why: With a developer's own token or host here, tests would call the real Azure DevOps or Bitbucket.
  for (const k of ['WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN',
    'WORCA_ADO_BOARDS_TOKEN', 'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER', 'WORCA_GH_AS_PERSON', 'WORCA_BROKER_URL',
    'WORCA_BB_SERVER_HOSTS', 'WORCA_BB_SERVER_TOKEN', 'WORCA_BB_SERVER_READ_TOKEN', 'WORCA_BB_SERVER_WRITE_TOKEN']) delete env[k];
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = join(ROOT, 'test', 'helpers', 'no-real-claude') + delimiter + (env[pathKey] || '');

  const limitMin = Number(process.env.WORCA_TEST_SUITE_TIMEOUT_MIN);
  const timeoutMs = (Number.isFinite(limitMin) && limitMin > 0 ? limitMin : SUITE_TIMEOUT_MIN) * 60_000;
  const suite = await runSuite([join(ROOT, 'tools', 'test-run.mjs'), listFile], { cwd: ROOT, env }, timeoutMs);
  let { code } = suite;
  const g = spawnSync(process.execPath, [join(ROOT, 'test', 'helpers', 'no-real-claude', 'assert-none.mjs')], { cwd: ROOT, env, stdio: 'inherit' });
  if (g.status !== 0) code = 1;
  progress?.finish({ ...suite, code });
  if (measure && existsSync(timingsOut)) {
    const measured = JSON.parse(readFileSync(timingsOut, 'utf8'));
    if (o.writeTimings) writeTimings(ROOT, mergeTimings(timings, [measured], (k) => existsSync(join(ROOT, k))));
    if (o.timingsOut) {
      const out = resolve(o.timingsOut);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(measured, null, 1) + '\n');
    }
  }
  if (o.failuresOut && code !== 0) {
    try {
      let failed = [];
      try { const v = JSON.parse(readFileSync(failuresFile, 'utf8')); if (Array.isArray(v)) failed = v.filter((f) => typeof f === 'string'); } catch {}
      const out = resolve(o.failuresOut);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(`${out}.tmp`, JSON.stringify(failureRecord({ tier: o.tier, shard: o.shard || '1/1', node: process.versions.node, files: failed }), null, 1) + '\n');
      renameSync(`${out}.tmp`, out);
    } catch (e) { console.error(`--failures-out: could not write the failure record: ${e.message}`); }
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  if (ownTmp) try { rmSync(ownTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch (e) { console.error(`could not remove the suite's temp folder ${ownTmp}: ${e.message}`); }
  process.exit(code);
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) await main();
