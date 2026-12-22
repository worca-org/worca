#!/usr/bin/env node
// Usage: npm test -- [--tier fast|slow|all] [--shard i/n] [--related [--base REF]] [--concurrency N]
// [--write-timings] [--timings-out F] [--failures-out F] [--measure-tails] [--rerun-after-timeout] [files [--test-name-pattern P]]
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quarantinedPaths, readQuarantine } from './quarantine.mjs';
import { changedFiles, relatedTests } from './test-related.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PER_FILE_S = 0.5;
const SUITE_TIMEOUT_MIN = 60;
const LOCK_POLL_MS = 2000;
const LOCK_WAIT_MIN = 30; // the queue's own limit (WORCA_TEST_LOCK_WAIT_MIN): apart from the suite's, never part of it
const LOCK_NOTE_MS = 5 * 60_000; // a waiting run says it is still waiting this often
const RELAUNCH_RECORD_TTL_MS = 24 * 3600_000; // a timed-out suite's relaunch record lasts a day at most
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
  const o = { tier: 'all', shard: null, writeTimings: false, timingsOut: null, failuresOut: null, measureTails: false, concurrency: null, related: false, base: null, namePattern: null, rerunAfterTimeout: false, files: [] };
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
    else if (a === '--rerun-after-timeout') o.rerunAfterTimeout = true;
    else if (a.startsWith('--')) throw new Error(`unknown flag ${a}`);
    else o.files.push(a.replace(/\\/g, '/'));
  }
  if (!['fast', 'slow', 'all'].includes(o.tier)) throw new Error(`bad --tier "${o.tier}" (want fast|slow|all)`);
  if (o.concurrency !== null && !(Number.isInteger(o.concurrency) && o.concurrency > 0)) throw new Error('--concurrency needs a positive integer');
  const envCap = Number(env.WORCA_TEST_CONCURRENCY);
  if (o.concurrency === null && Number.isInteger(envCap) && envCap > 0) o.concurrency = envCap;
  if (o.base && !o.related) throw new Error('--base needs --related');
  if (o.related && o.files.length) throw new Error('--related picks its own files: drop the file list');
  if (o.rerunAfterTimeout && o.files.length) throw new Error('--rerun-after-timeout applies to a full suite only: drop the file list');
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
    try { holder = JSON.parse(readFileSync(file, 'utf8')); } catch {}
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

/**
 * How long a full suite waits in the queue for the lock, in ms: WORCA_TEST_LOCK_WAIT_MIN minutes (fractions allowed,
 * 0 = one try, no wait), else LOCK_WAIT_MIN. A value that is not a finite number of minutes, 0 or more, throws: a typo
 * must never silently become the default.
 */
export function lockWaitMs(env = process.env) {
  const raw = env.WORCA_TEST_LOCK_WAIT_MIN;
  if (raw === undefined || raw === '') return LOCK_WAIT_MIN * 60_000;
  const v = raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(v) || v < 0) throw new Error(`WORCA_TEST_LOCK_WAIT_MIN must be a number of minutes, 0 or more (got "${raw}")`);
  return Math.round(v * 60_000);
}

const clock = (ms) => new Date(ms).toTimeString().slice(0, 8);
const fmtMin = (min) => String(Number(min.toFixed(2)));
const holderText = (h) => (h ? `pid ${h.pid} in ${h.cwd}, started ${clock(h.at)}` : 'holder unknown');

/** A sleep an abort ends early (the queue's Ctrl-C must not sit out a poll). */
const abortableSleep = (ms, signal) => new Promise((done) => {
  const end = () => { clearTimeout(t); signal?.removeEventListener('abort', end); done(); };
  const t = setTimeout(end, ms);
  signal?.addEventListener('abort', end, { once: true });
});

/**
 * Wait for the full-suite lock, at most `waitMs`. The last try is AT the deadline (a lock freed just before it is
 * taken), so `waitMs` 0 is exactly one try. An abort stops the wait without another try (the holder keeps its lock).
 * Says so on the first refusal, when the holder changes, and every `noteMs`.
 * @returns {Promise<{ ok: true, waitedMs: number } | { ok: false, reason: 'timeout' | 'aborted', waitedMs: number, holder: object | null }>}
 */
