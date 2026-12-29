import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeJsonAtomic } from './json-atomic.mjs';
import { withLock } from './metrics/lock.mjs';
import { worcaHome } from './projects.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OPEN_TTL_MS = 10 * MIN;
const PRUNE_MS = 35 * DAY;
const MAX_ENTRIES = 5_000;
const LOCK_WAIT_MS = 2_000;
const FORGOTTEN_MS = DAY;

let _dir = null;
let _suspended = false;
let _now = () => Date.now();
let _memo = null;
let _queue = Promise.resolve();
let _stamp = 0;
let _busyUntil = 0;
let _logged = false;
const _flights = new Map();

export function prStatusPath() {
  try { return join(_dir || join(worcaHome(), 'pr'), 'status.json'); } catch { return null; }
}

const activePath = () => (_suspended ? null : prStatusPath());

export const storeTracking = () => activePath() !== null;

export const prStatusNow = () => _now();

export function stamp() {
  _stamp = Math.max(Date.now(), _stamp + 0.001);
  return _stamp;
}

const isMap = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

function readFile(path) {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    if (v && v.v === 1 && isMap(v.entries)) return { entries: v.entries, forgotten: isMap(v.forgotten) ? v.forgotten : {} };
  } catch {}
  return { entries: {}, forgotten: {} };
}

function saveFile(path, entries, forgotten) {
  const cutoff = Date.now() - FORGOTTEN_MS;
  const marks = Object.entries(forgotten).filter(([, at]) => Number.isFinite(at) && at >= cutoff);
  writeJsonAtomic(path, { v: 1, entries, ...(marks.length ? { forgotten: Object.fromEntries(marks) } : {}) });
}

function loadEntries(path) {
  let st;
  try { st = statSync(path); } catch { return {}; }
  if (_memo && _memo.path === path && _memo.ino === st.ino && _memo.mtimeMs === st.mtimeMs && _memo.size === st.size) return _memo.entries;
  const { entries } = readFile(path);
  _memo = { path, ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, entries };
  return entries;
}

const urlOf = (key) => key.slice(key.lastIndexOf('#') + 1);
const branchPartOf = (key) => key.slice(0, key.lastIndexOf('#')).split('\0')[0];
const branchPart = (projectDir, head) => `${resolve(projectDir)}#${head}`;
const dated = (e) => e.checkedAt ?? e.unreadSince;

export function prStatusKey({ projectDir, head, prUrl = null, published = null } = {}) {
  if (!projectDir || !head) return null;
  const renamed = published && published !== head ? `\0${published}` : '';
  return `${branchPart(projectDir, head)}${renamed}#${prUrl || ''}`;
}

export function readPrStatus(key) {
  const path = key ? activePath() : null;
  if (!path) return null;
  const e = loadEntries(path)[key];
  return isMap(e) && Number.isFinite(dated(e)) ? e : null;
}

export function readPrStatusOfHead({ projectDir, head } = {}) {
  const path = projectDir && head ? activePath() : null;
  if (!path) return null;
  const branch = branchPart(projectDir, head);
  let newest = null;
  for (const [key, e] of Object.entries(loadEntries(path))) {
    if (!isMap(e) || !Number.isFinite(dated(e)) || urlOf(key) !== '' || branchPartOf(key) !== branch) continue;
    if (!newest || dated(e) > dated(newest)) newest = e;
  }
  return newest;
}

function locked(path, fn, { skippable = true } = {}) {
  const run = async () => {
    if (skippable && Date.now() < _busyUntil) return;
    try {
      await withLock(`${path}.lock`, async () => fn(readFile(path), path), { timeoutMs: LOCK_WAIT_MS });
    } catch (err) {
      if (err?.code === 'LOCK_TIMEOUT') _busyUntil = Date.now() + LOCK_WAIT_MS;
      if (!_logged) { _logged = true; console.debug(`[worca] PR status not stored: ${err?.message || err}`); }
    }
  };
  _queue = _queue.then(run);
  return _queue;
}

