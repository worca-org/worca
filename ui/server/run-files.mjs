// ui/server/run-files.mjs — a run's files as they are sent to the browser: a form's pictures, an artifact as it is (raw), and
// an Office file as a PDF.
import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream';
import { findPipelineRowById, runDirForRow } from '../../src/core/runs/run-rows.mjs';
import { resolveIndexedArtifactFileForRow, openArtifactUnder } from '../../src/core/runs/artifact-index.mjs';
import { mimeForPath, viewerKindFor, isOfficePath } from '../../src/shared/artifact-kinds.mjs';
import { officePdf, OfficePreviewError, OFFICE_LIMITS } from '../../src/core/office-preview.mjs';
import { attachmentDisposition } from '../../src/core/download-filename.mjs';
import { readAskFileEntry, ASK_FILE_MIMES } from '../../src/core/ask-files.mjs';
import { ASK_FILES_DIR } from '../../src/core/ask-forms.mjs';
import { sendRange } from '../../src/core/stream-handle.mjs';

export function createRunFiles(ctx) {
// ---------------------------------------------------------------------------
// Ask-form preview files (spec §7, D8). Served by (run, askId, index) — there is
// NO path input on this surface: `:askId` is a token askIdToken() minted,
// `:index` is a small integer, and the only string joined onto a directory is the
// basename the snapshot's own manifest.json recorded. Posture shared with the Ask
// attachment route (sendImmutableFile): the SNIFFED type, nosniff, inline, immutable
// private cache. Behind the loopback guard like every route.
// ---------------------------------------------------------------------------
const ASK_FILES_TOKEN_RE = /^[A-Za-z0-9_-]{1,96}$/;

async function serveAskFile(res, runDir, askId, index) {
  if (!runDir) return res.status(404).json({ error: 'pipeline not found' });
  if (typeof askId !== 'string' || !ASK_FILES_TOKEN_RE.test(askId)) {
    return res.status(400).json({ error: 'invalid ask id' });
  }
  if (typeof index !== 'string' || !/^\d{1,2}$/.test(index)) {
    return res.status(400).json({ error: 'invalid file index' });
  }
  const entry = await readAskFileEntry(path.join(runDir, ASK_FILES_DIR, askId), Number(index));
  if (!entry) return res.status(404).json({ error: 'ask file not found' });
  // The text classes are PROVEN UTF-8 by the sniffer (a fatal decoder), so say so:
  // under nosniff a bare `text/plain` is decoded with the browser's legacy default
  // charset on a direct open, and non-ASCII prose garbles. Binary types stay bare.
  const type = ASK_FILE_MIMES[entry.mime].trust === 'text' ? `${entry.mime}; charset=utf-8` : entry.mime;
  const headers = {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
  };
  // §7's "inline, inert only" row: an SVG is drawn through <img> in the panel,
  // and a direct hit on this URL is inert too — no script, no fetch, no anything.
  if (entry.mime === 'image/svg+xml') headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
  // The run dir is agent-writable: the file itself, never one behind a link planted at its name or a folder above it.
  const fh = await openArtifactUnder(runDir, `${ASK_FILES_DIR}/${askId}/${entry.stored}`);
  if (!fh) return res.status(404).json({ error: 'ask file not found' });
  return sendImmutableFile(res, fh, headers);
}

/** The bytes of an open file (`fh`, closed here) that never change under this URL: a year in the browser's cache, with
 *  the validators and ranges of express's sendFile, which takes a path and would follow a link at it. */
async function sendImmutableFile(res, fh, headers) {
  let handed = false;
  try {
    const { size, mtime } = await fh.stat();
    res.set({ 'Cache-Control': 'private, max-age=31536000, immutable', ETag: `W/"${size.toString(16)}-${mtime.getTime().toString(16)}"`, 'Last-Modified': mtime.toUTCString() });
    if (res.req.fresh) return res.status(304).end();
    handed = true;
    return sendRange(res.req, res, fh, { size, headers });
  } finally {
    if (!handed) await fh.close().catch(() => {});
  }
}

const ARTIFACT_RAW_MAX_BYTES = 25 * 1024 * 1024;   // the text route caps at 2 MB; why-worca.standalone.html is 7 MB
const safeFilename = (rel) => String(rel).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'artifact';

/** Stream one file's bytes under the raw-route rules (formerly sendArtifactRaw's body; the Files tab's route shares it).
 *  `open()` → the file handle the CALLER's path guard opened (never a path opened here), or null → 404 `notFound`.
 *  `download` (`?download=1`): always an `attachment` under a Windows-safe name, any extension, no preview ceiling.
 *  `asPdf` (`?as=pdf`): an Office document as its PDF preview (src/core/office-preview.mjs). Otherwise the preview form
 *  keeps its 415 for unknown types and its 25 MB 413 for every kind EXCEPT audio/video (players stream and seek with
 *  HTTP Range). */
async function sendRawFile(res, { rel, open, download = false, asPdf = false, notFound = 'artifact not found' }) {
  if (asPdf) return sendOfficePdf(res, { name: rel, open, notFound });
  const mime = mimeForPath(rel);
  // V16: the shell's CSP `script-src 'self'` admits any script on this origin. Agent-written JS is served
  // from here, so a script load from the worca origin itself is refused, and the JS is a script only for a
  // deck's sandboxed frame (an opaque origin: cross-site). Anything else gets it as text, which nosniff never
  // runs: the viewer reads it as text, and a browser that sends no fetch metadata cannot be told apart.
  const fetchHeader = (name) => String(res.req?.headers?.[name] || '').toLowerCase();
  const isScript = mime?.startsWith('text/javascript') && !download;
  if (isScript && fetchHeader('sec-fetch-site') === 'same-origin'
      && ['script', 'worker', 'sharedworker', 'serviceworker'].includes(fetchHeader('sec-fetch-dest'))) {
    return res.status(403).json({ error: 'artifact scripts do not run in the worca page' });
  }
  const servedMime = isScript && fetchHeader('sec-fetch-site') !== 'cross-site' ? 'text/plain; charset=utf-8' : mime;
  if (!mime && !download) return res.status(415).json({ error: 'no preview for this file type', rel });
  // The caller's guard opened it (V9: openArtifactUnder for artifacts); never by path again here.
  const fh = await open();
  if (!fh) return res.status(404).json({ error: notFound });
  let handed = false;
  try {
    const st = await fh.stat();
    const size = st.size;
    // The preconditions send answered: no ETag is sent, so any If-Match but `*` fails, as does an
    // If-Unmodified-Since older than the file. A 412 carries neither the artifact's type nor its name.
    const ifMatch = String(res.req?.headers?.['if-match'] || '').trim();
    const unmodifiedSince = Date.parse(res.req?.headers?.['if-unmodified-since'] || '');
    if ((ifMatch && ifMatch !== '*') || (Number.isFinite(unmodifiedSince) && Math.floor(st.mtimeMs / 1000) * 1000 > unmodifiedSince)) {
      return res.status(412).end();
    }
    const kind = viewerKindFor(rel);
    const anySize = download || kind === 'audio' || kind === 'video';
    if (!anySize && size > ARTIFACT_RAW_MAX_BYTES) return res.status(413).json({ error: 'artifact too large to preview', rel, size });
    const headers = {
      'Content-Type': servedMime || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': download ? attachmentDisposition(rel)
        : `${kind === 'binary' || kind === 'office' ? 'attachment' : 'inline'}; filename="${safeFilename(rel)}"`,
      'Cache-Control': 'no-store',                              // artifacts are mutable while a run is live
    };
    // Defense in depth for scriptable markup: even opened in a top-level tab the
    // document runs in an opaque origin. The viewer's <iframe sandbox> is the primary guard.
    if (kind === 'html') headers['Content-Security-Policy'] = 'sandbox allow-scripts';
    else if (mime === 'image/svg+xml' || mime === 'application/xml') headers['Content-Security-Policy'] = 'sandbox';
    // NO Access-Control-Allow-Origin, deliberately.
    //
    // The viewer frames a deck with sandbox="allow-scripts" and no
    // allow-same-origin, so it has an opaque origin and its CORS-mode `@font-face`
    // requests carry `Origin: null` — which the localhost-only guard refuses. A
    // previewed deck therefore renders in FALLBACK TYPE. That is the accepted
    // cost: the PDF and the standalone HTML (what actually gets sent to anyone)
    // embed their fonts correctly.
    //
    // An earlier attempt exempted `Origin: null` from that guard so the header
    // could work. It was a hole: every condition is attacker-controllable — any
    // page can produce `Origin: null` from `<iframe sandbox="allow-scripts">`, and
    // `Host: localhost:PORT` is simply what the browser sends — so any site the
    // user visited while worca ran could read a run's font/media bytes and probe
    // artifact paths for existence. Serving these to an opaque origin safely needs
    // an unforgeable token in the PATH (so relative subresource URLs inherit it),
    // not a header the caller chooses.
    handed = true;
    return sendRange(res.req, res, fh, { size, headers });      // the players seek with a range
  } finally {
    if (!handed) await fh.close().catch(() => {});
  }
}

/** Stream one indexed artifact's bytes. `rel` only SELECTS among the run's indexed rows (never a filesystem path); a
 *  stored `..` row is unreachable. Served from the file the link check passed (V9: openArtifactUnder). */
async function sendArtifactRaw(res, row, rel, { download = false, asPdf = false } = {}) {
  const hit = await resolveIndexedArtifactFileForRow(row, rel);
  if (!hit) return res.status(404).json({ error: 'artifact not found' });
  return sendRawFile(res, { rel: hit.rel, open: () => openArtifactUnder(hit.base, hit.rel), download, asPdf });
}
/** A raw route's query flags. */
const rawOpts = (req) => ({ download: req.query.download === '1', asPdf: req.query.as === 'pdf' });

const OFFICE_PDF_STATUS = Object.freeze({ NOT_OFFICE: 415, TOO_LARGE: 413, NO_CONVERTER: 501, CONVERT_FAILED: 422, TIMEOUT: 422 });
/** An Office document's PDF preview (inline, nosniff, no-store; the PDF itself is cached by content hash). HEAD converts
 *  too, so the viewer's probe and the frame's GET share one conversion (the second reads the cache). */
async function sendOfficePdf(res, { name, open, notFound = 'file not found' }) {
  if (!isOfficePath(name)) return res.status(415).json({ error: 'Only Office documents convert to PDF.', code: 'NOT_OFFICE' });
  const fh = await open();
  if (!fh) return res.status(404).json({ error: notFound });
  let buf;
  try {
    const st = await fh.stat();
    if (!st.isFile()) return res.status(404).json({ error: notFound });
    if (st.size > OFFICE_LIMITS.maxBytes) return res.status(413).json({ error: 'This document is too large to preview.', code: 'TOO_LARGE' });
    buf = await fh.readFile();
  } finally { await fh.close().catch(() => {}); }
  let pdf;
  try { pdf = await officePdf(buf, name); } catch (e) {
    if (e instanceof OfficePreviewError) return res.status(OFFICE_PDF_STATUS[e.code] || 422).json({ error: e.message, code: e.code });
    throw e;
  }
  const base = String(name).split('/').pop().replace(/\.[^.]+$/, '') || 'document';
  res.status(200).set({
    'Content-Type': 'application/pdf', 'Content-Length': String(pdf.size), 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename="${safeFilename(`${base}.pdf`)}"`, 'Cache-Control': 'no-store',
  });
  if (res.req?.method === 'HEAD') return res.end();
  // pipeline, not pipe: a client gone mid-PDF destroys the stream (and closes its fd) instead of leaving it paused.
  const stream = fs.createReadStream(pdf.path);
  try { pipeline(stream, res, () => {}); } catch { stream.destroy(); }
}

/** The run dir behind a run's id, live or saved: the pipeline id (what /api/runs/:id/artifact
 *  takes) or a live run's WebSocket UUID (what the browser holds). */
async function askFilesRunDir(id) {
  const live = ctx.liveRunEntry(id);
  const row = findPipelineRowById(live?.pipelineId || id);
  if (!row) return null;
  try { return await runDirForRow(row); } catch { return null; }
}

return { serveAskFile, sendImmutableFile, sendRawFile, sendArtifactRaw, rawOpts, sendOfficePdf, askFilesRunDir };
}