export async function waitForFullSuiteLock(file, { waitMs, now = Date.now, sleep = abortableSleep, tryLock = tryFullSuiteLock, pollMs = LOCK_POLL_MS, noteMs = LOCK_NOTE_MS, log = console.log, signal } = {}) {
  const start = now();
  const deadline = start + waitMs;
  const total = fmtMin(waitMs / 60_000);
  let holder = null, told = false, lastNote = start;
  for (;;) {
    if (signal?.aborted) return { ok: false, reason: 'aborted', waitedMs: now() - start, holder };
    const r = tryLock(file);
    if (r.ok) return { ok: true, waitedMs: now() - start };
    const t = now();
    const changed = told && (r.holder?.pid ?? null) !== (holder?.pid ?? null);
    holder = r.holder ?? null;
    if (!told) {
      const head = waitMs > 0
        ? `waiting up to ${total} min (until ${clock(deadline)}, WORCA_TEST_LOCK_WAIT_MIN) for another full test suite to finish`
        : 'another full test suite is running and this run will not wait for it (WORCA_TEST_LOCK_WAIT_MIN=0)';
      log(`${head} (${holderText(holder)}): one full suite runs at a time on this machine. Let this run wait, or stop this run (never the other suite) and run only the related tests (node tools/test.mjs --related)`);
      told = true; lastNote = t;
    } else if (changed) {
      log(`the full-suite lock is now held by ${holderText(holder)}; still waiting, up to ${total} min (until ${clock(deadline)})`);
      lastNote = t;
    } else if (t - lastNote >= noteMs) {
      log(`still waiting for the full-suite lock: ${fmtMin((t - start) / 60_000)} of ${total} min (${holderText(holder)})`);
      lastNote = t;
    }
    if (t >= deadline) return { ok: false, reason: 'timeout', waitedMs: t - start, holder };
    await sleep(Math.min(pollMs, deadline - t), signal);
  }
}

/** How a run ended, as an exit code (tools/test.mjs main; docs: CONTRIBUTING.md "Testing"). */
export const EXIT = Object.freeze({ passed: 0, failed: 1, usage: 2, queueTimeout: 3, runTimeout: 4, refused: 5 });

/** The exit code of a run a signal stopped: 128 + the signal's number (130 for SIGINT, 143 for SIGTERM). */
export const interruptedCode = (signal) => 128 + (osConstants.signals[signal] ?? osConstants.signals.SIGINT);

/**
 * A suite's outcome after it ran: a run timeout beats an interruption, which beats red, which beats green. A failed
 * real-claude guard (assert-none.mjs) is red.
 */
export function runOutcome({ suite, guardFailed }) {
  if (suite.timedOut) return { outcome: 'run-timeout', code: EXIT.runTimeout };
  if (suite.interrupted) return { outcome: 'interrupted', code: interruptedCode(suite.signal || 'SIGINT') };
  if (suite.code !== 0 || guardFailed) return { outcome: 'failed', code: EXIT.failed };
  return { outcome: 'passed', code: EXIT.passed };
}

const nFiles = (n) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** What a run covers, for its summary line. `related`: null, { full: false }, or { full: true, triggers } (a fallback). */
export function suiteScope(o, { count, related }) {
  if (o.shard) return `shard ${o.shard}, ${nFiles(count)}`;
  if (o.files.length) {
    return related && !related.full ? `related tests, ${nFiles(count)} (not the full suite)` : `${count} test ${nFiles(count).split(' ')[1]} (not the full suite)`;
  }
  const fell = related?.full ? ` (--related fell back: ${related.triggers.join(', ')} changed)` : '';
  return `${o.tier === 'all' ? 'full suite' : `${o.tier} tier`}, ${nFiles(count)}${fell}`;
}

const OUTCOME_WORDS = { passed: 'passed', failed: 'FAILED', 'queue-timeout': 'QUEUE TIMEOUT', 'run-timeout': 'RUN TIMEOUT', refused: 'REFUSED' };
const firstFiles = (list, n = 5) => list.slice(0, n).join(', ') + (list.length > n ? ` (+${list.length - n} more)` : '');
const notFinished = (unfinished, total) => `${unfinished.length} of ${total} files did not finish`
  + (unfinished.length ? `: ${firstFiles(unfinished)} (a finished file held behind a hung one counts too; the first is the likely hang)` : '');

/**
 * The runner's last stdout line: `test run: <OUTCOME> · phase <p> · <scope> · exit <n>[ — <detail>]`. Pure.
 * `r = { outcome, phase, code, scope, waitMs?, holder?, limitMin?, unfinished?, total?, record?, signal?, guardOn? }`.
 */