function savePruned(path, entries, forgotten) {
  const cutoff = _now() - PRUNE_MS;
  let kept = Object.entries(entries).filter(([, e]) => isMap(e) && dated(e) >= cutoff);
  if (kept.length > MAX_ENTRIES) kept = kept.sort((a, b) => dated(b[1]) - dated(a[1])).slice(0, MAX_ENTRIES);
  saveFile(path, Object.fromEntries(kept), forgotten);
}

function forgottenSince(forgotten, key, entry, startedAt) {
  const after = (mark) => Number.isFinite(forgotten[mark]) && startedAt <= forgotten[mark];
  return after(`head:${branchPartOf(key)}`)
    || [entry.live?.url, entry.closed?.url, urlOf(key)].some((u) => u && after(`url:${u}`));
}

export async function writePrStatus(key, entry, { startedAt = null } = {}) {
  const path = key ? activePath() : null;
  if (!path || !entry || !Number.isFinite(entry.checkedAt)) return;
  await locked(path, ({ entries, forgotten }) => {
    if (Number.isFinite(startedAt) && forgottenSince(forgotten, key, entry, startedAt)) return;
    const prev = entries[key];
    if (Number.isFinite(prev?.checkedAt) && prev.checkedAt > entry.checkedAt) return;
    savePruned(path, { ...entries, [key]: entry }, forgotten);
  });
}

export async function markUnread(key, { at = _now() } = {}) {
  const path = key ? activePath() : null;
  if (!path) return;
  const known = (e) => !!e && Number.isFinite(dated(e));
  if (known(loadEntries(path)[key])) return;
  await locked(path, ({ entries, forgotten }) => {
    if (!known(entries[key])) savePruned(path, { ...entries, [key]: { unreadSince: at } }, forgotten);
  });
}

export async function forgetPrStatus({ projectDir = null, head = null, url = null } = {}) {
  const branch = projectDir && head ? branchPart(projectDir, head) : null;
  const path = (url || branch) ? activePath() : null;
  if (!path) return;
  const stale = (key, e) => (url && (e?.live?.url === url || e?.closed?.url === url || urlOf(key) === url))
    || (branch && branchPartOf(key) === branch);
  const at = stamp();
  await locked(path, ({ entries, forgotten }) => {
    const marks = { ...forgotten, ...(url ? { [`url:${url}`]: at } : {}), ...(branch ? { [`head:${branch}`]: at } : {}) };
    saveFile(path, Object.fromEntries(Object.entries(entries).filter(([k, e]) => !stale(k, e))), marks);
  }, { skippable: false });
}

export function entryFresh(entry, { now = _now(), runEndedAt = null, noRemote = entry?.noRemote } = {}) {
  if (!entry || !Number.isFinite(entry.checkedAt)) return false;
  const { live, closed } = entry;
  if (live?.state === 'MERGED') return true;
  const age = Number.isFinite(runEndedAt) ? now - runEndedAt : 0;
  const ttl = live?.state === 'OPEN' ? OPEN_TTL_MS
    : (closed && !live) || noRemote ? DAY
      : age < DAY ? OPEN_TTL_MS : age < 7 * DAY ? HOUR : DAY;
  return now - entry.checkedAt < ttl;
}

export function singleFlight(key, fn) {
  if (key == null) return fn();
  const running = _flights.get(key);
  if (running) return running;
  const p = Promise.resolve().then(fn).finally(() => { if (_flights.get(key) === p) _flights.delete(key); });
  _flights.set(key, p);
  return p;
}

export function derivePr(entry, { includeClosed = false, withVerdict = false } = {}) {
  if (!entry) return null;
  const { live } = entry;
  if (live) return { ...live, ...(withVerdict && live.state === 'OPEN' ? { verdict: entry.verdict ?? null } : {}) };
  return includeClosed ? (entry.closed || null) : null;
}

export const _testing = {
  useDir(dir) { _dir = dir || null; _memo = null; _busyUntil = 0; if (dir) _suspended = false; },
  suspend() { _suspended = true; },
  suspendUnlessDir() { if (!_dir) _suspended = true; },
  resume() { _suspended = false; },
  reset() { _dir = null; _suspended = false; _now = () => Date.now(); _memo = null; _logged = false; _busyUntil = 0; _flights.clear(); },
  setNow(fn) { _now = typeof fn === 'function' ? fn : () => Date.now(); },
};
