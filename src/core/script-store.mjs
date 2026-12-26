import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadScriptRegistry, userScriptsDir } from './script-registry.mjs';
import { loadAgentRegistry } from './agent-registry.mjs';
import { AGENT_KEY_RE } from './agent-store.mjs';
import { listWorkflows } from './workflows.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { assertNothingAt, readJsonToChange } from './json-store.mjs';
import { normalizeScriptMeta, validateScriptMetaV2, RESERVED_SCRIPT_KEYS, hasParamsPort } from '../shared/graph/script-meta.mjs';
import { normalizeCases } from '../shared/graph/script-cases.mjs';
import { AWAIT_PORT, PARAMS_PORT } from '../shared/graph/constants.mjs';
import { isObj } from '../shared/is.mjs';

export { userScriptsDir };

export const SCRIPT_KEY_RE = AGENT_KEY_RE;
export { RESERVED_SCRIPT_KEYS };
// Why: Windows opens con.mjs as the console device too, so such a program could never be read back.
const WIN_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const MAX_SOURCE_BYTES = 262144;

const RENAME_RETRIES = 3;

function err(message, code) { return Object.assign(new Error(message), { code }); }
const sourceTooBig = (key) => `the program of "${key}" is over ${MAX_SOURCE_BYTES} bytes and was read short`
  + '; shrink it on disk before saving it from worca';
const sourceNotRead = (key) => `the program of "${key}" could not be read`
  + '; fix it on disk before saving it from worca';
const byteLength = (s) => Buffer.byteLength(String(s ?? ''), 'utf8');

export function stripNullKeys(raw) {
  for (const k of Object.keys(raw)) if (raw[k] === null) delete raw[k];
  return raw;
}

// Why: cmd.exe breaks multi-line blocks on a lone LF, and /bin/sh fails on a CR.
const toCrlf = (s) => String(s).replace(/\r\n|\r|\n/g, '\r\n');
const toLf = (s) => String(s).replace(/\r\n|\r/g, '\n');
export function programText(runtime, text, { win32 = false } = {}) {
  if (runtime !== 'shell') return String(text);
  return win32 ? toCrlf(text) : toLf(text);
}

function requireUserDir() {
  const dir = userScriptsDir();
  if (!dir) throw err('cannot resolve the user scripts directory (WORCA_HOME unset?)', 'BAD_REQUEST');
  return dir;
}

// Why: `reg[key]` alone finds `constructor` on the prototype, and a missing script would be saved to.
const pick = (reg, key) => (Object.hasOwn(reg, key) ? reg[key] : null);
function registryNow() {
  return loadScriptRegistry({ agentKeys: Object.keys(loadAgentRegistry()) });
}

function everyScriptKey() {
  return loadScriptRegistry({ agentKeys: null });
}

export function sourceFileFor(key, runtime, { win32 = false } = {}) {
  if (runtime === 'node') return `${key}.mjs`;
  if (runtime === 'python') return `${key}.py`;
  if (runtime === 'shell') return win32 ? `${key}.cmd` : `${key}.sh`;
  return null;
}

const casesFileFor = (key) => `${key}.tests.json`;

function platformNames(file) {
  if (typeof file === 'string') return { def: file, win32: null };
  if (isObj(file)) return { def: file.default ?? null, win32: file.win32 ?? null };
  return { def: null, win32: null };
}

const writeAtomic = (path, text) => writeFileAtomic(path, text, { platform: 'win32', retries: RENAME_RETRIES });

const removeFile = (path) => rm(path, { force: true, recursive: true, maxRetries: RENAME_RETRIES });
// Why: Not recursive: a hand-edited sidecar can name "." as its file, and that would delete every user script.
const removeNamedFile = async (path) => {
  try { await rm(path, { force: true, maxRetries: RENAME_RETRIES }); }
  catch (e) { if (e?.code !== 'ERR_FS_EISDIR' && e?.code !== 'EISDIR') throw e; }
};

const writing = createKeyedQueue();
function underKeyLock(key, fn) {
  return writing.run(join(userScriptsDir() || '', String(key).toLowerCase()), fn);
}