export function summaryLine(r) {
  const word = r.outcome === 'interrupted' ? `INTERRUPTED (${r.signal || 'SIGINT'})` : OUTCOME_WORDS[r.outcome];
  let detail = '';
  if (r.outcome === 'queue-timeout') {
    detail = `${r.waitMs ? `waited ${fmtMin(r.waitMs / 60_000)} min` : 'did not wait'} (WORCA_TEST_LOCK_WAIT_MIN) for the full-suite lock (${holderText(r.holder)}); `
      + 'no test ran, so the full suite\'s coverage is missing';
  } else if (r.outcome === 'run-timeout') {
    detail = `ran past its ${fmtMin(r.limitMin)} min limit (WORCA_TEST_SUITE_TIMEOUT_MIN); ${notFinished(r.unfinished || [], r.total)}; `
      + 'run them alone (`node tools/test.mjs <file>`) before any full suite'
      + (r.guardOn ? '; the same suite relaunched unchanged will be refused' : '');
  } else if (r.outcome === 'refused') {
    const e = r.record;
    detail = `this same full suite ran past its ${fmtMin(e.limitMin)} min limit at ${clock(e.at)} (local time)`
      + (e.unfinished?.length ? `, first unfinished: ${firstFiles(e.unfinished)}` : '')
      + '; no test ran. Run the unfinished files alone and change something aimed at the cause, or pass --rerun-after-timeout to run it again on purpose';
  } else if (r.outcome === 'interrupted') {
    detail = r.phase === 'run' && r.total ? notFinished(r.unfinished || [], r.total) : 'no test ran';
  }
  return `test run: ${word} · phase ${r.phase} · ${r.scope} · exit ${r.code}${detail ? ` — ${detail}` : ''}`;
}

/**
 * The files of `files` (run order kept) whose path is not a finished line of `completedText` (test-run.mjs
 * completedOut). A last line with no newline was cut mid-write and does not count. `keyOf` maps a file to the path
 * test-run.mjs wrote for it.
 */
export function unfinishedFiles(files, completedText, keyOf = (f) => f) {
  const done = new Set(String(completedText).split('\n').slice(0, -1));
  return files.filter((f) => !done.has(keyOf(f)));
}

// ── the relaunch guard: an identical full suite that ran past its limit is not started again blind ──

/** The relaunch records file: beside the lock (same per-user scope; survives a run's scratch folder). */
export function fullSuiteTimeoutFile(lockFile) {
  return /\.lock$/.test(lockFile) ? lockFile.replace(/\.lock$/, '.timeouts.json') : `${lockFile}.timeouts.json`;
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * What a full suite would run, as a hex sha256: the checkout's HEAD, its tracked diff, its untracked files (a symlink by
 * its target name, never followed; a file up to 16 MiB by content, a larger one by size and mtime), the tier, the
 * selected files and the Node version. Limits, the lock wait, concurrency and env are not in it: raising a limit is not
 * new evidence. Null (the guard is off) when `root` is not a git checkout's top folder, has no commit, or git fails.
 */
