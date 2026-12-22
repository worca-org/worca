import { readFile, readdir, rm, rename, lstat, open, unlink } from 'node:fs/promises';
import { constants as fsc } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worcaHome } from './projects.mjs';
import { writeJsonAtomic } from './json-atomic.mjs';
import { readJsonToChange } from './json-store.mjs';
import { inRealFolder } from './real-folder.mjs';
import { readAtMost } from './regular-file.mjs';
import { safeRelPath } from './folder-copy.mjs';
import { withLock, acquireLock } from './metrics/lock.mjs';
import { parseMemoryFile } from './memory-store.mjs';
import { isObj } from '../shared/is.mjs';

export const USAGE_SCHEMA = 1;
export const USAGE_SIGNALS = Object.freeze(['hit', 'read', 'edit']);
const KEEP_DAYS = 90;
const KEEP_TRIGGERS = 5;
const LOCK_OPTS = { timeoutMs: 10_000 };
export const MEMORY_LOADS_DIR = 'memory-loads';
/** The run-level file the raw load rows are kept in (in the pipeline dir), and its artifact kind. */
export const MEMORY_LOADS_FILE = 'memory-loads.ndjson';
export const MEMORY_LOADS_KIND = 'memory-loads';
/** Cap for `load` rows; `drain` rows may also use the reserve above it. Nothing is written past cap + reserve. */
export const MEMORY_LOADS_MAX_BYTES = 8 * 1024 * 1024;
export const MEMORY_LOADS_SUMMARY_RESERVE = 256 * 1024;
/** At most this much of one claimed hook file is read, and a raw line over MEMORY_LOAD_LINE_MAX bytes is refused. */
export const HOOK_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const MEMORY_LOAD_LINE_MAX = 4096;
const RETAIN_LOCK = '.retain.lock';
const RETAIN_LOCK_TIMEOUT_MS = 10_000;
/** The longest name a file system takes, in bytes: a claim name over it cannot be made. */
const NAME_MAX = 255;
const CLAIMED_RE = /^(.+)\.([0-9a-z]+)\.claimed$/;
const SHA_RE = /^[0-9a-f]{64}$/i;
const AGENT_TYPE_RE = /^[A-Za-z0-9._:-]{1,64}$/;
// C0 controls, DEL and the two line separators — built at run time, never as raw characters in a literal.
const CTRL_RE = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`);
const execFileOf = (executionId) => String(executionId).replace(/[^A-Za-z0-9._-]/g, '_');
const safeNotePath = (p) => typeof p === 'string' && p.length <= 256 && p.endsWith('.md') && safeRelPath(p);
const safeTrigger = (t) => typeof t === 'string' && t.length <= 1024 && !t.includes('\\') && !CTRL_RE.test(t) && safeRelPath(t);

export function memoryUsageRoot() { return join(worcaHome(), 'memory-usage'); }

function usageFile(file) {
  return file === 'global' ? join(memoryUsageRoot(), 'global.json') : join(memoryUsageRoot(), 'projects', `${file}.json`);
}

export function memoryLoadLogPath(pipelineDir, executionId) {
  return join(pipelineDir, MEMORY_LOADS_DIR, `${String(executionId).replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`);
}

export function memoryUsageHookEntry(logFile) {
  const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/'));
  const script = fileURLToPath(new URL('./memory-usage-hook.mjs', import.meta.url));
  return { matcher: 'path_glob_match', hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(script)} ${q(logFile)}` }] };
}

export async function rulesHaveScopedNote(rulesDir) {
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) { if (await walk(join(dir, e.name))) return true; continue; }
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
      const text = await readFile(join(dir, e.name), 'utf8').catch(() => '');
      if (parseMemoryFile(text).meta.paths.length) return true;
    }
    return false;
  };
  return !!rulesDir && walk(rulesDir);
}

