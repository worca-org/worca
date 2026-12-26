import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread } from 'node:worker_threads';

export function preloadUrl(dir) {
  return `${new URL(import.meta.url).href.split('?')[0]}?dir=${encodeURIComponent(dir)}`;
}

export function sidecarName(file) {
  let p = file;
  try { p = realpathSync(file); } catch {}
  return createHash('sha1').update(p).digest('hex') + '.json';
}

export function diffHandles(baseline, atExit) {
  const left = new Map();
  for (const t of baseline) left.set(t, (left.get(t) || 0) + 1);
  const added = [];
  for (const t of atExit) {
    const n = left.get(t) || 0;
    if (n > 0) left.set(t, n - 1);
    else added.push(t);
  }
  return added.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function formatHandles(types) {
  const counts = new Map();
  for (const t of [...types].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) counts.set(t, (counts.get(t) || 0) + 1);
  return [...counts].map(([t, n]) => (n > 1 ? `${t} x${n}` : t)).join(', ');
}

export function handleWarning(rel, types) {
  return `warning: ${rel} held the process open after its tests: ${formatHandles(types)} (force-closed; unref or clear it)`;
}

export function readHandles(dir, file) {
  try {
    const p = join(dir, sidecarName(file));
    const text = readFileSync(p, 'utf8');
    rmSync(p, { force: true });
    const { handles } = JSON.parse(text);
    return Array.isArray(handles) && handles.every((h) => typeof h === 'string' && /^[A-Za-z0-9_]+$/.test(h)) ? handles : null;
  } catch {
    return null;
  }
}

const dir = new URL(import.meta.url).searchParams.get('dir');
if (dir && isMainThread) {
  try {
    const i = process.execArgv.findIndex((a) => a.includes('test-handles.mjs?dir='));
    if (i > 0 && process.execArgv[i - 1] === '--import') process.execArgv.splice(i - 1, 2);
    void process.stdout; void process.stderr;
    // Why: macOS writes to a pipe in the background: the exit would cut off the last results. Linux CI cannot show it.
    process.stdout._handle?.setBlocking?.(true);
    const baseline = process.getActiveResourcesInfo();
    // Why: A throw here would fail a test file whose tests all passed.
    process.on('exit', () => {
      try {
        const file = process.argv[1];
        const handles = diffHandles(baseline, process.getActiveResourcesInfo());
        if (file && handles.length) writeFileSync(join(dir, sidecarName(file)), JSON.stringify({ file, handles }));
      } catch {}
    });
  } catch {}
}
