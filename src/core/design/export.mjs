import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants as fsc, copyFileSync, createReadStream, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync,
  write as fdWrite, writeFileSync,
} from 'node:fs';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { chromeNoSandbox, pdfArgs } from '../../../assets/deck-preview/chrome.mjs';
import { isWithin, realOrNull } from '../fs-scope.mjs';
import { assembleDesign, readConfined } from './assemble.mjs';
import { assembleDeckStandalone } from './deck-standalone.mjs';
import { DesignError } from './ids.mjs';
import { RENDER_TIMEOUTS, runChrome, staticDoc } from './render.mjs';
import { designWorkDir, distDir } from './paths.mjs';
import { validatePlan } from './plan.mjs';
import { exportStem, PDF_KINDS } from '../../shared/design-names.mjs';
import { isDeckKind, isDocKind } from './kinds.mjs';
import { abortError } from '../async-util.mjs';
import { plural } from '../../shared/text.mjs';

export class ExportRefusal extends Error {
  constructor(status, code, message, data = {}) {
    super(message);
    this.name = 'ExportRefusal';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export const EXPORT_FORMATS = Object.freeze(['html', 'zip', 'pdf', 'mp4', 'project']);

const notDone = () => new ExportRefusal(409, 'not-done', 'Export is ready when a round has finished.');

function isRegularFile(path) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

export function requireExportable(design) {
  if (design?.status !== 'done' || !isRegularFile(join(distDir(design.id), 'index.html'))) throw notDone();
}

export function readExportPlan(design) {
  const r = validatePlan(readConfined(designWorkDir(design.id), 'plan.json'), { kind: design.kind });
  if (!r.ok) throw notDone();
  return r.plan;
}

function kitRefusal(e) {
  return e instanceof DesignError && typeof e.kitFile === 'string' ? new ExportRefusal(422, 'kit', e.message) : null;
}

export async function exportHtml(design, { signal = null, spawnImpl } = {}) {
  requireExportable(design);
  const plan = readExportPlan(design);
  const workDir = designWorkDir(design.id);
  const deck = isDeckKind(design.kind);
  let out;
  try {
    out = deck ? await assembleDeckStandalone({ workDir, plan, signal, spawnImpl }) : assembleDesign({ workDir, plan, mode: 'standalone' });
  } catch (e) {
    if (signal?.aborted) throw e;
    const kit = kitRefusal(e);
    if (kit) throw kit;
    if (deck && e instanceof DesignError && e.code === 'IO') {
      // Why: The bundler's error names server paths: log it, never send it to the browser.
      console.error(`[worca-design] export of ${design.id} as html failed: ${e.message}`);
      throw new ExportRefusal(422, 'bundle', 'Could not bundle the deck.');
    }
    throw e;
  }
  return { name: `${exportStem(design.title)}.html`, html: out.html, problems: out.problems };
}

export function listDistFiles(dist) {
  const out = [];
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      // Why: Join with a slash: zip entry names built with path.join get backslashes on Windows.
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  walk(dist, '');
  return out.sort();
}

// Why: Synchronous on purpose: an await here lets a new round replace dist/ halfway through the copy.
export function snapshotDist(dist) {
  const dir = mkdtempSync(join(tmpdir(), 'worca-design-export-'));
  const cleanup = () => rmSync(dir, RM_RETRY);
  try {
    for (const rel of listDistFiles(dist)) {
      const parts = rel.split('/');
      mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true });
      copyFileSync(join(dist, ...parts), join(dir, ...parts), fsc.COPYFILE_FICLONE);
    }
  } catch (e) {
    cleanup();
    throw e;
  }
  return { dir, cleanup };
}

const STORED = /\.(png|jpe?g|gif|webp|avif|woff2?|mp3|m4a|ogg|mp4|webm|zip|gz|br)$/i;
const READ_CHUNK = 64 * 1024;

const stopError = () => abortError('the export was stopped');