export function noteOfMemoryRel(rel, dirs) {
  if (typeof rel !== 'string' || !/\.md$/i.test(rel)) return null;
  const parts = rel.split('/');
  const name = parts.pop().replace(/\.md$/i, '');
  if (!name) return null;
  const dir = parts.join('/');
  const projects = (dirs || []).filter((d) => d.scope?.kind === 'project');
  if (dir === 'team' || dir.startsWith('team/')) {
    const d = dir === 'team' ? projects.find((x) => x.rel === 'project') : projects.find((x) => `team/${x.scope.projectKey}` === dir);
    return d ? { file: d.scope.projectKey, note: `team:${name}` } : null;
  }
  const d = (dirs || []).find((x) => x.rel === dir);
  if (!d) return null;
  if (d.rel === 'global') return { file: 'global', note: `global:${name}` };
  return d.scope?.kind === 'project' ? { file: d.scope.projectKey, note: `project:${name}` } : null;
}

export function noteOfReadMemory(result) {
  const name = typeof result?.name === 'string' ? result.name : '';
  if (!name) return null;
  if (result.scope === 'global') return { file: 'global', note: `global:${name}` };
  if (result.scope === 'project' && typeof result.projectKey === 'string' && result.projectKey) {
    return { file: result.projectKey, note: `${result.layer === 'team' ? 'team' : 'project'}:${name}` };
  }
  return null;
}

export function createUsageTally() {
  const seen = new Map();
  return {
    add(ref, signal, trigger = null) {
      if (!ref || !USAGE_SIGNALS.includes(signal)) return false;
      const k = `${ref.file}\0${ref.note}\0${signal}`;
      if (seen.has(k)) return false;
      seen.set(k, { file: ref.file, note: ref.note, signal, ...(typeof trigger === 'string' && trigger ? { trigger } : {}) });
      return true;
    },
    get size() { return seen.size; },
    events() { return [...seen.values()]; },
  };
}

/** `frozenManifest(...)` output or a ledger's `loaded` → Map<path, { bytes, sha256 }>. Pure; the ledger is agent-writable,
 *  so an entry without a safe `.md` path (≤ 256 chars), a whole non-negative byte count and a 64-hex sha256 is dropped. A
 *  Map, never a plain object: `constructor.md` and `__proto__.md` are ordinary keys. */
export function noteBytesIndex(loaded) {
  const out = new Map();
  const files = loaded && typeof loaded === 'object' ? loaded.files : null;
  if (!Array.isArray(files)) return out;
  for (const f of files) {
    if (!f || typeof f !== 'object' || !safeNotePath(f.path)) continue;
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0 || typeof f.sha256 !== 'string' || !SHA_RE.test(f.sha256)) continue;
    out.set(f.path, { bytes: f.bytes, sha256: f.sha256 });
  }
  return out;
}

const scopeOfRef = (ref) => (ref.file === 'global' ? 'global' : ref.note.startsWith('team:') ? 'team' : 'project');

/**
 * One raw hook line → `{ ok: true, row }` (a retained `load` row, §3.3 of the M1 plan) or `{ ok: false, reason }` with
 * reason `oversize` | `malformed` | `reason` | `unsafe-path`. Pure. Only the hook's `f`, `t`, `a` and `s` are read; the
 * row adds the drain's context (`ctx`: dirs, bytes Map, bytesFrom, at, drain, claim, n, execution, late).
 */
export function parseMemoryLoadLine(line, ctx = {}) {
  if (typeof line !== 'string') return { ok: false, reason: 'malformed' };
  if (Buffer.byteLength(line, 'utf8') > MEMORY_LOAD_LINE_MAX) return { ok: false, reason: 'oversize' };
  let e;
  try { e = JSON.parse(line); } catch { return { ok: false, reason: 'malformed' }; }
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, reason: 'malformed' };
  if (e.r !== 'path_glob_match') return { ok: false, reason: 'reason' };
  if (!safeNotePath(e.f)) return { ok: false, reason: 'unsafe-path' };
  const ref = noteOfMemoryRel(e.f, ctx.dirs);
  const size = ctx.bytes instanceof Map ? ctx.bytes.get(e.f) : undefined;
  const x = ctx.execution || {};
  const trigger = e.t != null && safeTrigger(e.t) ? e.t : null;
  return { ok: true, row: {
    v: 1, type: 'load', claim: ctx.claim ?? null, n: ctx.n ?? null, drain: ctx.drain ?? null, late: typeof ctx.late === 'boolean' ? ctx.late : null,
    executionId: x.executionId ?? null, execFile: x.execFile ?? null, nodeId: x.nodeId ?? null, role: x.role ?? null,
    path: e.f, note: ref ? ref.note : null, scope: ref ? scopeOfRef(ref) : null, projectKey: ref && ref.file !== 'global' ? ref.file : null,
    bytes: size ? size.bytes : null, sha256: size ? size.sha256.slice(0, 12) : null, bytesFrom: size ? (ctx.bytesFrom || 'unknown') : 'unknown',
    trigger, triggerState: e.t == null ? 'absent' : trigger ? 'relative' : 'refused',
    thread: e.s === true ? 'sub-agent' : e.s === false ? 'main' : 'unknown',
    agentType: typeof e.a === 'string' && AGENT_TYPE_RE.test(e.a) ? e.a : null,
    agentInstance: 'unknown', drainedAt: ctx.at ?? null,
  } };
}

