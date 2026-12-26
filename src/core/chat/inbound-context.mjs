import { classifyExtension, sniffMime } from '../ask/attachment-kind.mjs';
import { ASK_LIMITS } from '../ask/limits.mjs';
import { validateAttachmentBuffer } from '../attachment-upload.mjs';
import { readBodyCapped } from '../http-body.mjs';

const MB = 1024 * 1024;
export const CHAT_FILE_LIMITS = Object.freeze({
  perFileBytes: Math.min(25 * MB, ASK_LIMITS.attachment.maxBytesPerFile, ASK_LIMITS.attachment.maxBytesPerBinaryFile),
  perMessage: 4,
  perTurn: Math.min(8, ASK_LIMITS.attachment.maxFiles),
  turnBytes: Math.min(50 * MB, ASK_LIMITS.attachment.maxBytesPerMessage),
  fileTimeoutMs: 20_000,
  turnTimeoutMs: 60_000,
});
export const CHAT_CONTEXT_TEXT_BUDGET = 20_000;

const size = (n) => (n >= MB ? `${Math.round(n / MB)} MB` : `${n} B`);
const extOf = (name) => { const dot = name.lastIndexOf('.'); return dot === -1 ? '' : name.slice(dot).toLowerCase(); };
const IMAGE_EXT_OF = Object.freeze({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' });

export function nameByImageBytes(name, buf) {
  const m = /\.(png|jpe?g|gif|webp)$/i.exec(name);
  const ext = IMAGE_EXT_OF[sniffMime(buf)];
  if (!m || !ext) return name;
  const cur = m[0].toLowerCase() === '.jpeg' ? '.jpg' : m[0].toLowerCase();
  return cur === ext ? name : name.slice(0, m.index) + ext;
}

export function isAllowedFileUrl(raw, hosts) {
  if (typeof raw !== 'string' || !Array.isArray(hosts) || !hosts.length) return false;
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && u.port === '' && hosts.includes(u.hostname.toLowerCase());
}

export function fitChatContext(inbound) {
  const replyTo = inbound.replyTo || null;
  const notes = Array.isArray(inbound.notes) ? [...inbound.notes] : [];
  let history = (Array.isArray(inbound.history) ? inbound.history : []).filter((q) => !(replyTo && replyTo.link && q.link === replyTo.link));
  let used = replyTo ? replyTo.text.length : 0;
  let cut = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    used += history[i].text.length;
    if (used > CHAT_CONTEXT_TEXT_BUDGET) { cut = i + 1; break; }
  }
  if (cut) {
    history = history.slice(cut);
    notes.push(`${cut} older message${cut === 1 ? '' : 's'} left out (over the ${CHAT_CONTEXT_TEXT_BUDGET}-character budget).`);
  }
  return { ...inbound, replyTo, history, notes };
}

export function planChatFiles({ link = null, attachments = [], replyTo = null, history = [] }, limits = CHAT_FILE_LIMITS, { refuse = () => null } = {}) {
  const groups = [
    { from: 'message', link, list: attachments || [] },
    ...(replyTo ? [{ from: 'reply', link: replyTo.link ?? null, list: replyTo.attachments || [] }] : []),
    ...(history || []).map((q, index) => ({ from: 'history', index, link: q.link ?? null, list: q.attachments || [] })).reverse(),
  ];
  const take = [];
  const skipped = [];
  for (const g of groups) {
    let onMessage = 0;
    for (const ref of g.list) {
      const source = { from: g.from, ...(g.index !== undefined ? { index: g.index } : {}), link: g.link };
      const cls = classifyExtension(extOf(ref.name));
      let why = null;
      if (typeof ref.unavailable === 'string') why = `not saved: ${ref.unavailable}`;
      else if (cls && refuse(cls, ref.name)) why = `not saved: ${refuse(cls, ref.name)}`;
      else if (ref.size > limits.perFileBytes) why = `not saved: over the ${size(limits.perFileBytes)} limit per file`;
      else if (onMessage >= limits.perMessage) why = `not saved: only ${limits.perMessage} files per message are saved`;
      else if (take.length >= limits.perTurn) why = `not saved: only ${limits.perTurn} files are saved with one message and its context`;
      if (why) { skipped.push({ name: ref.name, why, source }); continue; }
      onMessage += 1;
      take.push({ ref, source });
    }
  }
  return { take, skipped };
}

async function readCapped(res, cap) {
  const declaredLength = Number(res.headers?.get?.('content-length'));
  if (typeof res.body?.getReader !== 'function') {
    if (declaredLength > cap) return { tooBig: true };
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > cap ? { tooBig: true } : { buf };
  }
  const { buf, tooBig } = await readBodyCapped(res.body, cap, { declaredLength });
  return tooBig ? { tooBig: true } : { buf };
}

export async function fetchChatFiles(inbound, { fetchFn = globalThis.fetch, fetchRef = null, allowedHosts = [], refuse = () => null, limits = CHAT_FILE_LIMITS, log = () => {} } = {}) {
  const { take, skipped } = planChatFiles(inbound, limits, { refuse });
  const files = [];
  let total = 0;
  const deadlineAt = Date.now() + limits.turnTimeoutMs;
  const deadline = AbortSignal.timeout(limits.turnTimeoutMs);
  for (const { ref, source } of take) {
    const skip = (why) => { skipped.push({ name: ref.name, why, source }); };
    const viaWorker = typeof ref.ref === 'string';
    if (viaWorker && typeof fetchRef !== 'function') { skip('not saved: this chat plugin cannot download files'); continue; }
    if (!viaWorker && !isAllowedFileUrl(ref.url, allowedHosts)) { skip('not saved: not from the chat platform\'s file host'); continue; }
    if (total + ref.size > limits.turnBytes) { skip(`not saved: over the ${size(limits.turnBytes)} limit per message`); continue; }
    if (deadline.aborted) { skip('not saved: the downloads took too long'); continue; }
    const cap = Math.min(limits.perFileBytes, limits.turnBytes - total);
    let got;
    try {
      if (viaWorker) {
        got = await fetchRef(ref, { maxBytes: cap, timeoutMs: Math.max(1000, Math.min(limits.fileTimeoutMs, deadlineAt - Date.now())) });
      } else {
        const res = await fetchFn(ref.url, { redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(limits.fileTimeoutMs)]) });
        if (!res.ok) {
          res.body?.cancel().catch(() => {});
          skip(`not saved: download failed (HTTP ${res.status})`);
          continue;
        }
        got = await readCapped(res, cap);
      }
    } catch (err) {
      log('warn', `chat file ${ref.name} not downloaded: ${err?.message || err}`);
      skip('not saved: download failed');
      continue;
    }
    if (got.tooBig) {
      skip(cap < limits.perFileBytes ? `not saved: over the ${size(limits.turnBytes)} limit per message` : `not saved: over the ${size(limits.perFileBytes)} limit per file`);
      continue;
    }
    const name = viaWorker ? nameByImageBytes(ref.name, got.buf) : ref.name;
    const v = validateAttachmentBuffer(name, got.buf, { maxBytesPerFile: limits.perFileBytes, maxBytesPerBinaryFile: limits.perFileBytes, refuse });
    if (!v.ok) { skip(`not saved: ${v.error}`); continue; }
    total += v.file.bytes;
    const f = v.file;
    const quoted = source.from !== 'message';
    files.push(f.kind === 'text'
      ? { name: f.name, kind: 'text', mime: f.mime, text: f.text, bytes: f.bytes, source, quoted }
      : { name: f.name, kind: f.kind, mime: f.mime, data: f.data, bytes: f.bytes, source, quoted });
  }
  return { files, skipped };
}

