import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { handleWarning, preloadUrl, readHandles } from './test-handles.mjs';

const { files, concurrency, timingsOut, failuresOut, measureTails, testNamePatterns, progress } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const forceExit = !measureTails;
let trackProgress = null;
if (progress) { try { ({ trackProgress } = await import('./test-progress.mjs')); } catch {} }
let handlesDir = null;
if (forceExit) { try { handlesDir = mkdtempSync(join(dirname(process.argv[2]), 'handles-')); } catch {} }
const perFile = {};
const wall = {};
const rootRun = {};
const TAIL_WARN_S = 2;
// Why: A run that ends before its final summary must be red, and Node would exit 0.
process.exitCode = 1;
const stream = run({
  files: files.map((f) => resolve(f)),
  concurrency: concurrency || Math.max(1, availableParallelism() - 1),
  timeout: 300_000,
  forceExit,
  ...(handlesDir ? { execArgv: ['--import', preloadUrl(handlesDir)] } : {}),
  ...(testNamePatterns ? { testNamePatterns } : {}),
});
const real = (file) => { try { return realpathSync(file); } catch { return file; } };
const cwd = real(process.cwd());
const relOf = new Map();
const rel = (file) => {
  if (!relOf.has(file)) relOf.set(file, relative(cwd, real(file)).replace(/\\/g, '/'));
  return relOf.get(file);
};
const isFileLevel = (ev) => ev.name && resolve(ev.name) === resolve(ev.file);
const note = (ev) => {
  if (ev.nesting !== 0 || !ev.file || isFileLevel(ev)) return;
  const f = rel(ev.file);
  perFile[f] = (perFile[f] || 0) + (ev.details?.duration_ms || 0) / 1000;
};
stream.on('test:pass', note);
stream.on('test:fail', note);
const failed = new Set();
const noteFailed = (f) => {
  if (failed.has(f)) return;
  failed.add(f);
  // Why: Written at each failure: a suite killed at its time limit never gets to write a list at the end.
  if (failuresOut) writeFileSync(failuresOut, JSON.stringify([...failed].sort()));
};
stream.on('test:fail', (ev) => { if (ev.nesting === 0 && ev.file && !ev.todo) noteFailed(rel(ev.file)); });
const completed = new Set();
const warnTail = (f) => {
  if (!measureTails || !completed.has(f) || !(f in rootRun)) return;
  const t = rootRun[f] - (perFile[f] || 0);
  if (t > TAIL_WARN_S) console.error(`warning: ${f} stayed up ${t.toFixed(1)} s outside its tests (top-level hooks, or a timer or child still holding the process? unref or clear it)`);
};
stream.on('test:complete', (ev) => {
  if (!(ev.nesting === 0 && ev.file && isFileLevel(ev))) return;
  const f = rel(ev.file);
  wall[f] = (ev.details?.duration_ms || 0) / 1000;
  completed.add(f);
  warnTail(f);
  if (handlesDir) {
    try {
      const held = readHandles(handlesDir, ev.file);
      if (held && held.length) console.error(handleWarning(f, held));
    } catch {}
  }
});
stream.on('test:summary', (ev) => {
  if (ev.file === undefined) process.exitCode = ev.success ? 0 : 1;
  else {
    const f = rel(ev.file);
    rootRun[f] = (ev.duration_ms || 0) / 1000;
    warnTail(f);
  }
});
trackProgress?.(stream, progress, { rel, isFileLevel });
stream.compose(spec).pipe(process.stdout);
stream.on('close', () => {
  for (const f of completed) {
    if (f in rootRun || failed.has(f)) continue;
    console.error(`${f} ended before all its results arrived: tests may be missing above`);
    process.exitCode = 1;
    noteFailed(f);
  }
  if (handlesDir) { try { rmSync(handlesDir, { recursive: true, force: true }); } catch {} }
  if (timingsOut) writeFileSync(timingsOut, JSON.stringify(Object.fromEntries(Object.entries({ ...perFile, ...wall }).map(([k, v]) => [k, Math.round(v * 100) / 100]))));
});