export async function zipDist({ dist, root, write, signal = null }) {
  const queue = [];
  let failure = null;
  const zip = new Zip((err, chunk) => {
    if (err) failure = failure ?? err;
    else queue.push(chunk);
  });
  const check = () => {
    if (failure) throw failure;
    if (signal?.aborted) throw stopError();
  };
  const drain = async () => {
    while (queue.length) {
      check();
      await write(queue.shift());
    }
  };
  const files = listDistFiles(dist);
  for (const rel of files) {
    const name = `${root}/${rel}`;
    const file = STORED.test(rel) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
    zip.add(file);
    const stream = createReadStream(join(dist, ...rel.split('/')), {
      flags: fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0),
      highWaterMark: READ_CHUNK,
    });
    try {
      const chunks = stream[Symbol.asyncIterator]();
      for (;;) {
        check();
        const { value, done } = await chunks.next();
        if (done) break;
        file.push(value, false);
        await drain();
      }
    } finally {
      stream.destroy();
    }
    file.push(new Uint8Array(0), true);
    await drain();
  }
  zip.end();
  await drain();
  if (failure) throw failure;
  return { files: files.length };
}

const PROBLEMS_SHOWN = 20;
const PROBLEM_REF_MAX = 120;
const PROBLEMS_HEADER_MAX = 6000;

export function encodeProblems(problems) {
  const list = Array.isArray(problems) ? problems : [];
  const shown = list.slice(0, PROBLEMS_SHOWN).map((p) => ({
    ref: String(p?.ref ?? '').slice(0, PROBLEM_REF_MAX),
    why: String(p?.why ?? ''),
  }));
  const encode = () => encodeURIComponent(JSON.stringify({ total: list.length, shown }));
  let value = encode();
  while (value.length > PROBLEMS_HEADER_MAX && shown.length) {
    shown.pop();
    value = encode();
  }
  return value;
}