function byStamp(by) {
  const v = typeof by === 'string' && by.trim() ? by.trim() : 'ui';
  if (v === 'ui' || v === 'cli' || /^ask:[A-Za-z0-9_-]{1,64}$/.test(v)) return v;
  throw err('by must be "ui", "cli" or "ask:<threadId>"', 'BAD_REQUEST');
}

async function readCasesAt(dir, key, meta, shipped) {
  if (!dir) return [];
  let raw;
  try { raw = JSON.parse(await readFile(join(dir, casesFileFor(key)), 'utf8')); } catch { return []; }
  return normalizeCases(raw, meta, { shipped, lenient: true }).cases;
}

async function bothCaseLists(meta) {
  const shipped = meta.origin !== 'user';
  const own = await readCasesAt(meta.scriptsDir, meta.key, meta, shipped);
  const overlay = shipped ? await readCasesAt(userScriptsDir(), meta.key, meta, false) : [];
  return { own, overlay };
}

export async function listScripts() {
  const out = [];
  for (const meta of Object.values(registryNow())) {
    const { own, overlay } = await bothCaseLists(meta);
    out.push({ ...meta, caseCount: own.length + overlay.length });
  }
  return out;
}

async function readProgram(file) {
  let fh = null;
  try {
    fh = await open(file, 'r');
    const buf = Buffer.allocUnsafe(MAX_SOURCE_BYTES + 1);
    let filled = 0;
    while (filled < buf.length) {
      const { bytesRead } = await fh.read(buf, filled, buf.length - filled, filled);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const truncated = filled > MAX_SOURCE_BYTES;
    const text = decoder.decode(buf.subarray(0, Math.min(filled, MAX_SOURCE_BYTES)), { stream: truncated });
    return { text, truncated, unreadable: false };
  } catch (e) {
    return { text: '', truncated: false, unreadable: e?.code !== 'ENOENT' };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

export async function readScript(key) {
  if (!SCRIPT_KEY_RE.test(String(key || ''))) return null;
  const meta = pick(registryNow(), key);
  if (!meta) return null;
  const { def, win32 } = platformNames(meta.file);
  const dir = meta.scriptsDir;
  // Why: By name: on Windows scriptPath is the .cmd, and the next save would write its text over the .sh.
  let source = '';
  let sourceTruncated = false;
  let sourceUnreadable = false;
  if (def) {
    const read = await readProgram(join(dir, def));
    source = read.text;
    sourceTruncated = read.truncated;
    sourceUnreadable = read.unreadable;
  }
  let sourceWin32 = '';
  if (win32 && win32 !== def) {
    const read = await readProgram(join(dir, win32));
    sourceWin32 = read.text;
    if (read.truncated) sourceTruncated = true;
    // Why: A .cmd that could not be read must block the save too, or that save deletes it.
    if (read.unreadable) sourceUnreadable = true;
  }
  const { own, overlay } = await bothCaseLists(meta);
  return {
    meta,
    source,
    sourceWin32,
    sourcePath: meta.scriptPath || null,
    sourceTruncated,
    sourceUnreadable,
    cases: own,
    userCases: overlay,
    casesWritable: true,
  };
}

export function assertKeyAllowed(key) {
  if (RESERVED_SCRIPT_KEYS.includes(key.toLowerCase())) {
    throw err(`"${key}" is a reserved script key; pick another name`, 'BAD_REQUEST');
  }
  if (WIN_DEVICE_RE.test(key)) {
    throw err(`"${key}" is a reserved device name on Windows; pick another key`, 'BAD_REQUEST');
  }
}

function assertKeyFree(key) {
  const all = everyScriptKey();
  const twin = Object.keys(all).find((k) => k !== key && k.toLowerCase() === key.toLowerCase());
  if (twin) {
    throw err(`a script "${twin}" already exists; script keys differ only in case, and one file holds both `
      + 'on macOS and Windows', 'DUPLICATE');
  }
  const existing = pick(all, key);
  if (existing) {
    if (existing.origin === 'builtin') throw err(`"${key}" is a built-in script; duplicate it under a new name instead`, 'BUILTIN');
    const origin = String(existing.origin || '');
    if (origin.startsWith('plugin:')) {
      throw err(`script "${key}" is shipped by plugin "${origin.slice('plugin:'.length)}"; pick another key`, 'DUPLICATE');
    }
    throw err(`a user script "${key}" already exists`, 'DUPLICATE');
  }
  if (pick(loadAgentRegistry(), key)) {
    throw err(`"${key}" is an agent key; scripts and agents share one namespace, so pick another key`, 'DUPLICATE');
  }
  assertNothingAt(join(userScriptsDir(), `${key}.meta.json`), { beside: `the other ${key}.* files` });
}

function requireUserScript(key, verb) {
  if (!SCRIPT_KEY_RE.test(String(key || ''))) throw err(`script not found: ${key}`, 'NOT_FOUND');
  const existing = pick(registryNow(), key);
  if (existing && existing.origin === 'builtin') {
    throw err(verb === 'delete'
      ? `"${key}" is a built-in script and cannot be deleted; duplicate it under a new name instead`
      : `"${key}" is a built-in script; duplicate it instead of editing`, 'BUILTIN');
  }
  const origin = String(existing?.origin || '');
  if (origin.startsWith('plugin:')) {
    throw err(`script "${key}" is managed by plugin "${origin.slice('plugin:'.length)}"; disable or uninstall the plugin instead`, 'PLUGIN');
  }
  if (!existing) throw err(`script not found: ${key}`, 'NOT_FOUND');
  return existing;
}

function applyFileRules(raw, key, source, sourceWin32) {
  const src = typeof source === 'string' ? source : '';
  const win = typeof sourceWin32 === 'string' ? sourceWin32 : '';
  if (byteLength(src) > MAX_SOURCE_BYTES) throw err(`source is over ${MAX_SOURCE_BYTES} bytes`, 'BAD_REQUEST');
  if (byteLength(win) > MAX_SOURCE_BYTES) throw err(`sourceWin32 is over ${MAX_SOURCE_BYTES} bytes`, 'BAD_REQUEST');
  const runtime = raw.runtime;
  if (win && runtime !== 'shell') throw err('sourceWin32 is only legal on the shell runtime', 'BAD_REQUEST');
  if (runtime === 'node' || runtime === 'python') {
    if (!src.trim()) throw err(`runtime "${runtime}" needs a program; the source cannot be empty`, 'BAD_REQUEST');
    raw.file = sourceFileFor(key, runtime);
    return { def: raw.file, win32: null, source: src, sourceWin32: '' };
  }
  if (runtime === 'shell') {
    if (win.trim() && !src.trim()) throw err('sourceWin32 needs a shell file; add the default source too', 'BAD_REQUEST');
    if (!src.trim()) { raw.file = null; return { def: null, win32: null, source: '', sourceWin32: '' }; }
    const def = sourceFileFor(key, 'shell');
    const w = win.trim() ? sourceFileFor(key, 'shell', { win32: true }) : null;
    raw.file = w ? { default: def, win32: w } : def;
    return { def, win32: w, source: programText('shell', src), sourceWin32: w ? programText('shell', win, { win32: true }) : '' };
  }
  raw.file = null;
  return { def: null, win32: null, source: src, sourceWin32: '' };
}

function gate(raw) {
  const issues = validateScriptMetaV2(raw).errors;
  if (issues.length) throw err(issues.join('; '), 'BAD_REQUEST');
  const { meta } = normalizeScriptMeta(raw, { warn: () => {} });
  if (!meta) throw err('invalid script metadata', 'BAD_REQUEST');
  return meta;
}

function staleScriptRefs(workflows, key, meta) {
  if (meta.ports === 'config') return [];
  const outs = new Set((meta.outputs || []).map((p) => p.id));
  const ins = new Set([...(meta.inputs || []).map((p) => p.id), AWAIT_PORT.id]);
  const hits = [];
  for (const wf of workflows) {
    const mine = new Map((wf.nodes || []).filter((n) => n && n.kind === 'script' && n.key === key).map((n) => [n.id, n]));
    if (!mine.size) continue;
    const label = wf.name || wf.id;
    const hasIn = (nodeId, port) => ins.has(port) || (port === PARAMS_PORT.id && hasParamsPort(meta, mine.get(nodeId)?.config));
    for (const w of wf.wires || []) {
      if (mine.has(w?.from?.node) && !outs.has(w.from.port)) hits.push(`${label} (${w.from.node}.${w.from.port})`);
      if (mine.has(w?.to?.node) && !hasIn(w.to.node, w.to.port)) hits.push(`${label} (${w.to.node}.${w.to.port})`);
    }
  }
  return hits;
}

const assertCasesReadable = (dir, key) => readJsonToChange(join(dir, casesFileFor(key)), { holds: (v) => Array.isArray(v.cases ?? []) });

async function writeCasesFile(dir, key, cases) {
  assertCasesReadable(dir, key);
  const path = join(dir, casesFileFor(key));
  if (cases.length) await writeAtomic(path, JSON.stringify({ version: 1, cases }, null, 2) + '\n');
  else await removeFile(path);
}

// Why: Meta after the program, old programs last: a crash must not leave a script whose program is gone.
async function writeFiles(key, meta, files, { cases = null, drop = [] } = {}) {
  const dir = requireUserDir();
  await mkdir(dir, { recursive: true });
  // Why: A damaged cases file must stop the save before the program is overwritten.
  if (cases) assertCasesReadable(dir, key);
  if (files.def) await writeAtomic(join(dir, files.def), files.source);
  if (files.win32) await writeAtomic(join(dir, files.win32), files.sourceWin32);
  if (cases) await writeCasesFile(dir, key, cases);
  await writeAtomic(join(dir, `${key}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  // Why: Last: a crash before the meta names the new program would leave the script without one.
  for (const name of drop) if (name) await removeFile(join(dir, name));
}

function checkedCases(raw, meta) {
  const doc = Array.isArray(raw) ? { version: 1, cases: raw } : raw;
  if (!isObj(doc) || !Array.isArray(doc.cases)) throw err('cases must be an array', 'BAD_REQUEST');
  const { cases, errors } = normalizeCases({ version: 1, cases: doc.cases }, meta, { shipped: false });
  if (errors.length) throw err(errors.join('; '), 'BAD_REQUEST');
  return cases;
}

export async function createScript({ meta: rawMeta, source, sourceWin32, by, cases = null, dryRun = false } = {}) {
  const raw = stripNullKeys(isObj(rawMeta) ? { ...rawMeta } : {});
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!SCRIPT_KEY_RE.test(key)) throw err('script key must be alphanumeric (letters, digits, - or _)', 'BAD_REQUEST');
  assertKeyAllowed(key);
  const stamp = byStamp(by);
  raw.key = key;
  if (!Number.isFinite(Number(raw.order))) raw.order = 99;
  raw.createdBy = stamp;
  raw.updatedBy = stamp;
  return underKeyLock(key, async () => {
    assertKeyFree(key);
    const files = applyFileRules(raw, key, source, sourceWin32);
    const meta = gate(raw);
    const kept = cases === null ? null : checkedCases(cases, meta);
    if (!dryRun) await writeFiles(key, meta, files, { cases: kept });
    return { meta: { ...meta, origin: 'user' }, source: files.source, sourceWin32: files.sourceWin32 };
  });
}

export async function updateScript(key, change = {}) {
  requireUserScript(key, 'update');
  return underKeyLock(key, () => updateNow(key, change));
}

async function updateNow(key, { meta: rawMeta, source, sourceWin32, by, cases = null, dryRun = false, check = null }) {
  const existing = requireUserScript(key, 'update');
  const stamp = byStamp(by);
  const current = await readScript(key);
  check?.(current);
  if (current.sourceTruncated) throw err(sourceTooBig(key), 'BAD_REQUEST');
  if (current.sourceUnreadable) throw err(sourceNotRead(key), 'BAD_REQUEST');
  const base = { ...existing };
  for (const f of ['origin', 'scriptPath', 'scriptsDir', 'commandResolved', 'frontmatter']) delete base[f];
  const raw = stripNullKeys({ ...base, ...(isObj(rawMeta) ? rawMeta : {}) });
  raw.key = key;
  raw.createdBy = existing.createdBy || stamp;
  raw.updatedBy = stamp;
  if (!Number.isFinite(Number(raw.order))) raw.order = existing.order;
  const nextSource = typeof source === 'string' ? source : current.source;
  const nextWin = typeof sourceWin32 === 'string' ? sourceWin32 : current.sourceWin32;
  const files = applyFileRules(raw, key, nextSource, nextWin);
  const meta = gate(raw);
  const was = platformNames(existing.file);
  const drop = [was.def, was.win32].filter((n) => n && n !== files.def && n !== files.win32);
  const kept = cases === null ? null : checkedCases(cases, meta);
  if (!dryRun) await writeFiles(key, meta, files, { cases: kept, drop });
  const stale = staleScriptRefs(await listWorkflows({ includeArchived: true }), key, meta);
  const warnings = stale.length ? [`saved pipelines reference a removed port: ${stale.join(', ')}`] : [];
  return { meta: { ...meta, origin: 'user' }, source: files.source, sourceWin32: files.sourceWin32, warnings };
}

export async function deleteScript(key) {
  requireUserScript(key, 'delete');
  return underKeyLock(key, () => deleteNow(key));
}

async function deleteNow(key) {
  const existing = requireUserScript(key, 'delete');
  const refs = (await listWorkflows({ includeArchived: true }))
    .filter((wf) => (wf.nodes || []).some((n) => n && n.kind === 'script' && n.key === key))
    .map((wf) => wf.name || wf.id);
  if (refs.length) {
    throw err(`script "${key}" is used by saved workflow(s): ${refs.join(', ')}`
      + '; delete or edit those first (archived rows count)', 'REFERENCED');
  }
  const dir = requireUserDir();
  const { def, win32 } = platformNames(existing.file);
  // Why: Meta first: a crash after it leaves stray files, never a script whose program is gone.
  await removeFile(join(dir, `${key}.meta.json`));
  await removeFile(join(dir, casesFileFor(key)));
  const minted = new Set(['node', 'python', 'shell'].map((rt) => sourceFileFor(key, rt))
    .concat(sourceFileFor(key, 'shell', { win32: true })));
  const named = new Set([def, win32, ...(isObj(existing.file) ? Object.values(existing.file) : [])]
    .filter((n) => typeof n === 'string' && n));
  for (const name of named) await (minted.has(name) ? removeFile : removeNamedFile)(join(dir, name));
  return { ok: true };
}

export async function duplicateScript(key, newKey, by) {
  const target = typeof newKey === 'string' ? newKey.trim() : '';
  if (!SCRIPT_KEY_RE.test(target)) throw err('script key must be alphanumeric (letters, digits, - or _)', 'BAD_REQUEST');
  assertKeyAllowed(target);
  const stamp = byStamp(by);
  const src = await readScript(key);
  if (!src) throw err(`script not found: ${key}`, 'NOT_FOUND');
  if (src.sourceTruncated) throw err(sourceTooBig(key), 'BAD_REQUEST');
  if (src.sourceUnreadable) throw err(sourceNotRead(key), 'BAD_REQUEST');
  const raw = { ...src.meta };
  for (const f of ['origin', 'scriptPath', 'scriptsDir', 'commandResolved', 'portSummary']) delete raw[f];
  raw.key = target;
  raw.createdBy = stamp;
  raw.updatedBy = stamp;
  const files = applyFileRules(raw, target, src.source, src.sourceWin32);
  const meta = gate(raw);
  const taken = new Set(src.cases.map((c) => c.id));
  const cases = [...src.cases, ...src.userCases.filter((c) => !taken.has(c.id))];
  await underKeyLock(target, async () => {
    assertKeyFree(target);
    await writeFiles(target, meta, files, { cases: cases.length ? cases : null });
  });
  return { meta: { ...meta, origin: 'user' }, source: files.source, sourceWin32: files.sourceWin32 };
}

export async function writeCases(key, rawCases) {
  return underKeyLock(key, async () => {
    const meta = SCRIPT_KEY_RE.test(String(key || '')) ? pick(registryNow(), key) : null;
    if (!meta) throw err(`script not found: ${key}`, 'NOT_FOUND');
    const cases = checkedCases(rawCases, meta);
    const dir = requireUserDir();
    await mkdir(dir, { recursive: true });
    await writeCasesFile(dir, key, cases);
    return { cases };
  });
}
