import { chmodSync, closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { validateAttachmentUploads } from '../attachment-upload.mjs';
import { classifyExtension } from '../ask/attachment-kind.mjs';
import { RequirementsError } from './spec.mjs';
import { callOf, firstLine } from './trackers.mjs';
import { REQ_ATTACH_LIMITS, displayName, uniqueName } from './attachments.mjs';
import { mintAttachmentId, insertAttachment, getAttachment, listAttachments, updateAttachment, appendTurn } from './store.mjs';
import { attachmentsDir, attachmentFile } from './attachment-paths.mjs';

export const DOWNLOAD_TIMEOUT_MS = 120_000;
export const MAX_DOWNLOAD_JOBS = 2;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const L = REQ_ATTACH_LIMITS;
const iso = () => new Date().toISOString();
const extOf = (name) => { const i = String(name).lastIndexOf('.'); return i > 0 ? String(name).slice(i).toLowerCase() : ''; };
const trackerOf = (row) => (row && row.fetch && row.fetch.tracker) || 'the tracker';

export function insertDownloadRow(owner, { conn, tracker, key, id, name, bytes, from = null } = {}, { by = null } = {}) {
  const shown = uniqueName(displayName(name), listAttachments(owner.type, owner.id).map((r) => r.name));
  const cls = classifyExtension(extOf(shown));
  if (!cls) throw new RequirementsError('BAD_REQUEST', `${shown} was not added: Worca reads text, images and PDF.`);
  const size = Math.max(0, Number(bytes) || 0);
  const rowId = mintAttachmentId();
  const row = insertAttachment({ id: rowId, ownerType: owner.type, ownerId: owner.id, name: shown, kind: cls.kind, mime: cls.mime, bytes: size,
    sha256: `pending:${rowId}`, status: 'downloading',
    fetch: { plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || null, tracker, key, id: String(id), name: String(name), bytes: size } }, { by });
  if (owner.type === 'feature') appendTurn(owner.id, { kind: 'file', payload: { action: 'added', id: rowId, name: shown, ...(from ? { from } : {}) } }, { by });
  return row;
}

export const fetchBase = () => join(worcaHome(), 'tmp', 'requirements');
export function makeFetchFolder(base = fetchBase()) {
  mkdirSync(base, { recursive: true, mode: DIR_MODE });
  const dir = join(base, `att-get-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { mode: DIR_MODE });
  try { chmodSync(dir, DIR_MODE); } catch {}
  return { dir, dest: join(dir, 'body.part') };
}

// Why: Windows has no O_NOFOLLOW: there only the inode and size check below catches a swapped-in link.
const OPEN_FLAGS = fsConstants.O_RDONLY | (process.platform !== 'win32' && typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);

// Why: The connector can swap the file after the check: read through this one descriptor, use only these bytes.
export function checkFetched(dir, dest, answer, maxBytes = L.fileBytes) {
  if (dirname(dest) !== dir || basename(dest) !== 'body.part') return { ok: false, why: 'path' };
  let pre;
  try { pre = lstatSync(dest); } catch { return { ok: false, why: 'missing' }; }
  if (pre.isSymbolicLink() || !pre.isFile()) return { ok: false, why: 'not-a-file' };
  try { if (dirname(realpathSync(dest)) !== realpathSync(dir)) return { ok: false, why: 'path' }; } catch { return { ok: false, why: 'missing' }; }
  let fd;
  try { fd = openSync(dest, OPEN_FLAGS); } catch (err) { return { ok: false, why: err && err.code === 'ELOOP' ? 'not-a-file' : 'missing' }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== pre.ino || st.size !== pre.size) return { ok: false, why: 'not-a-file' };
    if (st.size === 0) return { ok: false, why: 'empty' };
    if (st.size > maxBytes) return { ok: false, why: 'too-large' };
    if (Number(answer && answer.bytes) !== st.size) return { ok: false, why: 'size' };
    const body = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) { const n = readSync(fd, body, off, st.size - off, off); if (n <= 0) break; off += n; }
    if (off !== st.size) return { ok: false, why: 'size' };
    return { ok: true, size: st.size, body };
  } finally { closeSync(fd); }
}

const VALIDATE = Object.freeze({ maxFiles: 1, maxBytesPerFile: L.fileBytes, maxBytesPerBinaryFile: L.fileBytes, maxBytesTotal: L.fileBytes,
  notAllowed: () => 'type', messages: { tooBig: () => 'size', totalTooBig: () => 'size', empty: () => 'content', mismatch: () => 'content',
    notUtf8: () => 'content', nul: () => 'content' } });
const CHECK_TAIL = Object.freeze({ type: 'Worca reads text, images and PDF', size: 'it is over 25 MB', content: 'its content does not match its type' });
export const DOWNLOAD_REASON = Object.freeze({ timeout: 'it did not answer within 2 minutes', auth: 'the API token was refused', network: 'the network connection failed',
  'rate-limit': 'it asked Worca to slow down' });

function fail(row, code, reason, by) {
  if (!getAttachment(row.id)) return;
  const msg = code === 'REFUSED' ? `Worca could not use this file: ${reason}.` : `Worca could not get this file from ${trackerOf(row)}: ${reason}.`;
  updateAttachment(row.id, { status: 'failed', error: { code, message: msg, reason, job: 'download', at: iso() } }, { by });
}

export const downloadInterrupted = (row) => ({ code: 'INTERRUPTED', message: `Worca restarted before it got this file from ${trackerOf(row)}.`,
  job: 'download', at: iso() });

export async function runDownload(e) {
  await null;
  const row = getAttachment(e.id);
  if (!row || row.status !== 'downloading' || !row.fetch) return false;
  const f = row.fetch;
  const d = e.d || {};
  let dir = null;
  let target = null;
  try {
    // Why: Keep this inside the try: if it throws outside, the file stays `downloading` until a restart.
    const folder = makeFetchFolder();
    dir = folder.dir;
    let r;
    try {
      r = await callOf(d)({ plugin: f.plugin, sourceId: f.sourceId, profile: f.profile || undefined, op: 'downloadAttachment',
        args: { key: f.key, id: f.id, maxBytes: L.fileBytes, dest: folder.dest }, timeoutMs: d.downloadTimeoutMs || DOWNLOAD_TIMEOUT_MS });
    } catch (err) {
      console.error(`requirements: the download of file ${row.id} from ${f.key} failed (${(err && err.kind) || 'plugin'}):`, firstLine(err));
      if (!e.cancelled) fail(row, 'DOWNLOAD', DOWNLOAD_REASON[err && err.kind] || 'it answered with an error', e.by);
      return false;
    }
    if (e.cancelled || !getAttachment(row.id)) return false;
    if (r && r.gone) { fail(row, 'DOWNLOAD', r.forbidden ? 'this connection may not see it' : `it is no longer on ${f.key}`, e.by); return false; }
    if (r && r.tooLarge) { fail(row, 'REFUSED', 'it is over 25 MB', e.by); return false; }
    const c = checkFetched(dir, folder.dest, r);
    if (!c.ok) {
      const unsent = c.why === 'missing' || c.why === 'empty';
      fail(row, unsent ? 'DOWNLOAD' : 'REFUSED', unsent ? `${trackerOf(row)} did not send it` : c.why === 'too-large' ? 'it is over 25 MB'
        : `it is not the file ${trackerOf(row)} described`, e.by);
      return false;
    }
    const v = validateAttachmentUploads([{ name: row.name, dataBase64: c.body.toString('base64') }], VALIDATE);
    if (!v.ok) { fail(row, 'REFUSED', CHECK_TAIL[v.error] || CHECK_TAIL.content, e.by); return false; }
    const file = v.files[0];
    const twin = listAttachments(row.ownerType, row.ownerId).find((x) => x.id !== row.id && x.sha256 === file.sha256);
    if (twin) { fail(row, 'REFUSED', `it is already attached as ${twin.name}`, e.by); return false; }
    mkdirSync(attachmentsDir(), { recursive: true, mode: DIR_MODE });
    target = attachmentFile({ id: row.id, kind: file.kind, mime: file.mime, name: row.name });
    // Why: The connector can still change dest after the check: write the checked bytes, never rename dest.
    d.writeBody(target, c.body, { mode: FILE_MODE });
    try { chmodSync(target, FILE_MODE); } catch {}
    if (e.cancelled || !getAttachment(row.id)) return false;
    updateAttachment(row.id, { kind: file.kind, mime: file.mime, bytes: file.bytes, sha256: file.sha256, status: 'reading', error: null }, { by: e.by });
    target = null;
    return true;
  } catch (err) {
    console.error(`requirements: storing downloaded file ${row.id} failed:`, firstLine(err));
    if (!e.cancelled) fail(row, 'DOWNLOAD', 'Worca could not store it', e.by);
    return false;
  } finally {
    if (target) { try { rmSync(target, { force: true }); } catch (x) { console.error('requirements: could not remove a stored body:', firstLine(x)); } }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch (x) { console.error('requirements: could not remove a download folder:', firstLine(x)); } }
  }
}
