import path from 'node:path';
import fs from 'node:fs';
import { findPipelineRowById, runDirForRow } from '../../src/core/runs/run-rows.mjs';
import { resolveIndexedArtifactFileForRow, openArtifactUnder } from '../../src/core/runs/artifact-index.mjs';
import { mimeForPath, viewerKindFor, isOfficePath } from '../../src/shared/artifact-kinds.mjs';
import { officePdf, OfficePreviewError, OFFICE_LIMITS } from '../../src/core/office-preview.mjs';
import { attachmentDisposition } from '../../src/core/download-filename.mjs';
import { readAskFileEntry, ASK_FILE_MIMES } from '../../src/core/ask-files.mjs';
import { ASK_FILES_DIR } from '../../src/core/ask-forms.mjs';
import { sendRange, sendStream } from '../../src/core/stream-handle.mjs';

export function createRunFiles(ctx) {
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
  const type = ASK_FILE_MIMES[entry.mime].trust === 'text' ? `${entry.mime}; charset=utf-8` : entry.mime;
  const headers = {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
  };
  if (entry.mime === 'image/svg+xml') headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
  const fh = await openArtifactUnder(runDir, `${ASK_FILES_DIR}/${askId}/${entry.stored}`);
  if (!fh) return res.status(404).json({ error: 'ask file not found' });
  return sendImmutableFile(res, fh, headers);
}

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

const ARTIFACT_RAW_MAX_BYTES = 25 * 1024 * 1024;
const safeFilename = (rel) => String(rel).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'artifact';

async function sendRawFile(res, { rel, open, download = false, asPdf = false, notFound = 'artifact not found' }) {
  if (asPdf) return sendOfficePdf(res, { name: rel, open, notFound });
  const mime = mimeForPath(rel);
  const fetchHeader = (name) => String(res.req?.headers?.[name] || '').toLowerCase();
  const isScript = mime?.startsWith('text/javascript') && !download;
  if (isScript && fetchHeader('sec-fetch-site') === 'same-origin'
      && ['script', 'worker', 'sharedworker', 'serviceworker'].includes(fetchHeader('sec-fetch-dest'))) {
    return res.status(403).json({ error: 'artifact scripts do not run in the worca page' });
  }
  const servedMime = isScript && fetchHeader('sec-fetch-site') !== 'cross-site' ? 'text/plain; charset=utf-8' : mime;
  if (!mime && !download) return res.status(415).json({ error: 'no preview for this file type', rel });
  const fh = await open();
  if (!fh) return res.status(404).json({ error: notFound });
  let handed = false;
  try {
    const st = await fh.stat();
    const size = st.size;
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
      'Cache-Control': 'no-store',
    };
    if (kind === 'html') headers['Content-Security-Policy'] = 'sandbox allow-scripts';
    else if (mime === 'image/svg+xml' || mime === 'application/xml') headers['Content-Security-Policy'] = 'sandbox';
    handed = true;
    return sendRange(res.req, res, fh, { size, headers });
  } finally {
    if (!handed) await fh.close().catch(() => {});
  }
}

async function sendArtifactRaw(res, row, rel, { download = false, asPdf = false } = {}) {
  const hit = await resolveIndexedArtifactFileForRow(row, rel);
  if (!hit) return res.status(404).json({ error: 'artifact not found' });
  // Why: Open only with openArtifactUnder: an agent can swap the file for a link after the lookup.
  return sendRawFile(res, { rel: hit.rel, open: () => openArtifactUnder(hit.base, hit.rel), download, asPdf });
}
const rawOpts = (req) => ({ download: req.query.download === '1', asPdf: req.query.as === 'pdf' });

const OFFICE_PDF_STATUS = Object.freeze({ NOT_OFFICE: 415, TOO_LARGE: 413, NO_CONVERTER: 501, CONVERT_FAILED: 422, TIMEOUT: 422 });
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
  sendStream(fs.createReadStream(pdf.path), res);
}

async function askFilesRunDir(id) {
  const live = ctx.liveRunEntry(id);
  const row = findPipelineRowById(live?.pipelineId || id);
  if (!row) return null;
  try { return await runDirForRow(row); } catch { return null; }
}

return { serveAskFile, sendImmutableFile, sendRawFile, sendArtifactRaw, rawOpts, sendOfficePdf, askFilesRunDir };
}
