import { execFile } from 'node:child_process';
import { statSync, existsSync } from 'node:fs';
import { readdir, lstat, realpath, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { INTERACTIVE_TIMEOUT_MS } from '../git-sync.mjs';
import { guardedGitEnv } from '../git-guard.mjs';
import { stripHostCredentials } from '../host-credentials.mjs';
import { agentIdentity } from '../agent-user.mjs';
import { copyRegularFile, openRegularFile, readAtMost } from '../regular-file.mjs';

const FILE_CAP = 200_000;

export const INSTRUCTION_CANDIDATES = Object.freeze([
  'CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md',
  'AGENTS.md', 'AGENTS.override.md',
  '.github/copilot-instructions.md', 'GEMINI.md', 'QWEN.md', '.goosehints',
]);

export const HEAVY_DIRS = Object.freeze([
  'node_modules', 'dist', 'build', 'out', 'target', '.venv', 'venv',
  '__pycache__', '.next', 'coverage',
]);

export const MANIFESTS = Object.freeze([
  'package.json', 'pyproject.toml', 'Makefile', 'makefile',
  'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'pnpm-workspace.yaml',
]);

const TEXT_CANDIDATES = Object.freeze(['CLAUDE.md', 'AGENTS.md', '.github/copilot-instructions.md']);
export const TEXT_READ_CAP = 256 * 1024;
export const MANIFEST_READ_CAP = 1024 * 1024;

const RULE_DIRS = Object.freeze(['.claude/rules', '.github/instructions', '.cursor/rules']);
const RULE_WALK_CAP = 2000;
const RULE_DEPTH = 8;

async function gitOut(dir, args, deadline, { input, maxBuffer = 64 * 1024 * 1024, indexFile = null } = {}) {
  let env;
  try {
    env = await guardedGitEnv(dir, { env: stripHostCredentials(process.env), timeout: Math.max(1, deadline - Date.now()) });
    if (indexFile) env = { ...env, GIT_INDEX_FILE: indexFile };
  } catch (e) {
    if (Date.now() >= deadline) return { ok: false, out: '', timedOut: true, refused: null };
    return { ok: false, out: '', timedOut: false, refused: e?.code === 'ENOENT' ? null : e?.message || String(e) };
  }
  return new Promise((done) => {
    const child = execFile('git', ['-C', dir, ...args], {
      env, timeout: Math.max(1, deadline - Date.now()), maxBuffer, encoding: 'utf8', windowsHide: true,
    }, (err, out, stderr) => {
      if (!err) return done({ ok: true, out, timedOut: false, code: 0 });
      done({ ok: false, out: '', timedOut: err.killed === true || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT',
        code: typeof err.code === 'number' ? err.code : null, stderr: String(stderr || '').trim() });
    });
    // Why: git can exit before it reads its input: an EPIPE with no listener would end the server.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

async function headOf(dir, deadline, gitOpts) {
  const top = await gitOut(dir, ['rev-parse', '--show-toplevel'], deadline, gitOpts);
  if (!top.ok) return { ok: false, headSha: null, timedOut: top.timedOut, refused: top.refused ?? null };
  const head = await gitOut(dir, ['rev-parse', '--verify', '-q', 'HEAD'], deadline, gitOpts);
  return { ok: true, headSha: head.ok ? head.out.trim() || null : null, timedOut: head.timedOut, refused: null };
}

async function committedIndex(dir, headSha, exclude, deadline) {
  let tmp;
  try { tmp = await mkdtemp(join(tmpdir(), 'worca-readiness-index-')); } catch (e) {
    return { failed: { timedOut: false, error: `no temporary index: ${e?.message || e}` } };
  }
  const indexFile = join(tmp, 'index');
  const cleanup = () => rm(tmp, { recursive: true, force: true }).catch(() => {});
  const fail = async (r, step) => {
    await cleanup();
    return { failed: { timedOut: !!r.timedOut, error: r.timedOut ? null : r.refused || `git ${step} failed in a temporary index${r.stderr ? `: ${r.stderr}` : ''}` } };
  };
  const opts = { indexFile, maxBuffer: 4 * 1024 * 1024 };
  const noSplit = ['-c', 'core.splitIndex=false'];
  const at = await gitOut(dir, ['rev-parse', '--git-path', 'index'], deadline);
  if (!at.ok) return fail(at, 'rev-parse');
  let copied = false;
  try { await copyRegularFile(resolve(dir, at.out.trim()), indexFile, { keepTime: true }); copied = true; } catch {}
  if (!copied && headSha) {
    const rt = await gitOut(dir, [...noSplit, 'read-tree', headSha], deadline, opts);
    if (!rt.ok) return fail(rt, 'read-tree');
  }
  const paths = [...new Set(exclude.filter((p) => typeof p === 'string' && p).map((p) => p.replace(/^:\(exclude\)/, '')))];
  let addable = paths;
  if (paths.length) {
    const rmc = await gitOut(dir, [...noSplit, 'rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', ...paths], deadline, opts);
    if (!rmc.ok) return fail(rmc, 'rm --cached');
    const ci = await gitOut(dir, ['-c', 'core.quotePath=false', 'check-ignore', '--', ...paths], deadline, opts);
    if (ci.timedOut) return fail(ci, 'check-ignore');
    if (ci.ok) {
      const ignored = new Set(ci.out.split('\n').map((l) => l.trim()).filter(Boolean));
      addable = paths.filter((p) => !ignored.has(p));
    }
  }
  const add = await gitOut(dir, addable.length ? [...noSplit, 'add', '-A', '--', '.', ...addable.map((p) => `:(exclude)${p}`)]
    : [...noSplit, 'add', '-A'], deadline, opts);
  if (!add.ok) return fail(add, 'add');
  return { indexFile, cleanup };
}

export async function collectFacts(dir, { now = Date.now(), timeoutMs = INTERACTIVE_TIMEOUT_MS, folder = false, committed = null } = {}) {
  const deadline = now + timeoutMs;
  const f = {
    dir, isRepo: false, headSha: null, tracked: null, trackedSet: null,
    truncated: false, instructionStatus: {}, sizes: {}, manifests: {}, texts: {},
    heavyIgnored: {}, heavyPresent: [], timedOut: false, error: null, folder, listed: null,
  };
  if (folder) {
    await readFiles(dir, f);
    f.listed = [...INSTRUCTION_CANDIDATES.filter((c) => f.sizes[c] !== undefined), ...await walkRuleDirs(dir)];
    return f;
  }
  let idx = null;
  try {
    const head = await headOf(dir, deadline);
    if (head.refused) { f.error = head.refused; return f; }
    if (!head.ok) { f.timedOut = head.timedOut; return f; }
    f.isRepo = true;
    f.headSha = head.headSha;
    f.timedOut = head.timedOut;

    if (committed) {
      idx = await committedIndex(dir, f.headSha, Array.isArray(committed.exclude) ? committed.exclude : [], deadline);
      if (idx.failed) {
        if (idx.failed.timedOut) f.timedOut = true; else f.error = idx.failed.error;
        idx = null;
        return f;
      }
    }
    const g = idx ? { indexFile: idx.indexFile } : {};

    const ls = await gitOut(dir, ['ls-files', '-z'], deadline, g);
    if (ls.ok) {
      const entries = ls.out.split('\0').filter(Boolean);
      if (entries.length > FILE_CAP) { f.truncated = true; f.tracked = entries.slice(0, FILE_CAP); }
      else f.tracked = entries;
      f.trackedSet = new Set(f.tracked);
    } else { f.timedOut = f.timedOut || ls.timedOut; }

    const st = await gitOut(dir, ['status', '--porcelain', '-z', '--', ...INSTRUCTION_CANDIDATES], deadline, g);
    if (!st.ok) f.timedOut = f.timedOut || st.timedOut;
    for (const rec of (st.ok ? st.out : '').split('\0')) {
      if (rec.length < 4) continue;
      if (idx && rec[1] === ' ') continue;
      f.instructionStatus[rec.slice(3)] = rec.slice(0, 2);
    }

    await readFiles(dir, f, f.trackedSet);

    for (const d of HEAVY_DIRS) if (existsSync(join(dir, d))) f.heavyPresent.push(d);
    if (f.heavyPresent.length) {
      const ci = await gitOut(dir, ['check-ignore', '-z', '--stdin'], deadline, { ...g, input: f.heavyPresent.join('\0') + '\0' });
      if (!ci.ok) f.timedOut = f.timedOut || ci.timedOut;
      const ignored = new Set((ci.ok ? ci.out : '').split('\0').filter(Boolean));
      for (const d of f.heavyPresent) f.heavyIgnored[d] = ignored.has(d);
    }
  } catch (e) {
    f.error = e?.message || String(e);
  } finally {
    await idx?.cleanup();
  }

  if (Date.now() >= deadline) f.timedOut = true;
  return f;
}

export function fingerprintOf(facts) {
  const status = Object.entries(facts?.instructionStatus || {})
    .map(([path, code]) => `${code}${path}`)
    .sort();
  return createHash('sha1')
    .update(`${facts?.headSha || ''}\n${status.join('\n')}`)
    .digest('hex');
}

export async function quickFingerprint(dir, { timeoutMs = INTERACTIVE_TIMEOUT_MS, folder = false } = {}) {
  if (folder) {
    const files = [...INSTRUCTION_CANDIDATES, ...MANIFESTS, ...await walkRuleDirs(dir)];
    const parts = files.map((c) => { try { const st = statSync(join(dir, c)); return `${c}:${st.size}:${st.mtimeMs}`; } catch { return ''; } });
    return createHash('sha1').update(`folder\n${parts.join('\n')}`).digest('hex');
  }
  const facts = { headSha: null, instructionStatus: {} };
  const deadline = Date.now() + timeoutMs;
  const small = { maxBuffer: 4 * 1024 * 1024 };
  const head = await headOf(dir, deadline, small);
  if (head.ok) {
    facts.headSha = head.headSha;
    const st = await gitOut(dir, ['status', '--porcelain', '-z', '--', ...INSTRUCTION_CANDIDATES], deadline, small);
    for (const rec of (st.ok ? st.out : '').split('\0')) {
      if (rec.length < 4) continue;
      facts.instructionStatus[rec.slice(3)] = rec.slice(0, 2);
    }
  }
  return fingerprintOf(facts);
}

export function presentFiles(facts) {
  if (facts?.trackedSet) return facts.trackedSet;
  return facts?.listed ? new Set(facts.listed) : null;
}

async function readFiles(dir, f, tracked = null) {
  const keep = (p) => !tracked || tracked.has(p);
  const root = agentIdentity() ? await realpath(dir).catch(() => '') : null;
  for (const c of INSTRUCTION_CANDIDATES) {
    try { const p = join(dir, c); if (existsSync(p)) f.sizes[c] = statSync(p).size; } catch {}
  }
  for (const m of MANIFESTS) {
    if (!keep(m)) continue;
    const text = await readCapped(join(dir, m), MANIFEST_READ_CAP, root);
    if (text !== null) f.manifests[m] = text;
  }
  for (const t of TEXT_CANDIDATES) {
    if (!keep(t)) continue;
    const text = await readCapped(join(dir, t), TEXT_READ_CAP, root);
    if (text !== null) f.texts[t] = text;
  }
}

async function readCapped(path, cap, root) {
  let fh;
  try {
    fh = await openRegularFile(path, { follow: true, root });
    return (await readAtMost(fh, Math.min((await fh.stat()).size, cap))).toString('utf8');
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function walkRuleDirs(dir) {
  const out = [];
  let seen = 0;
  const walk = async (rel, depth) => {
    if (depth > RULE_DEPTH || seen >= RULE_WALK_CAP) return;
    let entries;
    try { entries = await readdir(join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > RULE_WALK_CAP) return;
      if (e.isSymbolicLink()) continue;
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile()) out.push(p);
    }
  };
  for (const d of RULE_DIRS) {
    try {
      if ((await lstat(join(dir, d.split('/')[0]))).isSymbolicLink() || (await lstat(join(dir, d))).isSymbolicLink()) continue;
    } catch { continue; }
    await walk(d, 1);
  }
  return out.sort();
}