/**
 * Append a claim's `load` rows and its `drain` row to `<pipelineDir>/memory-loads.ndjson` in ONE write. Never through a
 * link: a link, a non-file or a hard-linked file at the name throws. Load rows go while the file stays ≤ `maxBytes` (the
 * rest are `overCap`); the drain row, which gets the final `retained`/`duplicates`/`overCap`, may use the reserve above
 * it; nothing goes past `maxBytes + MEMORY_LOADS_SUMMARY_RESERVE`. `leftoverClaim`: rows of that claim already in the file
 * (by `n`) are skipped as `duplicates`, and when that claim already has its `drain` row none is added (the readout sums
 * drain rows). A file that does not end in a newline (a torn row) gets one first.
 * @returns {Promise<{ written, overCap, duplicates, created, full, drainWritten }>}
 */
export async function appendMemoryLoadRows(pipelineDir, loadRows, drainRow, { maxBytes = MEMORY_LOADS_MAX_BYTES, leftoverClaim = null } = {}) {
  const file = join(pipelineDir, MEMORY_LOADS_FILE);
  const refuse = () => new Error(`refusing to write through a link: ${MEMORY_LOADS_FILE}`);
  let st = null;
  try { st = await lstat(file); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
  if (st && (!st.isFile() || st.nlink > 1)) throw refuse();
  const ceiling = maxBytes + MEMORY_LOADS_SUMMARY_RESERVE;
  // Read-write (not write-only): the dedupe and the last-byte check read the very file this handle appends to.
  const fh = await open(file, fsc.O_RDWR | fsc.O_APPEND | fsc.O_CREAT | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0), 0o644);
  try {
    const fst = await fh.stat();
    if (!fst.isFile() || fst.nlink > 1) throw refuse();
    const size = fst.size;
    let rows = loadRows || [];
    let hasDrain = false;
    if (leftoverClaim && size > 0) {
      const have = new Set();
      for (const l of (await readAtMost(fh, Math.min(size, ceiling))).toString('utf8').split('\n')) {
        let r;
        try { r = JSON.parse(l); } catch { continue; }
        if (r?.type === 'load' && r.claim === leftoverClaim && Number.isInteger(r.n)) have.add(r.n);
        else if (r?.type === 'drain' && r.claim === leftoverClaim) hasDrain = true;
      }
      rows = rows.filter((r) => !have.has(r.n));
    }
    const duplicates = (loadRows || []).length - rows.length;
    let prefix = '';
    if (size > 0) {
      const last = Buffer.alloc(1);
      await fh.read(last, 0, 1, size - 1);
      if (last[0] !== 0x0a) prefix = '\n';
    }
    let used = size + prefix.length;
    const out = [];
    let written = 0;
    for (const r of rows) {
      const s = `${JSON.stringify(r)}\n`;
      const n = Buffer.byteLength(s);
      if (used + n > maxBytes) break;
      out.push(s); used += n; written += 1;
    }
    const overCap = rows.length - written;
    const d = `${JSON.stringify({ ...drainRow, retained: written, duplicates, overCap })}\n`;
    const drainWritten = !hasDrain && used + Buffer.byteLength(d) <= ceiling;
    if (drainWritten) out.push(d);
    if (out.length) await fh.write(prefix + out.join(''));
    return { written, overCap, duplicates, created: !st && out.length > 0, full: overCap > 0 || (!hasDrain && !drainWritten), drainWritten };
  } finally { await fh.close(); }
}

