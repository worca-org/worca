import { statSync, fstatSync, readdirSync, readSync, closeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { join, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ASK_DENY_RULES, askPathDenied, globMatcher, toPosix } from './deny-rules.mjs';
import { pathInside, realOnDisk, realOrNullSync as real } from '../fs-scope.mjs';
import { PEM_KEY_RE, redactAskText } from './redact.mjs';
import { openRegularFileSync } from '../regular-file.mjs';

export class AskFileError extends Error { constructor(message) { super(message); this.name = 'AskFileError'; } }

export const ASK_FILE_LIMITS = Object.freeze({
  readDefaultLines: 400, readMaxLines: 2000, readMaxBytes: 4 * 1024 * 1024, lineMaxChars: 2000,
  grepMaxMatches: 200, grepMaxFiles: 5000, grepFileMaxBytes: 1024 * 1024, grepTimeoutMs: 10_000, globMaxResults: 1000, walkMaxEntries: 20_000, patternMaxChars: 500,
});

function readHead(path, max, root) {
  const fd = openRegularFileSync(path, { root });
  try {
    const want = Math.min(max, fstatSync(fd).size);
    const buf = Buffer.alloc(want);
    const n = want ? readSync(fd, buf, 0, want, 0) : 0;
    return buf.subarray(0, n);
  } finally { closeSync(fd); }
}
const isBinary = (buf) => buf.subarray(0, 8192).includes(0);

export function createAskFileReader({ roots = [], home = homedir(), rules = ASK_DENY_RULES, limits = ASK_FILE_LIMITS, redact = redactAskText, signal = null,
  outsideText = "outside this chat's worktrees, attachments and memory", pinned = null } = {}) {
  const pins = Array.isArray(pinned) && pinned.length === roots.length ? pinned : roots.map(real);
  const rootReal = (i) => { const now = real(roots[i]); return now !== null && (pins[i] == null || now === pins[i]) ? now : null; };
  const rootReals = () => roots.map((_, i) => rootReal(i)).filter(Boolean);
  const rootOf = (p) => rootReals().find((r) => pathInside(r, p)) ?? '';
  const homes = [...new Set([home, realOnDisk(home)])];
  const denied = (p) => homes.reduce((hit, h) => hit || askPathDenied(p, { rules, home: h }), null);
  function check(raw, tool) {
    const want = typeof raw === 'string' ? raw.trim() : '';
    if (!want) throw new AskFileError(`${tool}: path is required`);
    if (!isAbsolute(want)) throw new AskFileError(`${tool}: path must be absolute — use the path list_worktrees or open_worktree returned`);
    const abs = resolve(want);
    const rp = real(abs);
    if (!rp) throw new AskFileError(`${tool}: ${abs} does not exist`);
    if (!rootReals().some((r) => pathInside(r, rp))) throw new AskFileError(`${tool}: ${abs} is ${outsideText}`);
    const rule = denied(abs) || denied(rp);
    if (rule) throw new AskFileError(`${tool}: ${abs} is protected (${rule})`);
    return rp;
  }
  function defaultBase(tool) {
    const wt = roots.length ? rootReal(0) : null;
    if (!wt) throw new AskFileError(`${tool}: this chat has no worktree yet — call open_worktree first, or pass a path`);
    return wt;
  }
  function* walk(base, seen = { n: 0, capped: false }) {
    const st = statSync(base);
    if (st.isFile()) { yield base; return; }
    const stack = [base];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      if ((seen.n += entries.length) > limits.walkMaxEntries) { seen.capped = true; return; }
      entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
      const files = [];
      for (const e of entries) {
        if (e.isSymbolicLink() || e.name === '.git') continue;
        const p = join(dir, e.name);
        if (denied(p)) continue;
        if (e.isDirectory()) stack.push(p);
        else if (e.isFile()) files.unshift(p);
      }
      yield* files;
    }
  }
  function readText(p, max, root) {
    let buf;
    try { buf = readHead(p, max, root); } catch { return null; }
    return isBinary(buf) ? null : buf.toString('utf8');
  }
  function shownLines(text) {
    const own = text.replace(PEM_KEY_RE, (all, end) => (end ? all.replace(/[^\n]+/g, '<redacted>') : all));
    const shown = redact(own).split('\n');
    const lines = own.split('\n');
    return shown.length === lines.length ? shown : lines.map((l) => redact(l));
  }
  function readFile({ path, offset, limit } = {}) {
    const p = check(path, 'read_file');
    const st = statSync(p);
    if (st.isDirectory()) throw new AskFileError(`read_file: ${path} is a folder — use glob to list it`);
    if (!st.isFile()) throw new AskFileError(`read_file: ${path} is not a regular file`);
    const text = readText(p, limits.readMaxBytes, rootOf(p));
    if (text === null) throw new AskFileError(`read_file: ${path} is a binary file`);
    const lines = shownLines(text.replace(/\n$/, ''));
    const start = Math.max(1, Number.isInteger(offset) ? offset : 1);
    const count = Math.min(limits.readMaxLines, Math.max(1, Number.isInteger(limit) ? limit : limits.readDefaultLines));
    const slice = lines.slice(start - 1, start - 1 + count);
    const end = start - 1 + slice.length;
    const body = slice.map((l, i) => `${String(start + i).padStart(6)}\t${l.length > limits.lineMaxChars ? `${l.slice(0, limits.lineMaxChars)}…` : l}`).join('\n');
    const cut = st.size > limits.readMaxBytes;
    return { path: p, offset: start, lines: slice.length, totalLines: lines.length, nextOffset: end < lines.length ? end + 1 : null, text: body,
      ...(cut ? { truncated: true, note: `the file is ${st.size} bytes; only its first ${limits.readMaxBytes} bytes were read (its last line may be cut)` } : {}) };
  }
  function readMedia({ path, maxBytes } = {}) {
    const p = check(path, 'read_file');
    const st = statSync(p);
    if (!st.isFile()) throw new AskFileError(`read_file: ${path} is not a regular file`);
    const root = rootOf(p);
    return { path: p, bytes: st.size, read: () => (st.size <= maxBytes ? readHead(p, st.size, root) : null) };
  }
  function regexOf(pattern, tool) {
    const pat = typeof pattern === 'string' ? pattern : '';
    if (!pat) throw new AskFileError(`${tool}: pattern is required`);
    if (pat.length > limits.patternMaxChars) throw new AskFileError(`${tool}: pattern is longer than ${limits.patternMaxChars} characters`);
    return pat;
  }
  function globFilter(base, pattern) {
    if (isAbsolute(pattern)) throw new AskFileError('glob: pattern is relative to path — pass the folder as path');
    const re = globMatcher(`${toPosix(base).replace(/\/+$/, '')}/${toPosix(pattern)}`);
    return (p) => re.test(toPosix(p));
  }
  function grepRaw({ pattern, path, glob } = {}) {
    let re;
    try { re = new RegExp(regexOf(pattern, 'grep')); } catch (err) { if (err instanceof AskFileError) throw err; throw new AskFileError(`grep: invalid regular expression: ${err.message}`); }
    const base = path ? check(path, 'grep') : defaultBase('grep');
    const keep = glob ? globFilter(statSync(base).isFile() ? join(base, '..') : base, String(glob)) : null;
    const root = rootOf(base);
    const matches = [];
    let files = 0;
    let truncated = false;
    const seen = { n: 0, capped: false };
    for (const f of walk(base, seen)) {
      if (keep && !keep(f)) continue;
      if (++files > limits.grepMaxFiles) { truncated = true; break; }
      const text = readText(f, limits.grepFileMaxBytes, root);
      if (text === null) continue;
      const lines = text.split('\n');
      let shown = null;
      for (let i = 0; i < lines.length; i += 1) {
        if (!re.test(lines[i])) continue;
        shown ??= shownLines(text);
        matches.push({ path: f, line: i + 1, text: shown[i].slice(0, limits.lineMaxChars) });
        if (matches.length >= limits.grepMaxMatches) { truncated = true; break; }
      }
      if (truncated) break;
    }
    return { matches, truncated: truncated || seen.capped };
  }
  function grep(input = {}) {
    return new Promise((done, fail) => {
      if (signal && signal.aborted) { fail(new AskFileError('grep: the turn ended')); return; }
      const worker = new Worker(new URL('./grep-worker.mjs', import.meta.url), { workerData: { roots, pinned: pins, home, rules, limits, outsideText, input } });
      let settled = false;
      const onAbort = () => finish(fail, new AskFileError('grep: the turn ended'));
      const finish = (fn, v) => {
        if (settled) return;
        settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); worker.terminate().catch(() => {}); fn(v);
      };
      const timer = setTimeout(() => finish(fail, new AskFileError(`grep: the search ran longer than ${Math.round(limits.grepTimeoutMs / 1000)} s and was stopped — use a simpler pattern, or narrow path or glob`)), limits.grepTimeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.once('message', (m) => {
        if (m && m.error) finish(fail, m.error.name === 'AskFileError' ? new AskFileError(m.error.message) : new Error(m.error.message));
        else finish(done, { matches: m.matches.map((x) => ({ ...x, text: redact(x.text) })), truncated: m.truncated });
      });
      worker.once('error', (err) => finish(fail, err));
      worker.once('exit', (code) => finish(fail, new Error(`grep: the search worker exited (${code})`)));
    });
  }
  function glob({ pattern, path } = {}) {
    const pat = regexOf(typeof pattern === 'string' ? pattern.trim() : '', 'glob');
    const base = path ? check(path, 'glob') : defaultBase('glob');
    const keep = globFilter(base, pat);
    const paths = [];
    let truncated = false;
    const seen = { n: 0, capped: false };
    for (const f of walk(base, seen)) {
      if (!keep(f)) continue;
      paths.push(f);
      if (paths.length >= limits.globMaxResults) { truncated = true; break; }
    }
    return { paths, truncated: truncated || seen.capped };
  }
  return { readFile, readMedia, grep, grepRaw, glob };
}
