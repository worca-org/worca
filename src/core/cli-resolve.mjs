import { existsSync, statSync, accessSync, constants as FS, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';

export const GENERIC_CLI = Object.freeze({ id: 'generic', label: 'the CLI', envVar: null, candidates: [], allowNode: true });

const SHIM_EXTS = ['.cmd', '.bat', '.ps1'];
const TRIPLES = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' };

export function configuredClaudeBin() {
  return process.env.WORCA_CLAUDE_BIN || process.env.ORCH_CLAUDE_BIN || 'claude';
}

export function isNativeExe(p) {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size < 4096) return false;
    const fd = openSync(p, 'r');
    try {
      const head = Buffer.alloc(2);
      readSync(fd, head, 0, 2, 0);
      return head.toString('latin1') === 'MZ';
    } finally { closeSync(fd); }
  } catch { return false; }
}

function defaultReadFile(p) {
  const fd = openSync(p, 'r');
  try {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally { closeSync(fd); }
}

const _ov = { isNativeExe: null, readFile: null };
const _resolveCache = new Map();
export const _testing = {
  set({ isNativeExe: native = _ov.isNativeExe, readFile = _ov.readFile } = {}) {
    _ov.isNativeExe = native; _ov.readFile = readFile; _resolveCache.clear(); _readyCache.clear(); _explainCache.clear();
  },
  reset() { _ov.isNativeExe = null; _ov.readFile = null; _resolveCache.clear(); _readyCache.clear(); _explainCache.clear(); },
};

const lastMatch = (re, text) => { let m = null; for (const x of text.matchAll(re)) m = x; return m; };
const linePrefix = (text, idx) => text.slice(text.lastIndexOf('\n', idx - 1) + 1, idx);
const baseOf = (p) => String(p).split(/[\\/]/).pop().toLowerCase();

export function parseShim(text, ext) {
  const src = String(text ?? '').replace(/\r\n/g, '\n');
  if (String(ext).toLowerCase() === '.ps1') {
    const m = lastMatch(/"\$basedir\/([^"$]+)"\s+\$args/g, src);
    if (!m) return null;
    const target = m[1];
    if (/node(?:\$exe|\.exe)?"?\s*$/i.test(linePrefix(src, m.index))) return { kind: 'node', target };
    if (/\.exe$/i.test(target)) return { kind: 'exe', target };
    return { kind: 'other', prog: '' };
  }
  const m = lastMatch(/"%~?dp0%?\\([^"%]+)"[ \t]*%\*/g, src);
  if (!m) return null;
  const target = m[1];
  const pre = linePrefix(src, m.index);
  if (/"%_prog%"\s*$/i.test(pre)) {
    const prog = lastMatch(/SET\s+"?_prog=([^"\n]*)"?/gi, src)?.[1]?.trim() ?? '';
    return ['node', 'node.exe'].includes(baseOf(prog)) ? { kind: 'node', target } : { kind: 'other', prog };
  }
  if (/(?:\bnode(?:\.exe)?|"%~?dp0%?\\node\.exe")\s*$/i.test(pre)) return { kind: 'node', target };
  if (/\.(exe|com)$/i.test(target)) return { kind: 'exe', target };
  return { kind: 'other', prog: '' };
}

const targetPath = (shim, rel) => join(dirname(shim), ...rel.split(/[\\/]/));

function candidatePaths(shim, spec, arch) {
  const archs = [arch, arch === 'arm64' ? 'x64' : 'arm64'];
  const out = [];
  for (const segs of spec.candidates ?? []) {
    const templated = segs.some((s) => /\{(arch|triple)\}/.test(s));
    for (const a of templated ? archs : [arch]) {
      const p = join(dirname(shim), ...segs.map((s) => s.replaceAll('{arch}', a).replaceAll('{triple}', TRIPLES[a])));
      if (!out.includes(p)) out.push(p);
    }
  }
  return out;
}

const pathDirs = (pathEnv) => String(pathEnv).split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
const dirName = (d) => baseOf(String(d).replace(/[\\/]+$/, ''));

