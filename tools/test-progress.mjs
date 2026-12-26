// Why: A throw in this file would turn a green suite red: each error is swallowed on purpose.
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const PROGRESS_VERSION = 1;
const WRITE_MS = 2000;
const HEARTBEAT_MS = 30_000;
const ETA_MIN_SHARE = 0.03;

const isOn = (v) => /^(1|true|yes)$/i.test(v || '');

export function progressOptions(o, env = process.env) {
  const suite = !o.files.length && !env.CI;
  return { progress: suite && isOn(env.WORCA_TEST_PROGRESS), notify: suite && isOn(env.WORCA_TEST_NOTIFY) };
}

export function progressDir(env = process.env, platform = process.platform, uid = process.getuid?.()) {
  if (env.WORCA_TEST_PROGRESS_DIR) return env.WORCA_TEST_PROGRESS_DIR;
  return platform === 'win32' ? join(tmpdir(), 'test-progress') : `/tmp/test-progress-${uid}`;
}

export const countsFile = (env = process.env) => join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'worca-tests', 'counts.json');

const isCount = (n) => Number.isInteger(n) && n >= 0;
export function readCounts(file) {
  try { return Object.fromEntries(Object.entries(JSON.parse(readFileSync(file, 'utf8'))).filter(([, n]) => isCount(n))); } catch { return {}; }
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try { writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

// Why: The runner does not catch what this throws: a cache it cannot write would turn a green suite red.
export function saveCounts(file, measured) {
  try {
    if (!Object.keys(measured).length) return;
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify({ ...readCounts(file), ...measured }));
  } catch {}
}

const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };

export function openProgressFile(dir, pid = process.pid) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Why: /tmp is shared: another account can make this folder first, with links that our writes would follow.
    const st = lstatSync(dir);
    if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid())) return null;
    for (const name of readdirSync(dir)) {
      const m = /^(\d+)\.json$/.exec(name);
      if (m && Number(m[1]) !== pid && gone(Number(m[1]))) rmSync(join(dir, name), { force: true });
    }
    return join(dir, `${pid}.json`);
  } catch { return null; }
}

export const removeProgressFile = (file) => { try { if (file) rmSync(file, { force: true }); } catch {} };

export function createProgress({ files, weights = {}, counts = {} }) {
  const finished = new Map();
  const exact = new Map();
  const known = files.some((f) => f in counts);
  const w = (f) => weights[f] ?? 1;
  const all = files.reduce((a, f) => a + w(f), 0);
  const testsOf = (f) => exact.get(f)?.tests ?? counts[f] ?? 0;
  const sum = (list, fn) => list.reduce((a, f) => a + fn(f), 0);
  return {
    fileDone(f, passed) { finished.set(f, passed); },
    fileCounts(f, { tests, failed = 0, skipped = 0 }) { exact.set(f, { tests, failed, skipped }); },
    snapshot(elapsedMs) {
      const done = [...finished.keys()];
      const share = all > 0 ? Math.min(1, sum(done, w) / all) : 0;
      return {
        percent: finished.size >= files.length ? 100 : Math.min(99, Math.floor(share * 100)),
        done: sum(done, testsOf),
        total: known ? sum(files, testsOf) : null,
        failed: sum(done, (f) => (finished.get(f) ? 0 : Math.max(1, exact.get(f)?.failed ?? 0))),
        etaSec: share >= ETA_MIN_SHARE ? Math.round((elapsedMs * (1 - share)) / share / 1000) : null,
      };
    },
    result() {
      return {
        counts: Object.fromEntries([...exact].map(([f, c]) => [f, c.tests])),
        failedFiles: [...finished].filter(([, passed]) => !passed).map(([f]) => f).sort(),
        skipped: [...exact.values()].reduce((a, c) => a + c.skipped, 0),
        ...this.snapshot(0),
      };
    },
  };
}