const SUBDIR_MAX = 200;
const WINDOWS_PATH_MAX = 259;
const COLLISIONS_SHOWN = 20;
const GIT_NAME = /^\.git[. ]*$/i;
const GIT_SHORT_NAME = /^git~\d+$/i;
const RESERVED_STEM = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const BAD_CHARS = /[<>:"|?*]/;
const FOLDER_TEXT = {
  'bad-folder': 'Folder must be a path inside the project.',
  'git-folder': 'worca does not write into .git.',
};

const isGitName = (name) => GIT_NAME.test(name) || GIT_SHORT_NAME.test(name);
const hasControlChar = (name) => [...name].some((c) => c.charCodeAt(0) < 32);

// Why: Windows name rules hold on every system: the project may be opened on Windows later.
export function checkExportSubdir(subdir) {
  const no = (code) => ({ ok: false, code, error: FOLDER_TEXT[code] });
  if (typeof subdir !== 'string' || subdir.length > SUBDIR_MAX) return no('bad-folder');
  const text = subdir.trim();
  if (!text || text.includes('\0')) return no('bad-folder');
  const path = text.replace(/\\/g, '/');
  if (path.startsWith('/') || /^[a-z]:/i.test(path)) return no('bad-folder');
  const segments = path.split('/').filter((s) => s && s !== '.');
  if (segments.includes('..')) return no('bad-folder');
  for (const s of segments) {
    if (isGitName(s)) return no('git-folder');
    if (RESERVED_STEM.test(s) || /[. ]$/.test(s) || BAD_CHARS.test(s) || hasControlChar(s)) return no('bad-folder');
  }
  return { ok: true, rel: segments.join('/') };
}

async function lstatOrNull(path) {
  try {
    return await lstat(path);
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

const linkRefusal = (shown) => new ExportRefusal(422, 'link', `${shown} is a link, so nothing was copied.`);
const fileRefusal = (shown) => new ExportRefusal(422, 'not-a-folder', `${shown} is a file, not a folder.`);
const notAFileRefusal = (shown, st) => new ExportRefusal(422, 'not-a-file', st.isDirectory() ? `${shown} is a folder, not a file.` : `${shown} is not a file.`);

function lstatOrNullSync(path) {
  try {
    return lstatSync(path);
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

const midway = (why) => Object.assign(new Error(why), { why });

const NEW_FILE = fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | (fsc.O_NOFOLLOW ?? 0);

const collisionsKey = (target, collisions) => createHash('sha256').update(JSON.stringify([target, collisions])).digest('hex');

function isOpenAt(fd, path) {
  let now;
  try {
    now = lstatSync(path, { bigint: true });
  } catch (e) {
    if (e?.code === 'ENOENT') return false;
    throw e;
  }
  const open = fstatSync(fd, { bigint: true });
  return open.nlink === 1n && now.dev === open.dev && now.ino === open.ino;
}

const writeAt = promisify(fdWrite);

async function writeInto(src, fd) {
  for await (const chunk of createReadStream(src)) {
    for (let off = 0; off < chunk.length;) off += (await writeAt(fd, chunk, off, chunk.length - off)).bytesWritten;
  }
}

// Why: On Windows, a FAT disk answers a hard link with EISDIR.
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'ENOSYS', 'EISDIR']);

// Why: A name check and then an unlink can lose another program's file that took the name in between.
function clearOwn(fd, dest, e, shown, inPlace) {
  // Why: A step that throws here leaves a half-written file, or hides where another program's file went.
  const closed = (r) => { try { closeSync(fd); } catch {} return r; };
  try { ftruncateSync(fd, 0); } catch {}
  let here = false;
  try { here = inPlace(); } catch (m) { return closed(m); }
  if (!here) return closed(e);
  const box = join(dirname(dest), `.worca-${randomBytes(4).toString('hex')}`);
  const unbox = () => { try { rmdirSync(box); } catch {} };
  try { mkdirSync(box); } catch { return closed(e); }
  try { here = inPlace() && lstatSync(box).isDirectory(); } catch (m) { unbox(); return closed(m?.why ? m : e); }
  if (!here) { unbox(); return closed(e); }
  const aside = join(box, basename(dest));
  let moved = true;
  try { renameSync(dest, aside); } catch { moved = false; }
  let mine = false;
  if (moved) {
    try {
      const st = lstatSync(aside, { bigint: true });
      const now = fstatSync(fd, { bigint: true });
      mine = st.dev === now.dev && st.ino === now.ino;
    } catch {}
  }
  closed();
  if (!moved) { unbox(); return e; }
  if (mine) {
    try { unlinkSync(aside); } catch {}
    unbox();
    return e;
  }
  return midway(`${e?.why ?? e?.code ?? 'an error'}. Another program wrote ${shown(basename(dest))} meanwhile; its file is now ${shown(`${basename(box)}/${basename(dest)}`)}`);
}

async function copyNew(part, dest, { open, write, shown, inPlace }) {
  const fd = open(dest, NEW_FILE, 0o666);
  try {
    await write(part, fd);
  } catch (e) {
    throw clearOwn(fd, dest, e, shown, inPlace);
  }
  let here = false;
  try { here = isOpenAt(fd, dest); } finally { closeSync(fd); }
  if (!here) throw midway(`${shown(basename(dest))} changed meanwhile`);
}

async function placeNew(part, dest, { link, open, write, shown, inPlace }) {
  try {
    link(part, dest);
  } catch (e) {
    if (!NO_HARD_LINKS.has(e?.code)) throw e;
    await copyNew(part, dest, { open, write, shown, inPlace });
  }
  try { unlinkSync(part); } catch {}
}

function folderNow(real, segments, way, parts) {
  let at = real;
  const step = (name, shown, expected) => {
    const path = join(at, name);
    let st = lstatOrNullSync(path);
    if (!st) {
      if (expected !== undefined && path !== expected) throw midway(`${shown} moved`);
      try { mkdirSync(path); } catch (e) { if (e?.code !== 'EEXIST') throw e; }
      st = lstatSync(path);
    }
    if (st.isSymbolicLink()) {
      if (expected === undefined) throw midway(`${shown} is a link`);
      let resolved = null;
      try { resolved = realpathSync.native(path); } catch { resolved = null; }
      if (resolved === null || !isWithin(resolved, real)) throw midway(`${shown} leads outside the project`);
      if (relative(real, resolved).split(/[\\/]/).some(isGitName)) throw midway(`${shown} leads into .git`);
      if (!lstatSync(resolved).isDirectory()) throw midway(`${shown} is not a folder`);
      at = resolved;
    } else if (st.isDirectory()) {
      at = path;
    } else {
      throw midway(`${shown} is not a folder`);
    }
    if (expected !== undefined && at !== expected) throw midway(`${shown} moved`);
  };
  segments.forEach((s, i) => step(s, segments.slice(0, i + 1).join('/'), way[i]));
  parts.forEach((p, i) => step(p, [...segments, ...parts.slice(0, i + 1)].join('/')));
  return at;
}

export async function copyDistToProject({
  dist, projectDir, subdir, overwrite = false, expect = null, platform = process.platform, open = openSync, write = writeInto,
  link = linkSync,
}) {
  const checked = checkExportSubdir(subdir);
  if (!checked.ok) throw new ExportRefusal(422, checked.code, checked.error);
  const real = await realOrNull(projectDir);
  if (real === null) throw new ExportRefusal(422, 'project-missing', 'This project\'s folder is missing.');
  const segments = checked.rel ? checked.rel.split('/') : [];

  const way = [];
  let at = real;
  let missing = false;
  for (let i = 0; i < segments.length; i += 1) {
    const path = join(at, segments[i]);
    const st = missing ? null : await lstatOrNull(path);
    if (!st) {
      missing = true;
      at = path;
      way.push(at);
      continue;
    }
    const shown = segments.slice(0, i + 1).join('/');
    if (st.isSymbolicLink()) {
      const resolved = await realOrNull(path);
      if (resolved === null || !isWithin(resolved, real)) throw new ExportRefusal(422, 'outside-project', 'That folder is outside the project.');
      if (relative(real, resolved).split(/[\\/]/).some(isGitName)) throw new ExportRefusal(422, 'git-folder', FOLDER_TEXT['git-folder']);
      if (!(await lstat(resolved)).isDirectory()) throw fileRefusal(shown);
      at = resolved;
    } else if (st.isDirectory()) {
      at = path;
    } else {
      throw fileRefusal(shown);
    }
    way.push(at);
  }

  const target = at;
  const files = listDistFiles(dist);
  const collisions = [];
  const judged = new Set();
  for (const file of files) {
    const parts = file.split('/');
    const dest = join(target, ...parts);
    if (platform === 'win32' && dest.length > WINDOWS_PATH_MAX) {
      throw new ExportRefusal(422, 'path-too-long', `${file} would be longer than Windows allows.`);
    }
    for (let i = 1; i < parts.length; i += 1) {
      const folder = parts.slice(0, i).join('/');
      if (judged.has(folder)) continue;
      judged.add(folder);
      const st = await lstatOrNull(join(target, ...parts.slice(0, i)));
      const shown = [...segments, ...parts.slice(0, i)].join('/');
      if (st?.isSymbolicLink()) throw linkRefusal(shown);
      if (st && !st.isDirectory()) throw fileRefusal(shown);
    }
    const st = await lstatOrNull(dest);
    if (st?.isSymbolicLink()) throw linkRefusal([...segments, ...parts].join('/'));
    if (st && !st.isFile()) throw notAFileRefusal([...segments, ...parts].join('/'), st);
    if (st) collisions.push(file);
  }
  const key = collisionsKey(target, collisions);
  if (collisions.length && (!overwrite || expect !== key)) {
    const n = collisions.length;
    throw new ExportRefusal(409, 'exists', n === 1 ? '1 file already exists.' : `${n} files already exist.`, {
      collisions: collisions.slice(0, COLLISIONS_SHOWN),
      total: n,
      collisionsKey: key,
    });
  }
  const replace = new Set(collisions);

  let copied = 0;
  for (const file of files) {
    const parts = file.split('/');
    const folders = parts.slice(0, -1);
    const shown = [...segments, ...folders].join('/') || 'the folder';
    let fd = null;
    let part = null;
    const close = () => {
      if (fd === null) return;
      const was = fd;
      fd = null;
      closeSync(was);
    };
    try {
      const folder = folderNow(real, segments, way, folders);
      const dest = join(folder, parts.at(-1));
      const at = join(folder, `.worca-${randomBytes(4).toString('hex')}.part`);
      fd = open(at, NEW_FILE, 0o666);
      part = at;
      const inPlace = () => folderNow(real, segments, way, folders) === folder;
      const still = () => inPlace() && isOpenAt(fd, at);
      if (!still()) throw midway(`${shown} moved`);
      await write(join(dist, ...parts), fd);
      // Why: No await from this check to the rename: another process could plant
      // a link that leads the file out of the project.
      if (!still()) throw midway(`${shown} moved`);
      close();
      if (replace.has(file)) renameSync(part, dest);
      else await placeNew(part, dest, { link, open, write, inPlace, shown: (name) => [...segments, ...folders, name].join('/') });
      part = null;
    } catch (e) {
      try { close(); } catch {}
      try { if (part !== null) rmSync(part, { force: true }); } catch {}
      throw new ExportRefusal(500, 'partial', `Copied ${copied} of ${plural(files.length, 'file', 'files')}, then: ${e?.why ?? e?.code ?? 'an error'}.`, {
        copied,
        total: files.length,
      });
    }
    copied += 1;
  }
  return { target: checked.rel || '.', files: files.length };
}

const PDF_KINDS_MESSAGE = 'PDF is for decks and documents.';
const DECK_KIT = fileURLToPath(new URL('../../../assets/deck-kit/deck-stage.js', import.meta.url));
const FIRST_START_TAG = /<[a-z][^>]*>/i;
const RM_RETRY = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

export function countPdfPages(buffer) {
  return buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
}

export function liveSlides({ workDir, plan }) {
  let n = 0;
  for (const section of plan?.sections ?? []) {
    const text = readConfined(workDir, `sections/${section?.id}/index.html`);
    const tag = text === null ? null : FIRST_START_TAG.exec(text)?.[0];
    if (tag && !/data-deck-skip/i.test(tag)) n += 1;
  }
  return n;
}

export async function printDeckPdf({ design, plan, chrome, signal = null, run = runChrome }) {
  if (!isDeckKind(design?.kind)) throw new ExportRefusal(422, 'decks-only', 'PDF is for decks.');
  if (!chrome) throw new ExportRefusal(422, 'no-chrome', 'PDF needs Chrome or Edge on this machine. Install one, or set WORCA_CHROME.');
  const workDir = designWorkDir(design.id);
  const kitScript = readFileSync(DECK_KIT, 'utf8');
  const nonce = randomBytes(16).toString('base64url');
  let assembled;
  try {
    assembled = assembleDesign({ workDir, plan, mode: 'standalone' });
  } catch (e) {
    throw kitRefusal(e) ?? e;
  }
  const { html, problems } = assembled;
  const doc = staticDoc(html, { nonce, kitScript });
  const slides = liveSlides({ workDir, plan });

  const dir = mkdtempSync(join(tmpdir(), 'worca-design-pdf-'));
  const cleanup = () => rmSync(dir, RM_RETRY);
  try {
    const htmlPath = join(dir, 'doc.html');
    const pdfPath = join(dir, 'deck.pdf');
    writeFileSync(htmlPath, doc);
    const r = await run(chrome, pdfArgs({ htmlPath, pdfPath, noSandbox: chromeNoSandbox() }), {
      outFile: pdfPath,
      timeoutMs: RENDER_TIMEOUTS.pdfMs,
      signal,
    });
    if (!r.ok) throw new ExportRefusal(422, 'no-pdf', `Chrome produced no PDF: ${r.reason}.`);
    const pages = countPdfPages(readFileSync(pdfPath));
    if (pages !== slides) {
      throw new ExportRefusal(422, 'page-count', `The PDF came out with ${plural(pages, 'page', 'pages')} for ${plural(slides, 'slide', 'slides')}, so it was not saved.`);
    }
    return { file: pdfPath, name: `${exportStem(design.title)}.pdf`, pages, slides, problems, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

export async function printDocumentPdf({ design, plan, chrome, signal = null, run = runChrome }) {
  if (!isDocKind(design?.kind)) throw new ExportRefusal(422, 'pdf-kinds', PDF_KINDS_MESSAGE);
  if (!chrome) throw new ExportRefusal(422, 'no-chrome', 'PDF needs Chrome or Edge on this machine. Install one, or set WORCA_CHROME.');
  const workDir = designWorkDir(design.id);
  let assembled;
  try {
    assembled = assembleDesign({ workDir, plan, mode: 'standalone' });
  } catch (e) {
    throw kitRefusal(e) ?? e;
  }
  const { html, problems } = assembled;
  const doc = staticDoc(html);

  const dir = mkdtempSync(join(tmpdir(), 'worca-design-pdf-'));
  const cleanup = () => rmSync(dir, RM_RETRY);
  try {
    const htmlPath = join(dir, 'doc.html');
    const pdfPath = join(dir, 'document.pdf');
    writeFileSync(htmlPath, doc);
    const r = await run(chrome, pdfArgs({ htmlPath, pdfPath, noSandbox: chromeNoSandbox() }), {
      outFile: pdfPath,
      timeoutMs: RENDER_TIMEOUTS.pdfMs,
      signal,
    });
    if (!r.ok) throw new ExportRefusal(422, 'no-pdf', `Chrome produced no PDF: ${r.reason}.`);
    const pages = countPdfPages(readFileSync(pdfPath));
    if (pages === 0) throw new ExportRefusal(422, 'no-pdf', 'Chrome produced a PDF with no pages.');
    return { file: pdfPath, name: `${exportStem(design.title)}.pdf`, pages, problems, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

export async function printDesignPdf(opts) {
  const kind = opts?.design?.kind;
  if (!PDF_KINDS.includes(kind)) throw new ExportRefusal(422, 'pdf-kinds', PDF_KINDS_MESSAGE);
  return isDeckKind(kind) ? printDeckPdf(opts) : printDocumentPdf(opts);
}