function probe(bin, spec, opts) {
  const pathEnv = opts.pathEnv ?? (process.env.PATH ?? '');
  const exists = opts.exists ?? existsSync;
  const native = opts.isNativeExe ?? _ov.isNativeExe ?? isNativeExe;
  const readFile = opts.readFile ?? _ov.readFile ?? defaultReadFile;
  const arch = opts.arch ?? process.arch;
  const ok = (p) => { try { return !!exists(p); } catch { return false; } };
  const isNative = (p) => { try { return !!native(p); } catch { return false; } };
  const name = String(bin ?? '').trim();
  const asIs = { bin, prefixArgs: [], source: 'as-is', note: null, shim: null };
  const out = { name, shims: [], exe: false, placeholder: null, firstCandidate: null, lastResort: false, resolved: asIs };
  if (/\.(exe|com)$/i.test(name)) { out.exe = true; out.resolved.source = 'exe'; return out; }
  const explicitPath = /[\\/]/.test(name);
  const shimExt = /\.(cmd|bat|ps1)$/i.test(name);
  const label = spec.label;
  const noteFor = (exe) => `using the npm-installed ${label} binary ${exe} ("${name}" on PATH is npm's .cmd shim, which Node cannot spawn directly)`;

  const fromShims = (shims) => {
    const shim = shims[0];
    let native1 = null;
    for (const s of shims) {
      const cands = candidatePaths(s, spec, arch);
      if (cands.length) out.firstCandidate ??= cands[0];
      let held = false;
      for (const c of cands) {
        if (!ok(c)) continue;
        held = true;
        if (isNative(c)) { native1 = c; break; }
        out.placeholder ??= c;
      }
      if (held) break;
    }
    if (native1) return { bin: native1, prefixArgs: [], source: 'npm', note: noteFor(native1), shim };
    let parsed = null;
    try { parsed = parseShim(readFile(shim), extname(shim)); } catch { parsed = null; }
    if (parsed?.kind === 'exe') {
      const t = targetPath(shim, parsed.target);
      if (ok(t)) {
        if (isNative(t)) return { bin: t, prefixArgs: [], source: 'shim-exe', note: noteFor(t), shim };
        out.placeholder ??= t;
      }
    } else if (parsed?.kind === 'node' && spec.allowNode !== false) {
      const t = targetPath(shim, parsed.target);
      if (ok(t)) {
        let node = join(dirname(shim), 'node.exe');
        if (!ok(node)) node = pathDirs(pathEnv).map((d) => join(d, 'node.exe')).find(ok) ?? (opts.execPath ?? process.execPath);
        return { bin: node, prefixArgs: [t], source: 'node', shim,
          note: `running ${label} as node ${t} ("${name}" on PATH is npm's .cmd shim, which Node cannot spawn directly)` };
      }
    }
    return null;
  };

  const dirs = explicitPath ? [null] : pathDirs(pathEnv);
  const lastResortDirs = (spec.lastResortDirs ?? []).map((d) => d.toLowerCase());
  let bareHit = null;
  let fallback = null;
  let winner = null;
  for (const dir of dirs) {
    const stem = dir === null ? name : join(dir, name);
    const lastResort = dir !== null && lastResortDirs.includes(dirName(dir));
    let found = null;
    if (!shimExt) {
      if (!explicitPath && !bareHit && ok(stem + '.com')) bareHit = stem + '.com';
      if (ok(stem + '.exe')) {
        bareHit ??= stem + '.exe';
        found = { file: stem + '.exe' };
      }
    }
    if (!found) {
      const shims = (shimExt ? [''] : SHIM_EXTS).map((ext) => stem + ext).filter(ok);
      out.shims.push(...shims);
      if (shims.length) found = fromShims(shims);
    }
    if (!found) continue;
    if (!lastResort) { winner = found; break; }
    fallback ??= found;
  }
  out.lastResort = !winner && !!fallback;
  winner ??= fallback;
  out.resolved.shim = out.shims[0] ?? null;
  if (!winner) return out;
  if (!winner.file) { out.resolved = { ...winner, shim: out.shims[0] }; return out; }
  out.exe = true;
  const byName = explicitPath || bareHit === winner.file;
  out.resolved = { bin: byName ? bin : winner.file, prefixArgs: [], source: 'exe', shim: null,
    note: byName ? null : `using ${winner.file} ("${name}" alone would start ${bareHit}, earlier on PATH)` };
  return out;
}

function stillThere(r) {
  try {
    if (/^[a-zA-Z]:[\\/]/.test(r.bin) && !existsSync(r.bin)) return false;
    return !(r.prefixArgs[0] && !existsSync(r.prefixArgs[0]));
  } catch { return false; }
}

export function resolveCliBin(bin, spec = GENERIC_CLI, opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') return { bin, prefixArgs: [], source: 'as-is', note: null, shim: null };
  const injected = Object.keys(opts).length > 0;
  const key = `${spec.id}\0${bin}\0${opts.pathEnv ?? process.env.PATH ?? ''}`;
  if (!injected && _resolveCache.has(key)) {
    const hit = _resolveCache.get(key);
    if (stillThere(hit)) return hit;
    _resolveCache.delete(key);
  }
  const { resolved, lastResort } = probe(bin, spec, opts);
  if (!injected && !lastResort && !['as-is', 'exe'].includes(resolved.source)) _resolveCache.set(key, resolved);
  return resolved;
}

export function resolveCliCommand(bin, args, spec = GENERIC_CLI, opts = {}) {
  const resolved = resolveCliBin(bin, spec, opts);
  return { file: resolved.bin, args: [...resolved.prefixArgs, ...(args ?? [])], resolved };
}

