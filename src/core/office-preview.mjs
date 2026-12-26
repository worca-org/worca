import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findOnPath } from './actions/builtins.mjs';
import { scrubbedEnv } from './plugin-shim.mjs';
import { killTree } from './graph/script-runner.mjs';
import { worcaHome } from './projects.mjs';
import { isOfficePath, OFFICE_MAX_BYTES } from '../shared/artifact-kinds.mjs';

export const OFFICE_LIMITS = Object.freeze({
  maxBytes: OFFICE_MAX_BYTES, maxPdfBytes: 200 * 1024 * 1024, timeoutMs: 60_000, cacheEntries: 200, probeTtlMs: 60_000,
});

export class OfficePreviewError extends Error {
  constructor(code, message) { super(message); this.name = 'OfficePreviewError'; this.code = code; }
}
const fail = (code, message) => new OfficePreviewError(code, message);
export const NO_CONVERTER_TEXT = 'Install LibreOffice to preview Office files.';

const isRegularFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

export function findSoffice({ env = process.env, platform = process.platform, isFile = isRegularFile } = {}) {
  for (const name of ['soffice', 'libreoffice']) {
    const hit = findOnPath(name, { env, platform, exists: isFile });
    if (hit) return hit;
  }
  const standard = platform === 'darwin' ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
    : platform === 'win32' ? [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((d) => `${d}\\LibreOffice\\program\\soffice.exe`)
      : [];
  return standard.find((p) => isFile(p)) || null;
}

let probe = { key: null, at: 0, bin: null };
export function sofficeBin() {
  const key = String(process.env.PATH ?? process.env.Path ?? '');
  const now = Date.now();
  if (probe.key !== key || now - probe.at > OFFICE_LIMITS.probeTtlMs) probe = { key, at: now, bin: findSoffice() };
  return probe.bin;
}

const defaultCacheDir = () => join(worcaHome(), 'cache', 'office-pdf');
const extOf = (name) => { const b = String(name).split(/[\\/]/).pop() || ''; const d = b.lastIndexOf('.'); return d > 0 ? b.slice(d).toLowerCase() : ''; };
const sizeOf = async (p) => { try { const s = await stat(p); return s.isFile() ? s.size : null; } catch { return null; } };

const inflight = new Map();
// Why: soffice is heavy: several at once can use up the memory of a small server.
let queue = Promise.resolve();

export async function officePdf(buf, name, { bin = sofficeBin(), cacheDir = defaultCacheDir(), timeoutMs = OFFICE_LIMITS.timeoutMs } = {}) {
  if (!isOfficePath(name)) throw fail('NOT_OFFICE', 'Only Office documents convert to PDF.');
  if (buf.length > OFFICE_LIMITS.maxBytes) throw fail('TOO_LARGE', 'This document is too large to preview.');
  const hash = createHash('sha256').update(buf).digest('hex');
  const out = join(cacheDir, `${hash}.pdf`);
  const hit = await sizeOf(out);
  if (hit != null) {
    const now = new Date();
    await utimes(out, now, now).catch(() => {});
    return { path: out, size: hit, cached: true };
  }
  if (!bin) throw fail('NO_CONVERTER', NO_CONVERTER_TEXT);
  let job = inflight.get(hash);
  if (!job) {
    job = queue.catch(() => {}).then(() => convert(buf, extOf(name), { bin, out, cacheDir, timeoutMs }));
    queue = job;
    inflight.set(hash, job);
    job.then(() => inflight.delete(hash), () => inflight.delete(hash));
  }
  await job;
  const size = await sizeOf(out);
  if (size == null) throw fail('CONVERT_FAILED', 'LibreOffice could not convert this document.');
  return { path: out, size, cached: false };
}

async function convert(buf, ext, { bin, out, cacheDir, timeoutMs }) {
  await mkdir(cacheDir, { recursive: true });
  const work = await mkdtemp(join(cacheDir, 'job-'));
  try {
    const src = join(work, `in${ext}`);
    await writeFile(src, buf);
    // Why: With the default profile, a running desktop LibreOffice blocks the conversion.
    await runSoffice(bin, ['--headless', '--norestore', '--nologo', '--nodefault', '--nolockcheck',
      `-env:UserInstallation=${pathToFileURL(join(work, 'profile')).href}`, '--convert-to', 'pdf', '--outdir', work, src], { cwd: work, timeoutMs });
    const pdf = join(work, 'in.pdf');
    const size = await sizeOf(pdf);
    if (!size) throw fail('CONVERT_FAILED', 'LibreOffice could not convert this document.');
    if (size > OFFICE_LIMITS.maxPdfBytes) throw fail('TOO_LARGE', 'This document is too large to preview.');
    // Why: rename needs the same file system, and a copy instead would show a reader half a PDF.
    await rename(pdf, out);
    await prune(cacheDir);
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}

const running = new Set();
// Why: A detached soffice gets no Ctrl+C from the terminal: a hung one would outlive the server.
process.on('exit', () => { for (const c of running) killTree(c); });

function runSoffice(bin, args, { cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child = null;
    let timer = null;
    const end = (err) => {
      if (settled) return;
      settled = true; clearTimeout(timer); running.delete(child);
      if (err) reject(err); else resolve();
    };
    try {
      child = spawn(bin, args, { cwd, env: scrubbedEnv(), stdio: ['ignore', 'ignore', 'ignore'], detached: process.platform !== 'win32', windowsHide: true });
    } catch { end(fail('CONVERT_FAILED', 'LibreOffice could not be started.')); return; }
    running.add(child);
    timer = setTimeout(() => { killTree(child); end(fail('TIMEOUT', 'LibreOffice took too long to convert this document.')); }, timeoutMs);
    child.on('error', () => end(fail('CONVERT_FAILED', 'LibreOffice could not be started.')));
    child.on('close', (code) => end(code === 0 ? null : fail('CONVERT_FAILED', 'LibreOffice could not convert this document.')));
  });
}

async function prune(dir, keep = OFFICE_LIMITS.cacheEntries) {
  const pdfs = [];
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^[0-9a-f]{64}\.pdf$/.test(name)) continue;
    const s = await stat(join(dir, name)).catch(() => null);
    if (s) pdfs.push({ name, t: s.mtimeMs });
  }
  pdfs.sort((a, z) => z.t - a.t);
  for (const { name } of pdfs.slice(keep)) await rm(join(dir, name), { force: true }).catch(() => {});
}
