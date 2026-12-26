import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkWebUrl, guardedLookup, httpsTransport, parseContentType, WebAccessError } from '../src/core/ask/web-fetch.mjs';
import { readBodyCapped } from '../src/core/http-body.mjs';
import { htmlToText } from '../src/core/ask/html-text.mjs';
import { credentialReason } from '../src/core/ask/show-files.mjs';
import { ANY_HOST } from '../src/core/web-allowlist.mjs';
import { isWithin } from '../src/core/fs-scope.mjs';
import { loadKitTool, promoPaths, readSetup, writeJson } from './promo-common.mjs';

export const MAX_REFS = 5;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const FETCH_MS = 60_000;
const MAX_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const CARRIES_DATA = /query string longer|path longer|looks like it carries encoded data/;
export const PRESIGNED_REFUSAL = 'this link carries a long token; download the file and attach it instead';

function checkRefUrl(raw, opts) {
  try { return checkWebUrl(raw, [ANY_HOST], opts); } catch (e) {
    if (e instanceof WebAccessError && CARRIES_DATA.test(e.message)) throw new WebAccessError(PRESIGNED_REFUSAL);
    throw e;
  }
}

function refusalLine(e, given) {
  if (e instanceof WebAccessError || !/^https:\/\//i.test(given)) return String(e?.message || e);
  let host = 'the host';
  try { host = new URL(given).hostname; } catch {}
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `${host} did not answer within ${FETCH_MS / 1000} s`;
  if (typeof e?.code === 'string' && /^E[A-Z_]+$/.test(e.code)) return `${host} could not be reached (${e.code})`;
  return String(e?.message || e);
}
const VIDEO_SITE = /^(?:www\.|m\.|player\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com)$/i;
const BY_MIME = Object.freeze({
  'application/pdf': ['pdf', '.pdf'], 'image/png': ['image', '.png'], 'image/jpeg': ['image', '.jpg'],
  'image/gif': ['image', '.gif'], 'image/webp': ['image', '.webp'], 'image/svg+xml': ['image', '.svg'],
  'text/markdown': ['text', '.md'], 'text/x-markdown': ['text', '.md'], 'text/plain': ['text', '.txt'],
  'video/mp4': ['video', '.mp4'], 'video/webm': ['video', '.webm'],
});
const BY_EXT = Object.freeze({
  '.pdf': 'pdf', '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.svg': 'image',
  '.md': 'text', '.markdown': 'text', '.txt': 'text', '.mp4': 'video', '.webm': 'video',
});

export function sniffKind(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const head = b.subarray(0, 16);
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return 'image';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image';
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'image';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image';
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') return 'video';
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'video';
  return b.subarray(0, 8192).includes(0) ? null : 'text';
}

function kindFor(ext, buf) {
  const want = BY_EXT[String(ext).toLowerCase()];
  if (!want) return null;
  const got = sniffKind(buf);
  if (want === 'text' || ext.toLowerCase() === '.svg') return got === 'text' ? want : null;
  return got === want ? want : null;
}

const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'ref';

export function referenceLines(text) {
  return String(text || '').split(/\r?\n|,(?=\s*(?:https?:|~\/|\/|extras\/))/).map((s) => s.trim()).filter(Boolean).slice(0, MAX_REFS);
}

export function resolveLocal(given, { pipelineDir, cwd, home = homedir() }) {
  const s = String(given).trim();
  const net = /^(?:[\\/]{2}|\/net\/)/;
  if (net.test(s)) return { error: 'a network path is never read' };
  const tries = [];
  if (!/[\\/]/.test(s)) tries.push(join(pipelineDir, 'extras', s));
  if (s.startsWith('extras/') && !s.split('/').includes('..')) tries.push(join(pipelineDir, ...s.split('/')));
  if (s.startsWith('~/')) tries.push(join(home, s.slice(2)));
  else if (isAbsolute(s)) tries.push(s);
  else tries.push(resolve(cwd, s));
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const roots = [real(pipelineDir), real(cwd)];
  const homeReal = real(home);
  for (const p of tries) {
    if (net.test(p)) return { error: 'a network path is never read' };
    let target;
    try { if (!statSync(p).isFile()) continue; target = realpathSync(p); } catch { continue; }
    if (net.test(target)) return { error: 'a network path is never read' };
    if (extname(target).toLowerCase() !== extname(p).toLowerCase()) return { error: 'a link to a file of another type is never read' };
    const inRun = roots.some((r) => isWithin(target, r));
    const inHome = isWithin(target, homeReal) && target !== homeReal;
    const underHome = inHome ? relative(homeReal, target) : null;
    if (!inRun && inHome && underHome.split(/[\\/]/).some((seg) => seg.startsWith('.'))) {
      return { error: 'a file in a hidden folder of the home (such as ~/.ssh or ~/.aws) is never read' };
    }
    const root = roots.find((r) => target !== r && isWithin(target, r));
    const rel = root ? relative(root, target) : inHome ? underHome : target.replace(/^[\\/]+/, '');
    const cred = credentialReason(rel.split(sep).join('/'));
    if (cred) return { error: `a credential file is never read (it ${cred})` };
    return { path: target };
  }
  return { error: 'no such file (attach it on New run, or give its full path)' };
}

export async function fetchRef(raw, { transport = httpsTransport, lookup = guardedLookup, signal = null, maxBytes = MAX_FILE_BYTES } = {}) {
  const deadline = AbortSignal.timeout(FETCH_MS);
  const sig = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let url = checkRefUrl(raw);
  for (let hop = 0; ; hop += 1) {
    const res = await transport({ url, signal: sig, lookup, headers: { 'user-agent': 'worca-promo-brand/1', accept: '*/*', 'accept-encoding': 'gzip, deflate, br' } });
    if (REDIRECTS.has(res.status)) {
      res.destroy?.();
      if (hop >= MAX_REDIRECTS) throw new WebAccessError(`more than ${MAX_REDIRECTS} redirects`);
      const loc = res.headers?.location;
      if (!loc) throw new WebAccessError(`HTTP ${res.status} without a Location header`);
      let next; try { next = new URL(String(loc), url); } catch { throw new WebAccessError('redirect to an invalid URL'); }
      url = checkRefUrl(next.href, { redirect: true });
      continue;
    }
    if (res.status < 200 || res.status >= 300) { res.destroy?.(); throw new WebAccessError(`HTTP ${res.status} from ${url.hostname}`); }
    const { mime } = parseContentType(res.headers?.['content-type']);
    const page = mime === 'text/html' || mime === 'application/xhtml+xml';
    const cap = page ? MAX_PAGE_BYTES : maxBytes;
    const declared = Number(res.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > cap) { res.destroy?.(); throw new WebAccessError(`larger than ${Math.round(cap / 1048576)} MB`); }
    const { buf, truncated } = await readBodyCapped(res.body, cap, { truncate: true });
    res.destroy?.();
    if (truncated && !page) throw new WebAccessError(`larger than ${Math.round(cap / 1048576)} MB`);
    return { finalUrl: url.href, mime, buf, truncated };
  }
}

function videoSeconds(ffmpeg, file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8', timeout: 30_000 });
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(r.stderr || ''));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

async function videoSheets(file, outDir, stem, { ffmpeg, chrome, contactSheet }) {
  if (!ffmpeg || !chrome) return { sheets: [], note: 'no contact sheets: ffmpeg or Chrome is not installed here' };
  const dur = videoSeconds(ffmpeg, file);
  const work = mkdtempSync(join(tmpdir(), 'promo-brand-'));
  try {
    const grab = (t, name) => {
      const out = join(work, name);
      spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', out], { timeout: 20_000 });
      return out;
    };
    const opening = Array.from({ length: 12 }, (_, i) => i * 0.25).filter((t) => dur === null || t < dur)
      .map((t, i) => grab(t, `f${String(i).padStart(3, '0')}_${t.toFixed(2).padStart(7, '0')}.jpg`));
    const across = dur ? Array.from({ length: 12 }, (_, i) => (dur * (i + 0.5)) / 12) : [];
    const overview = across.map((t, i) => grab(t, `f${100 + i}_${t.toFixed(2).padStart(7, '0')}.jpg`));
    const have = (list) => list.filter((p) => { try { return statSync(p).size > 0; } catch { return false; } });
    const sheets = [];
    for (const [list, suffix] of [[have(opening), 'opening'], [have(overview), 'overview']]) {
      if (!list.length) continue;
      const out = join(outDir, `${stem}-${suffix}.jpg`);
      await contactSheet({ images: list, out, cols: 4, thumb: 480, chrome });
      sheets.push(out);
    }
    return { sheets, note: sheets.length ? null : 'ffmpeg read no frames from it' };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export default async function promoBrandFetch(api, deps = {}) {
  const pipelineDir = api.ctx?.pipelineDir || api.ctx?.cwd || process.cwd();
  const paths = promoPaths(pipelineDir);
  const setup = readSetup(pipelineDir, { answersPath: api.inputs?.answers?.path || null });
  const doc = { version: 1, mode: setup.brand, notes: setup.brandNotes, refs: [], problems: [] };
  const lines = setup.brand === 'guide' ? referenceLines(setup.brandReference) : [];
  if (lines.length) {
    rmSync(paths.brandDir, { recursive: true, force: true });
    mkdirSync(paths.brandDir, { recursive: true });
  }
  let tools = deps.tools || null;
  const toolsOnce = async () => {
    if (tools) return tools;
    const find = await loadKitTool('find-tools');
    const { contactSheet } = await loadKitTool('sheet');
    let chrome = null; let ffmpeg = null;
    try { chrome = find.findChrome(); } catch {}
    try { ffmpeg = find.findFfmpeg(); } catch {}
    tools = { chrome, ffmpeg, contactSheet };
    return tools;
  };
  const rel = (p) => relative(pipelineDir, p).split(sep).join('/');
  for (const [i, given] of lines.entries()) {
    const n = i + 1;
    const ref = { given, kind: null, file: null, bytes: 0, sheets: [], title: null, note: null, error: null };
    doc.refs.push(ref);
    try {
      if (/^http:\/\//i.test(given)) throw new Error('only https links are fetched');
      if (/^https:\/\//i.test(given)) {
        const host = new URL(given).hostname.replace(/^\[|\]$/g, '');
        const site = VIDEO_SITE.test(host);
        const got = await fetchRef(given, { transport: deps.transport, lookup: deps.lookup, maxBytes: site ? MAX_PAGE_BYTES : MAX_FILE_BYTES });
        if (site || got.mime === 'text/html' || got.mime === 'application/xhtml+xml') {
          const conv = await htmlToText(got.buf.toString('utf8'), got.finalUrl, { maxChars: 100_000 });
          const file = join(paths.brandDir, `ref-${n}-page.txt`);
          writeFileSync(file, `Source: ${got.finalUrl}\nTitle: ${conv.title || ''}\n\n${conv.text}\n`);
          Object.assign(ref, { kind: site ? 'video-link' : 'page', file: rel(file), bytes: got.buf.length, title: conv.title || null,
            note: site ? 'a video-site link: kept as a link, only its page text was read' : null });
          continue;
        }
        let [kind, ext] = BY_MIME[got.mime] || [null, null];
        if (!kind && (!got.mime || got.mime === 'application/octet-stream')) {
          const e = extname(new URL(got.finalUrl).pathname).toLowerCase();
          if (BY_EXT[e]) [kind, ext] = [BY_EXT[e], e === '.jpeg' ? '.jpg' : e === '.markdown' ? '.md' : e];
        }
        const sniffed = sniffKind(got.buf);
        if (!kind || (kind !== 'text' && ext !== '.svg' && sniffed !== kind) || ((kind === 'text' || ext === '.svg') && sniffed !== 'text')) {
          throw new Error(`not a guide or reference file (${got.mime || 'unknown type'})`);
        }
        const file = join(paths.brandDir, `ref-${n}-${safeName(basename(new URL(got.finalUrl).pathname, extname(new URL(got.finalUrl).pathname)))}${ext}`);
        writeFileSync(file, got.buf);
        Object.assign(ref, { kind, file: rel(file), bytes: got.buf.length });
      } else {
        const loc = resolveLocal(given, { pipelineDir, cwd: api.ctx?.cwd || pipelineDir });
        if (loc.error) throw new Error(loc.error);
        const size = statSync(loc.path).size;
        if (size > MAX_FILE_BYTES) throw new Error(`larger than ${MAX_FILE_BYTES / 1048576} MB`);
        const ext = extname(loc.path).toLowerCase();
        const head = Buffer.alloc(8192);
        const fd = openSync(loc.path, 'r');
        let got = 0;
        try { got = readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
        const kind = kindFor(ext, head.subarray(0, got));
        if (!kind) throw new Error('not a guide or reference file (PDF, image, markdown, text, mp4 or webm)');
        const file = join(paths.brandDir, `ref-${n}-${safeName(basename(loc.path, ext))}${ext === '.jpeg' ? '.jpg' : ext === '.markdown' ? '.md' : ext}`);
        copyFileSync(loc.path, file);
        Object.assign(ref, { kind, file: rel(file), bytes: size });
      }
      if (ref.kind === 'video') {
        try {
          const t = await toolsOnce();
          const v = await videoSheets(join(pipelineDir, ...ref.file.split('/')), paths.brandDir, `ref-${n}`, t);
          ref.sheets = v.sheets.map(rel);
          ref.note = v.note;
        } catch (e) {
          ref.note = `no contact sheets: ${String(e?.message || e).slice(0, 200)}`;
        }
      }
    } catch (e) {
      ref.error = refusalLine(e, given).slice(0, 300);
      doc.problems.push(`${given.slice(0, 120)}: ${ref.error}`);
    }
  }
  writeJson(api.outputs.refs.path, doc);
  const ok = doc.refs.filter((r) => !r.error).length;
  const summary = setup.brand !== 'guide'
    ? 'brand: creative freedom, nothing to fetch'
    : !lines.length ? 'brand: guide chosen, but no reference given; the notes are the guide'
      : `brand: ${ok} of ${lines.length} reference(s) saved under promo/brand/${doc.problems.length ? ` (${doc.problems.length} refused)` : ''}`;
  return { summary };
}