export function explainUnspawnableCli(bin, spec = GENERIC_CLI, opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') return null;
  if (Object.keys(opts).length === 0) {
    const key = `${spec?.id ?? ''}\0${bin}\0${process.env.PATH ?? ''}`;
    const hit = _explainCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < READY_TTL_MS) return hit.hint;
    const hint = explainNow(bin, spec, opts);
    if (_explainCache.size >= 256 && !_explainCache.has(key)) _explainCache.delete(_explainCache.keys().next().value);
    _explainCache.set(key, { hint, at: now });
    return hint;
  }
  return explainNow(bin, spec, opts);
}
const _explainCache = new Map();

function explainNow(bin, spec, opts) {
  let p;
  try { p = probe(bin, spec, opts); } catch { return null; }
  if (p.exe || !p.shims.length) return null;
  if (['npm', 'shim-exe', 'node'].includes(p.resolved.source)) return null;
  const base = `"${p.name}" resolves to a script shim (${p.shims[0]}), the npm install of ${spec.label}. ` +
    'Windows only launches a .exe by name and Node cannot run a .cmd/.bat shim without a shell. ';
  if (p.placeholder) {
    if (spec.placeholderHint) return base + spec.placeholderHint(p.placeholder);
    return base + `Worca would run the package's native binary instead, but ${p.placeholder} is still npm's placeholder; ` +
      `the package's install step did not run (--ignore-scripts / --omit=optional). Reinstall ${spec.label} without those flags, ` +
      `or set ${spec.envVar ?? 'the configured bin'} to the full path of its .exe.`;
  }
  return base + `No native binary was found next to it (${p.firstCandidate ?? 'and the shim does not name a node script or .exe'}). ` +
    (spec.noNativeHint ?? `Set ${spec.envVar ?? 'the configured bin'} to the full path of the program's .exe.`);
}

const hasSep = (s) => s.includes('/') || s.includes('\\');
const isAbs = (s) => /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('/') || s.startsWith('\\\\');

function findOnPath(name, pathEnv, exists, exts, sep) {
  for (const dir of String(pathEnv || '').split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (exists(p)) return p;
    }
  }
  return null;
}

export function cliNotInstalled(bin, spec, label) {
  const name = String(bin || '').trim();
  if (!name) return null;
  let r = null;
  try { r = cliReady(name, spec); } catch { return null; }
  if (!r || r.ready) return null;
  return r.hint || `${label} is not installed: ${name} was not found. Install it${spec && spec.envVar ? `, or set ${spec.envVar} to its path` : ''}.`;
}

export function cliReady(bin, spec = GENERIC_CLI, opts = {}) {
  const { memo = null, ...seams } = opts;
  const platform = seams.platform ?? process.platform;
  if (memo === true || (memo == null && Object.keys(seams).length === 0 && platform === 'win32')) {
    const key = `${spec?.id ?? ''}\0${String(bin ?? '').trim()}\0${seams.pathEnv ?? process.env.PATH ?? ''}\0${platform}`;
    const hit = _readyCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < READY_TTL_MS && (!hit.r.ready || readyStillThere(hit.r.bin, seams.exists))) return { ...hit.r };
    const r = cliReadyNow(bin, spec, seams);
    if (_readyCache.size >= 256 && !_readyCache.has(key)) _readyCache.delete(_readyCache.keys().next().value);
    _readyCache.set(key, { r: { ...r }, at: now });
    return r;
  }
  return cliReadyNow(bin, spec, seams);
}
const READY_TTL_MS = 10_000;
const _readyCache = new Map();
const readyStillThere = (b, exists = existsSync) => { try { return !(isAbs(b) && !exists(b)); } catch { return false; } };

function cliReadyNow(bin, spec, opts) {
  const platform = opts.platform ?? process.platform;
  const pathEnv = opts.pathEnv ?? (process.env.PATH ?? '');
  const exists = opts.exists ?? existsSync;
  const name = String(bin ?? '').trim();
  if (platform === 'win32') {
    const o = { ...opts, platform, pathEnv, exists };
    const hint = explainUnspawnableCli(name, spec, o);
    if (hint) return { ready: false, bin: name, hint };
    const r = resolveCliBin(name, spec, o);
    if (r.source !== 'as-is') return { ready: true, bin: r.bin, hint: null };
    if (hasSep(name) || isAbs(name)) return { ready: exists(name), bin: name, hint: null };
    const hit = findOnPath(name, pathEnv, exists, ['.exe', ''], ';');
    return { ready: !!hit, bin: hit || name, hint: null };
  }
  const executable = opts.executable ?? (opts.exists ? () => true : isExecutableFile);
  const usable = (p) => exists(p) && executable(p);
  if (hasSep(name)) return { ready: usable(name), bin: name, hint: null };
  const hit = findOnPath(name, pathEnv, usable, [''], ':');
  return { ready: !!hit, bin: hit || name, hint: null };
}

function isExecutableFile(p) {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, FS.X_OK);
    return true;
  } catch {
    return false;
  }
}