export function trackProgress(stream, { file, resultFile, head, ...state }, { rel, isFileLevel }) {
  const progress = createProgress(state);
  let last = '';
  let lastAt = 0;
  const write = () => {
    if (!file) return;
    const now = Date.now();
    const snap = progress.snapshot(now - head.startedAt);
    const key = JSON.stringify(snap);
    if (key === last && now - lastAt < HEARTBEAT_MS) return;
    try { writeAtomic(file, JSON.stringify({ v: PROGRESS_VERSION, ...head, ...snap, updatedAt: now })); last = key; lastAt = now; } catch {}
  };
  const saveResult = () => { try { writeAtomic(resultFile, JSON.stringify(progress.result())); } catch {} };
  stream.on('test:complete', (ev) => {
    if (ev.nesting === 0 && ev.file && isFileLevel(ev)) progress.fileDone(rel(ev.file), ev.details?.passed !== false);
  });
  stream.on('test:summary', (ev) => {
    if (ev.file === undefined || !ev.counts) return;
    const { tests, failed, cancelled, skipped } = ev.counts;
    progress.fileCounts(rel(ev.file), { tests, failed: failed + cancelled, skipped });
  });
  write();
  const timer = setInterval(() => { write(); saveResult(); }, WRITE_MS);
  timer.unref();
  stream.on('close', () => { clearInterval(timer); saveResult(); });
}

const commas = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
const shortName = (f) => basename(f).replace(/\.test\.mjs$|\.mjs$/, '');

export function notification({ code, timedOut = false, elapsedMs, branch, result }) {
  const sec = Math.round(elapsedMs / 1000);
  const took = sec >= 60 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s` : `${sec}s`;
  const subtitle = [branch, took].filter(Boolean).join(' · ');
  if (code === 0) return { title: 'Worca tests passed', subtitle, body: result ? `${commas(result.done - result.skipped)} passed${result.skipped ? `, ${commas(result.skipped)} skipped` : ''}` : 'All tests passed', sound: null };
  const names = (result?.failedFiles || []).map(shortName);
  const more = names.length > 3 ? `, +${names.length - 3} more` : '';
  return {
    title: timedOut ? 'Worca tests stopped at the time limit' : result?.failed ? `Worca tests failed: ${commas(result.failed)}` : 'Worca tests failed',
    subtitle,
    body: names.length ? names.slice(0, 3).join(', ') + more : 'See the test output',
    sound: 'Basso',
  };
}

export function sendNotification({ title, subtitle, body, sound }, { platform = process.platform, run = spawnSync } = {}) {
  if (platform !== 'darwin') return false;
  const show = `display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)${sound ? ' sound name (item 4 of argv)' : ''}`;
  try {
    return run('/usr/bin/osascript', ['-e', 'on run argv', '-e', show, '-e', 'end run', body, title, subtitle, ...(sound ? [sound] : [])],
      { stdio: 'ignore', timeout: 5000 }).status === 0;
  } catch { return false; }
}

export function currentBranch(cwd) {
  try { return spawnSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', timeout: 5000 }).stdout.trim() || null; } catch { return null; }
}

export function startProgress({ show, root, files, weightOf, workDir, env = process.env }) {
  const startedAt = Date.now();
  const cache = countsFile(env);
  const counts = readCounts(cache);
  const file = show.progress ? openProgressFile(progressDir(env)) : null;
  const resultFile = join(workDir, 'progress-result.json');
  const branch = currentBranch(root);
  if (file) process.on('exit', () => removeProgressFile(file));
  return {
    child: {
      file, resultFile, head: { label: 'worca', cwd: root, branch, pid: process.pid, startedAt }, files,
      weights: Object.fromEntries(files.map((f) => [f, weightOf(f)])),
      counts: Object.fromEntries(files.filter((f) => f in counts).map((f) => [f, counts[f]])),
    },
    finish({ code, timedOut, interrupted }) {
      removeProgressFile(file);
      let result = null;
      try { result = JSON.parse(readFileSync(resultFile, 'utf8')); } catch {}
      if (result) saveCounts(cache, result.counts);
      if (show.notify && !interrupted) sendNotification(notification({ code, timedOut, elapsedMs: Date.now() - startedAt, branch, result }));
    },
  };
}