export function chatContextBlock(inbound, { saved = [], skipped = [] } = {}) {
  const filesOf = (pick) => [
    ...saved.filter((f) => f.source && pick(f.source)).map((f) => ({ id: f.id, name: f.name })),
    ...skipped.filter((s) => s.source && pick(s.source)).map((s) => ({ name: s.name, note: s.why })),
  ];
  const quote = (q, pick) => {
    const files = filesOf(pick);
    return { author: q.author, at: q.at, link: q.link ?? null, text: q.text, ...(files.length ? { files } : {}) };
  };
  const replyTo = inbound.replyTo ? quote(inbound.replyTo, (s) => s.from === 'reply') : null;
  const history = (inbound.history || []).map((q, index) => quote(q, (s) => s.from === 'history' && s.index === index));
  const own = skipped.filter((s) => s.source && s.source.from === 'message').map((s) => ({ name: s.name, note: s.why }));
  const notes = (inbound.notes || []).filter((n) => typeof n === 'string' && n);
  if (!replyTo && !history.length && !own.length && !notes.length) return null;
  return { kind: 'chat-context', platform: String(inbound.platform || 'chat'),
    ...(replyTo ? { replyTo } : {}), ...(history.length ? { history } : {}), ...(own.length ? { files: own } : {}), ...(notes.length ? { notes } : {}) };
}
