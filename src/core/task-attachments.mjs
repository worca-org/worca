import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFetchFolder, checkFetched, fetchBase, DOWNLOAD_TIMEOUT_MS, DOWNLOAD_REASON } from './requirements/attachment-fetch.mjs';
import { TASK_ATTACH_LIMITS } from './requirements/attachments.mjs';
import { stagedName, uniqueStagedName } from './requirements/staged-name.mjs';
import { callSource as shimCallSource } from './plugin-shim.mjs';
import { pluginTextLine } from './sources.mjs';
import { firstLine } from './requirements/trackers.mjs';

const FILE_MODE = 0o600;
const mb = (bytes) => Math.round(bytes / 1048576);

function skipReason(code, limits) {
  switch (code) {
    case 'count': return `over the ${limits.files}-file limit`;
    case 'stopped': return 'the run was stopped first';
    case 'no-id': return 'the task source did not identify it';
    case 'too-large': return `over ${mb(limits.fileBytes)} MB`;
    case 'total': return `over the ${mb(limits.totalBytes)} MB total`;
    case 'gone': return 'the task source no longer has it';
    case 'forbidden': return 'this connection may not see it';
    case 'unsent': return 'the task source did not send it';
    case 'refused': return 'it is not the file the task source described';
    default: return 'Worca could not store it';
  }
}

function removeFolder(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch (err) { console.error('task attachments: could not remove a download folder:', firstLine(err)); }
}

export function taskAttachmentName(raw) {
  let name;
  try { name = stagedName(raw); } catch { name = 'file'; }
  return name.replace(/`/g, "'");
}

export async function fetchTaskAttachments(src, attachments, opts = {}, d = {}) {
  let stage = null;
  const out = {
    probe: 'none', optedIn: false, dir: null, copied: [], skipped: [], stopped: false,
    cleanup: () => { if (stage) removeFolder(stage); stage = null; },
  };
  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return out;
  const call = d.callSource || shimCallSource;
  let run;
  try {
    run = { plugin: src.plugin, sourceId: src.sourceId, profile: src.profile || undefined };
    const caps = await call({ ...run, op: 'capabilities', args: { inputs: src.inputs && typeof src.inputs === 'object' ? src.inputs : {} } });
    out.probe = caps?.attachments === true ? 'yes' : 'no';
  } catch (err) {
    const kind = err?.kind || 'plugin';
    out.probe = kind === 'unimplemented' ? 'unimplemented' : 'failed';
    if (out.probe === 'failed') {
      out.probeKind = kind;
      console.error(`task attachments: the capabilities probe of ${src?.plugin} failed (${kind}):`, firstLine(err));
    }
  }
  out.optedIn = out.probe === 'yes';
  if (!out.optedIn) return out;

  const limits = { ...TASK_ATTACH_LIMITS, ...d.limits };
  const aborted = d.aborted || (() => false);
  const taken = [...(opts.taken || [])];
  let used = 0;
  for (const [i, a] of list.entries()) {
    let name = 'file';
    let folder = null;
    const skip = (code, reason = skipReason(code, limits)) => out.skipped.push({ name, code, reason });
    try {
      name = taskAttachmentName(a.name);
      if (i >= limits.files) { skip('count'); continue; }
      if (out.stopped || aborted()) { out.stopped = true; skip('stopped'); continue; }
      if (a.id === null) { skip('no-id'); continue; }
      if (a.bytes > limits.fileBytes) { skip('too-large'); continue; }
      if (a.bytes > 0 && used + a.bytes > limits.totalBytes) { skip('total'); continue; }
      folder = makeFetchFolder(d.base || fetchBase());
      let r;
      try {
        r = await call({ ...run, op: 'downloadAttachment', args: { key: src.taskId, id: a.id, maxBytes: limits.fileBytes, dest: folder.dest },
          timeoutMs: d.timeoutMs || DOWNLOAD_TIMEOUT_MS });
      } catch (err) {
        console.error(`task attachments: the download of attachment ${a.id} of ${src.taskId} failed (${err?.kind || 'plugin'}):`, firstLine(err));
        skip('download', `the download failed: ${DOWNLOAD_REASON[err?.kind] || 'the task source answered with an error'}`);
        continue;
      }
      if (r?.gone) { skip(r.forbidden ? 'forbidden' : 'gone'); continue; }
      if (r?.tooLarge) { skip('too-large'); continue; }
      const c = checkFetched(folder.dir, folder.dest, r, limits.fileBytes);
      if (!c.ok) { skip(c.why === 'missing' || c.why === 'empty' ? 'unsent' : c.why === 'too-large' ? 'too-large' : 'refused'); continue; }
      if (used + c.size > limits.totalBytes) { skip('total'); continue; }
      const unique = uniqueStagedName(name, taken);
      taken.push(unique);
      stage ??= makeFetchFolder(d.base || fetchBase()).dir;
      const path = join(stage, unique);
      // Why: The connector can still hold its download open: renamed instead of written
      // from the checked bytes, the file could change after the check.
      writeFileSync(path, c.body, { flag: 'wx', mode: FILE_MODE });
      try { chmodSync(path, FILE_MODE); } catch {}
      used += c.size;
      out.copied.push({ name: unique, path, bytes: c.size });
    } catch (err) {
      console.error(`task attachments: could not store an attachment of ${src.taskId}:`, firstLine(err));
      skip('store');
    } finally {
      if (folder) removeFolder(folder.dir);
    }
  }
  out.dir = out.copied.length ? stage : null;
  return out;
}

export function attachmentsNote(skipped, { max = 40 } = {}) {
  if (!skipped?.length) return '';
  const named = skipped.slice(0, max).map((s) => `${pluginTextLine(s.name)} (${s.reason})`).join('; ');
  const rest = skipped.length - max;
  return `Attachments not copied: ${named}${rest > 0 ? `; and ${rest} more` : ''}.`;
}