const zeroRefused = () => ({ oversize: 0, malformed: 0, reason: 0, unsafePath: 0 });
const REFUSED_KEY = { oversize: 'oversize', malformed: 'malformed', reason: 'reason', 'unsafe-path': 'unsafePath' };
const newClaim = () => `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;

/**
 * Drain hook files: one execution's, or every one left in the dir (`executionId` null: the run-end and resume drains,
 * which also take `.claimed` leftovers of a drain that crashed). Each file is claimed (renamed), read without following a
 * link or blocking (rows from at most `hookFileMax` bytes, cut at the last newline; the rest is still tallied), retained (with `opts.retain`), removed, and
 * right after its own removal tallied: each `path_glob_match` line → a `hit` in `tally`, malformed lines skipped, exactly
 * as before retention. A retention failure never changes the tally: it is reported as `retainError`.
 * Never throws (best-effort, as before retention): an error on one hook file leaves it for a later drain (counted in
 * `refused.unsafePath`, reported as `retainError`) and the other files are still drained and counted; a base whose claim
 * name would be over NAME_MAX bytes is refused (removed, `unsafePath`).
 * Steps up to each removal run under `<memory-loads>/.retain.lock`. When it cannot be taken within `lockTimeoutMs` (held,
 * planted, or left by a dead drain), the drain goes on without the lock and without retention (`lockBusy`, `retainError`
 * 'lock busy'): each `.jsonl` is still claimed by rename, so no hit is counted twice, and `.claimed` leftovers wait for a
 * drain that holds the lock (a live holder may be draining them).
 * `opts.retain`: `{ bytes: Map, bytesFrom, executions: Map<execFile, {executionId,nodeId,role}>, execution?, drain, hook,
 * execEnv, drainedExecutions?: Set, now?, maxBytes?, onAppended? }`.
 */
export async function drainMemoryLoads(pipelineDir, executionId, dirs, tally, { retain = null, hookFileMax = HOOK_FILE_MAX_BYTES, lockTimeoutMs = RETAIN_LOCK_TIMEOUT_MS } = {}) {
  const res = { claims: 0, lines: 0, retained: 0, duplicates: 0, overCap: 0, refused: zeroRefused(), truncatedBytes: 0, bytesUnknown: 0, full: false, retainError: null, lockBusy: false };
  if (!pipelineDir) return res;
  const dir = join(pipelineDir, MEMORY_LOADS_DIR);
  const why = (err) => String(err?.code || err?.message || err);
  let dirSt = null;
  try { dirSt = await lstat(dir); } catch (err) { if (err?.code !== 'ENOENT') { res.retainError = `memory-loads not read: ${why(err)}`; return res; } }
  if (dirSt && !dirSt.isDirectory()) { res.retainError = 'memory-loads is not a folder'; return res; }
  // An execution whose hook was on but wrote nothing still gets its `drain` row ('absent').
  if (!dirSt && !(retain && executionId != null && retain.hook === true)) return res;
  let release = null;
  try { release = await acquireLock(join(dir, RETAIN_LOCK), { timeoutMs: lockTimeoutMs }); }
  catch (err) { res.lockBusy = true; res.retainError = err?.code === 'LOCK_TIMEOUT' ? 'lock busy' : `lock not taken: ${why(err)}`; }
  if (!release) retain = null;   // no lock: count only, never retain
  const absentRow = !!retain && executionId != null && retain.hook === true;
  const at = new Date(retain?.now ?? Date.now()).toISOString();
  const keep = async (rows, drainRow, leftoverClaim) => {
    try {
      const w = await appendMemoryLoadRows(pipelineDir, rows, drainRow, { maxBytes: retain.maxBytes ?? MEMORY_LOADS_MAX_BYTES, leftoverClaim });
      res.retained += w.written; res.duplicates += w.duplicates; res.overCap += w.overCap;
      if (w.full) res.full = true;
      if (w.written || w.drainWritten) retain.onAppended?.({ created: w.created });
    } catch (err) { res.retainError ??= String(err?.message || err); }
  };
  const drainOne = async (folder, name) => {
    const leftover = CLAIMED_RE.exec(name);
    const base = leftover ? leftover[1] : name.slice(0, -'.jsonl'.length);
    const path = folder.at(name);
    let st;
    try { st = await lstat(path); } catch (err) { if (err?.code === 'ENOENT') return false; throw err; }
    if (!st.isFile()) { await unlink(path).catch(() => {}); res.refused.unsafePath += 1; return true; }
    // 1. Claim: a hook append after this rename makes a fresh <base>.jsonl that a later drain takes.
    const claim = leftover ? leftover[2] : newClaim();
    const claimed = leftover ? path : folder.at(`${base}.${claim}.claimed`);
    if (!leftover && Buffer.byteLength(`${base}.${claim}.claimed`) > NAME_MAX) {
      await unlink(path).catch(() => {}); res.refused.unsafePath += 1; return true;
    }
    if (!leftover) {
      try { await rename(path, claimed); } catch (err) { if (err?.code === 'ENOENT') return false; throw err; }
    }
    // 2. Read: no link, no FIFO, at most hookFileMax bytes.
    let fh;
    try { fh = await open(claimed, fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0)); }
    catch (err) {
      if (err?.code === 'ENOENT') return false;
      await unlink(claimed).catch(() => {}); res.refused.unsafePath += 1; return true;
    }
    let body; let truncated = 0;
    const pending = [];
    // The tally of one line, exactly as before retention: a `path_glob_match` → a hit, anything else nothing.
    const tallyLine = (line) => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      if (e?.r !== 'path_glob_match') return;
      pending.push({ ref: noteOfMemoryRel(e.f, dirs), trigger: typeof e.t === 'string' ? e.t : null });
    };
    try {
      const fst = await fh.stat();
      if (!fst.isFile()) { await unlink(claimed).catch(() => {}); res.refused.unsafePath += 1; return true; }
      const buf = await readAtMost(fh, hookFileMax + 1);
      body = buf;
      if (buf.length > hookFileMax) {
        const cut = buf.subarray(0, hookFileMax).lastIndexOf(0x0a) + 1;
        body = buf.subarray(0, cut);
        // Only the retained rows are capped: the rest is read in chunks and still counted, so the cap never changes
        // the tally.
        let pos = cut; let rest = 0; let partial = '';
        const chunk = Buffer.allocUnsafe(64 * 1024);
        for (;;) {
          const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos);
          if (!bytesRead) break;
          pos += bytesRead; rest += bytesRead;
          const parts = (partial + chunk.toString('utf8', 0, bytesRead)).split('\n');
          partial = parts.pop();
          for (const l of parts) if (l.trim()) tallyLine(l);
        }
        if (partial.trim()) tallyLine(partial);
        truncated = rest;
      }
    } finally { await fh.close(); }
    res.claims += 1;
    const lines = body.toString('utf8').split('\n').filter((l) => l.trim());
    // 3. Parse twice from the same text: (a) retained rows, (b) the tally exactly as before. They never feed each other.
    const ex = executionId != null
      ? { executionId, nodeId: retain?.execution?.nodeId ?? null, role: retain?.execution?.role ?? null }
      : (retain?.executions?.get(base) || {});
    const execution = { executionId: ex.executionId ?? null, execFile: base, nodeId: ex.nodeId ?? null, role: ex.role ?? null };
    const late = executionId != null ? false
      : retain?.drainedExecutions instanceof Set ? [...retain.drainedExecutions].some((id) => execFileOf(id) === base) : null;
    const rows = []; const refused = zeroRefused();
    let bytesUnknown = 0;
    lines.forEach((line, n) => {
      const p = parseMemoryLoadLine(line, { dirs, bytes: retain?.bytes, bytesFrom: retain?.bytesFrom, at, drain: retain?.drain ?? null, claim, n, execution, late });
      if (p.ok) { rows.push(p.row); if (p.row.bytes === null) bytesUnknown += 1; } else refused[REFUSED_KEY[p.reason]] += 1;
      tallyLine(line);
    });
    res.lines += lines.length; res.truncatedBytes += truncated; res.bytesUnknown += bytesUnknown;
    for (const k of Object.keys(refused)) res.refused[k] += refused[k];
    // 4. Retain.
    if (retain) {
      await keep(rows, {
        v: 1, type: 'drain', claim, drain: retain.drain ?? null, ...execution, hook: typeof retain.hook === 'boolean' ? retain.hook : null,
        hookFile: leftover ? 'leftover' : 'claimed', execEnv: retain.execEnv ?? null, lines: lines.length, retained: 0, duplicates: 0, overCap: 0,
        refused, truncatedBytes: truncated, bytesUnknown, drainedAt: at,
      }, leftover ? claim : null);
    }
    // 5. Remove, then tally this file at once: a later file's failure never drops these hits, and a failed removal
    //    counts nothing (the claim stays, and the drain that removes it counts it once).
    await rm(claimed, { force: true });
    for (const h of pending) tally.add(h.ref, 'hit', h.trigger);
    return true;
  };
  try {
    let found = false;
    // Why: An agent can swap memory-loads for a link: act through the open folder, never through its path again.
    const drainIn = async (folder) => {
      let names = [];
      if (executionId != null) names = [`${execFileOf(executionId)}.jsonl`];
      else {
        try { names = (await readdir(folder.at())).filter((n) => n.endsWith('.jsonl') || (release && CLAIMED_RE.test(n))).sort(); }
        catch (err) { if (err?.code !== 'ENOENT') res.retainError ??= `memory-loads not listed: ${why(err)}`; }
      }
      for (const name of names) {
        try { if (await drainOne(folder, name)) found = true; }
        catch (err) { found = true; res.refused.unsafePath += 1; res.retainError ??= `hook file not drained: ${why(err)}`; }
      }
    };
    try { await inRealFolder(pipelineDir, dir, drainIn, { create: false }); }
    catch (err) { res.retainError ??= err?.code === 'ENOTDIR' ? 'memory-loads is not a real folder' : `memory-loads not read: ${why(err)}`; }
    if (!found && absentRow) {
      await keep([], {
        v: 1, type: 'drain', claim: null, drain: retain.drain ?? null, executionId, execFile: execFileOf(executionId),
        nodeId: retain.execution?.nodeId ?? null, role: retain.execution?.role ?? null, hook: true, hookFile: 'absent', execEnv: retain.execEnv ?? null,
        lines: 0, retained: 0, duplicates: 0, overCap: 0, refused: zeroRefused(), truncatedBytes: 0, bytesUnknown: 0, drainedAt: at,
      }, null);
    }
  } finally { await release?.().catch(() => {}); }
  return res;
}

const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
const emptyCounts = () => ({ hit: 0, read: 0, edit: 0 });
const USAGE_FILE = { holds: (v) => (v.schema ?? USAGE_SCHEMA) === USAGE_SCHEMA && isObj(v.notes ?? {}) };

export async function recordMemoryUsage(events, { now = Date.now() } = {}) {
  const byFile = new Map();
  for (const e of events || []) {
    if (!e || !USAGE_SIGNALS.includes(e.signal) || typeof e.note !== 'string' || typeof e.file !== 'string') continue;
    if (!byFile.has(e.file)) byFile.set(e.file, []);
    byFile.get(e.file).push(e);
  }
  const day = dayOf(now);
  const cutoff = dayOf(now - KEEP_DAYS * 86_400_000);
  const at = new Date(now).toISOString();
  let failed = null;
  for (const [file, list] of byFile) {
    const path = usageFile(file);
    await withLock(`${path}.lock`, async () => {
      const doc = readJsonToChange(path, USAGE_FILE);
      doc.schema = USAGE_SCHEMA;
      doc.notes ??= {};
      for (const e of list) {
        const n = doc.notes[e.note] || (doc.notes[e.note] = { days: {}, last: {}, triggers: [] });
        const b = n.days[day] || (n.days[day] = emptyCounts());
        b[e.signal] = (Number(b[e.signal]) || 0) + 1;
        n.last[e.signal] = at;
        if (e.trigger) n.triggers = [e.trigger, ...(n.triggers || []).filter((t) => t !== e.trigger)].slice(0, KEEP_TRIGGERS);
      }
      for (const n of Object.values(doc.notes)) for (const d of Object.keys(n.days || {})) if (d < cutoff) delete n.days[d];
      writeJsonAtomic(path, doc);
    }, LOCK_OPTS).catch((err) => { failed ??= err; });
  }
  if (failed) throw failed;
}