export function suiteFingerprint(root, { tier, files, run = spawnSync, nodeVersion = process.version } = {}) {
  try {
    const git = (args, encoding) => {
      const r = run('git', args, { cwd: root, encoding, maxBuffer: 256 * 1024 * 1024 });
      if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed`);
      return r.stdout;
    };
    const top = git(['rev-parse', '--show-toplevel'], 'utf8').trim();
    if (!top || realpathSync(top) !== realpathSync(root)) return null;
    const head = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], 'utf8').trim();
    const h = createHash('sha256');
    h.update(`worca-suite-fingerprint/1\0head:${head}\0`);
    h.update(git(['diff', '--binary', 'HEAD'], 'buffer'));
    h.update('\0untracked\0');
    const untracked = git(['ls-files', '-o', '--exclude-standard', '-z'], 'utf8').split('\0').filter(Boolean).sort();
    for (const f of untracked) {
      const p = join(root, f);
      let st;
      try { st = lstatSync(p); } catch { h.update(`${f}\0gone\0`); continue; }
      if (st.isSymbolicLink()) h.update(`${f}\0link:${readlinkSync(p)}\0`);
      else if (st.isFile() && st.size <= 16 * 1024 * 1024) h.update(`${f}\0sha:${sha256(readFileSync(p))}\0`);
      else h.update(`${f}\0size:${st.size}:${st.mtimeMs}\0`);
    }
    h.update(`tier:${tier}\0files:${[...files].sort().join('\n')}\0node:${nodeVersion}`);
    return h.digest('hex');
  } catch { return null; }
}

const EMPTY_RECORDS = () => ({ version: 1, entries: {} });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** An entry the refusal can word: a hand-edited file or a future format must not crash its summary line. */
const isEntry = (e) => isObject(e) && typeof e.fingerprint === 'string' && Number.isFinite(e.at) && Number.isFinite(e.limitMin)
  && Array.isArray(e.unfinished) && e.unfinished.every((u) => typeof u === 'string');

/**
 * The records' key for a checkout and tier: a tier run neither clears nor replaces another tier's record (a passing
 * fast tier never ran the file that hung the full suite).
 */
export const recordKey = (root, tier) => `${root}#${tier}`;

/** The relaunch records: `{ version: 1, entries: { [recordKey]: Entry } }`. A missing or junk file reads as empty, a junk entry is dropped; never throws. */
export function readTimeoutRecords(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(v) || v.version !== 1 || !isObject(v.entries)) return EMPTY_RECORDS();
    return { version: 1, entries: Object.fromEntries(Object.entries(v.entries).filter(([, e]) => isEntry(e))) };
  } catch { return EMPTY_RECORDS(); }
}

/**
 * Refuse a relaunch only when this root's record has the same fingerprint, is younger than RELAUNCH_RECORD_TTL_MS and
 * there is no override. A null fingerprint (git could not fingerprint the root) never refuses: fail open toward testing.
 */
export function relaunchCheck(records, { root, fingerprint, now, override }) {
  const e = records?.entries?.[root];
  if (!fingerprint || !e || e.fingerprint !== fingerprint || !(now - e.at < RELAUNCH_RECORD_TTL_MS)) return { refuse: false };
  return override ? { refuse: false, overridden: e } : { refuse: true, entry: e };
}

/** The records after a locked run: a run timeout records this root, a finished run (green or red) clears it; old entries drop. */
export function nextTimeoutRecords(records, { root, outcome, fingerprint, now, entry }) {
  const entries = {};
  for (const [k, e] of Object.entries(records?.entries || {})) if (now - e.at < RELAUNCH_RECORD_TTL_MS) entries[k] = e;
  if (outcome === 'run-timeout' && fingerprint) entries[root] = { ...entry, fingerprint };
  else if (outcome === 'passed' || outcome === 'failed') delete entries[root];
  return { version: 1, entries };
}

/**
 * Write the records through a temp file and a rename. The file sits beside the lock, in the shared /tmp by default, so
 * the temp file has a random name and is created exclusively (`wx` never follows a link another account planted there)
 * and private (0600). `suffix` replaces the random part (tests). Best effort: a failure is one stderr line, never a throw.
 */
export function writeTimeoutRecords(file, records, { suffix = randomBytes(6).toString('hex') } = {}) {
  const tmp = `${file}.${process.pid}.${suffix}.tmp`;
  let created = false;
  try {
    writeFileSync(tmp, JSON.stringify(records, null, 1) + '\n', { flag: 'wx', mode: 0o600 });
    created = true;
    renameSync(tmp, file);
  } catch (e) {
    if (created) try { rmSync(tmp, { force: true }); } catch { /* nothing to remove */ }
    console.error(`relaunch guard: could not write ${file}: ${e.message}`);
  }
}

function runSuite(args, opts, timeoutMs) {
  return new Promise((resolveP) => {
    const group = process.platform !== 'win32';
    const child = spawn(process.execPath, args, { ...opts, stdio: 'inherit', detached: group });
    const kill = (sig) => { try { if (group) process.kill(-child.pid, sig); else child.kill(sig); } catch {} };
    let timedOut = false, interrupted = false, signal = null;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`\nThe test suite ran past its ${Math.round(timeoutMs / 60000)} min limit (WORCA_TEST_SUITE_TIMEOUT_MIN): stopped it and every test process.`);
      kill('SIGKILL');
    }, timeoutMs);
    const forward = (sig) => () => { interrupted = true; signal = sig; kill(sig); };
    const onInt = forward('SIGINT'), onTerm = forward('SIGTERM');
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
    child.on('close', (code, killedBy) => {
      clearTimeout(timer);
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
      resolveP({ code: killedBy ? 1 : (code ?? 1), timedOut, interrupted, signal });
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
    try { const st = lstatSync(p); if (st.isDirectory() && (uid === null || st.uid === uid) && Math.max(0, now() - st.birthtimeMs) >= minAgeMs) rmSync(p, { recursive: true, force: true }); } catch {}
  }
  try { return mkdtempSync(join(root, `worca-cc-test-tmp-${pid}-`)); } catch { return null; }
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(EXIT.usage); }
  let related = null;
  if (o.related) {
    let r;
    try { r = relatedTests(ROOT, changedFiles(ROOT, o.base || 'HEAD')); } catch (e) { console.error(e.message); process.exit(EXIT.usage); }
    if (r.full) {
      related = { full: true, triggers: r.triggers };
      const many = r.triggers.length > 1;
      console.log(`related: ${r.triggers.join(', ')} changed. ${many ? 'Global files' : 'A global file'}: every test depends on ${many ? 'them' : 'it'}, so this run is the FULL suite, not related tests.`
        + (needsFullSuiteLock(o) ? ' It waits for the machine-wide full-suite lock and has the full-suite limits.' : ''));
    } else if (!r.tests.length) { console.log('related: no test file depends on the changed files'); process.exit(EXIT.passed); }
    else { related = { full: false }; console.log(`related: ${r.tests.length} test files`); o.files = r.tests; }
  }
  let picked;
  try { picked = filesToRun(ROOT, o); } catch (e) { console.error(e.message); process.exit(EXIT.usage); }
  let files = picked.files;
  if (picked.left) console.log(`quarantine: ${picked.left} test files left out (test/quarantine.json)`);
  const timings = readJson('test/timings.json', {});
  const warning = o.files.length ? null : untimedWarning(files, timings);
  if (warning) console.log(`${annotateUntimed(process.env, o.shard) ? '::warning::' : ''}${warning}`);
  if (o.shard) {
    const m = /^(\d+)\/(\d+)$/.exec(o.shard);
    if (!m || +m[1] < 1 || +m[1] > +m[2]) { console.error(`bad shard "${o.shard}" (want i/n)`); process.exit(EXIT.usage); }
    files = planShards(files, timings, +m[2])[+m[1] - 1];
    console.log(`shard ${o.shard}: ${files.length} files`);
  } else {
    files = planShards(files, timings, 1)[0];
  }
  if (!files.length) { console.error('no test files selected'); process.exit(EXIT.usage); }
  const scope = suiteScope(o, { count: files.length, related });
  const end = (r) => { console.log(summaryLine({ scope, ...r })); process.exit(r.code); };

  const lockFile = fullSuiteLockFile();
  const locked = needsFullSuiteLock(o);
  // Only a locked run (a local full suite) has the relaunch guard: file lists, shards, CI and WORCA_TEST_NO_LOCK never
  // fingerprint, read or write the records.
  const recordsFile = locked ? fullSuiteTimeoutFile(lockFile) : null;
  const recordRoot = locked ? recordKey(realpathSync(ROOT), o.tier) : null;
  const fingerprint = () => suiteFingerprint(ROOT, { tier: o.tier, files });
  let fp = null;
  if (locked) {
    let waitMs;
    try { waitMs = lockWaitMs(); } catch (e) { console.error(e.message); process.exit(EXIT.usage); }
    const fp0 = fingerprint();
    if (!fp0) console.log('relaunch guard off: git cannot fingerprint this checkout (not the top folder of a git checkout, no commit, or git failed), so a timed-out suite here can be relaunched unchanged');
    const check = relaunchCheck(readTimeoutRecords(recordsFile), { root: recordRoot, fingerprint: fp0, now: Date.now(), override: o.rerunAfterTimeout });
    if (check.refuse) end({ outcome: 'refused', phase: 'preflight', code: EXIT.refused, record: check.entry });
    const onPurpose = (e) => console.log(`relaunch guard: this same full suite ran past its ${e.limitMin} min limit at ${new Date(e.at).toTimeString().slice(0, 8)}; running it again on purpose (--rerun-after-timeout)`);
    if (check.overridden) onPurpose(check.overridden);
    // Installed before the wait: release only frees a lock that is ours, so an early exit leaves the holder's alone.
    process.on('exit', () => releaseFullSuiteLock(lockFile));
    const ac = new AbortController();
    let stopSignal = null;
    const stop = (sig) => () => { stopSignal = sig; ac.abort(); };
    const onInt = stop('SIGINT'), onTerm = stop('SIGTERM');
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
    const w = await waitForFullSuiteLock(lockFile, { waitMs, signal: ac.signal });
    process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
    if (!w.ok && w.reason === 'aborted') end({ outcome: 'interrupted', phase: 'queue', code: interruptedCode(stopSignal), signal: stopSignal });
    if (!w.ok) end({ outcome: 'queue-timeout', phase: 'queue', code: EXIT.queueTimeout, waitMs, holder: w.holder });
    fp = fingerprint();   // what actually runs, not what queued
    // Checked again now the lock is ours: the run we queued behind may have timed out on this same suite while we
    // waited, and its record is written before it lets the lock go. Refused here, before any temp folder, wipe or child.
    const again = relaunchCheck(readTimeoutRecords(recordsFile), { root: recordRoot, fingerprint: fp, now: Date.now(), override: o.rerunAfterTimeout });
    if (again.refuse) end({ outcome: 'refused', phase: 'queue', code: EXIT.refused, record: again.entry });
    if (again.overridden && !check.overridden) onPurpose(again.overridden);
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
  const completedFile = join(work, 'completed.txt');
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
    measureTails: o.measureTails, completedOut: completedFile, ...(progress ? { progress: progress.child } : {}),
    ...(o.failuresOut ? { failuresOut: failuresFile } : {}), ...(o.namePattern !== null ? { testNamePatterns: [o.namePattern] } : {}) }));

  const env = { ...process.env, WORCA_HOME: scoped ? testHome : '.worca-cc-test', HOME: home, USERPROFILE: home,
    WORCA_NO_REAL_CLAUDE_LOG: join(testHome, 'real-claude-spawns.log'),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' ') };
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
  for (const k of Object.keys(env)) if (/^(GIT_CONFIG_(GLOBAL|SYSTEM|PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)|XDG_CONFIG_HOME)$/.test(k)) delete env[k];
  for (const k of ['WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN',
    'WORCA_ADO_BOARDS_TOKEN', 'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER', 'WORCA_GH_AS_PERSON', 'WORCA_BROKER_URL',
    'WORCA_BB_SERVER_HOSTS', 'WORCA_BB_SERVER_TOKEN', 'WORCA_BB_SERVER_READ_TOKEN', 'WORCA_BB_SERVER_WRITE_TOKEN']) delete env[k];
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = join(ROOT, 'test', 'helpers', 'no-real-claude') + delimiter + (env[pathKey] || '');

  const envLimit = Number(process.env.WORCA_TEST_SUITE_TIMEOUT_MIN);
  const limitMin = Number.isFinite(envLimit) && envLimit > 0 ? envLimit : SUITE_TIMEOUT_MIN;
  const suite = await runSuite([join(ROOT, 'tools', 'test-run.mjs'), listFile], { cwd: ROOT, env }, limitMin * 60_000);
  const g = spawnSync(process.execPath, [join(ROOT, 'test', 'helpers', 'no-real-claude', 'assert-none.mjs')], { cwd: ROOT, env, stdio: 'inherit' });
  const { outcome, code } = runOutcome({ suite, guardFailed: g.status !== 0 });
  progress?.finish({ ...suite, code });
  // Which files never finished: test-run.mjs writes each finished file's path relative to its cwd (ROOT), real paths.
  let unfinished = [];
  if (outcome === 'run-timeout' || outcome === 'interrupted') {
    const realRoot = realpathSync(ROOT);
    const keyOf = (f) => { const abs = resolve(ROOT, f); let p = abs; try { p = realpathSync(abs); } catch { /* gone */ } return relative(realRoot, p).replace(/\\/g, '/'); };
    let text = '';
    try { text = readFileSync(completedFile, 'utf8'); } catch { /* no file finished */ }
    unfinished = unfinishedFiles(files, text, keyOf);
  }
  // The relaunch record, written while the lock is still ours (the exit handler releases it).
  if (locked) {
    const before = readTimeoutRecords(recordsFile);
    const after = nextTimeoutRecords(before, { root: recordRoot, outcome, fingerprint: fp, now: Date.now(),
      entry: { at: Date.now(), limitMin, total: files.length, unfinished: unfinished.slice(0, 10), tier: o.tier } });
    if (JSON.stringify(after) !== JSON.stringify(before)) writeTimeoutRecords(recordsFile, after);
  }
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
  end({ outcome, phase: 'run', code, limitMin, unfinished, total: files.length, signal: suite.signal, guardOn: locked && !!fp });
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) await main();
