// plugins/github-source/connector/github-attachments.mjs
// Files on a GitHub issue. GitHub has no attachments API: a file or image dropped into an issue or comment is a link in its
// Markdown (or HTML). findAttachments reads those links; probeAttachments sizes each one without the token (github-download.mjs
// holds the one rule for every request to a file host). A file that cannot be sized is kept, marked unreachable, never dropped:
// the product owner sees that it exists and why it could not come along.
import { createHash } from 'node:crypto';
import { fetchChecked } from './github-download.mjs';

/** At most this many files are listed for one issue. */
export const MAX_ATTACHMENTS = 10;
export const PROBE_CONCURRENCY = 4;
/** One probe, and all of them together. */
export const PROBE_EACH_MS = 4_000;
export const PROBE_BUDGET_MS = 8_000;

const EXT_BY_MIME = Object.freeze({
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg',
  'application/pdf': '.pdf', 'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv', 'application/json': '.json',
  'application/zip': '.zip', 'video/mp4': '.mp4', 'video/quicktime': '.mov',
});
const HAS_EXT = /\.[A-Za-z0-9]{1,5}$/;
const NAME_MAX = 100;

/** The address of a file GitHub hosts for an issue, normalised (no fragment), or null for anything else. */
export function attachmentUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  const p = u.pathname;
  const ok = (host === 'github.com' && (/^\/user-attachments\/(?:assets|files)\/[^/]+/.test(p) || /^\/[^/]+\/[^/]+\/files\/\d+\/[^/]+/.test(p)))
    || (host === 'user-images.githubusercontent.com' && p.length > 1);
  if (!ok) return null;
  u.hash = '';
  return u.href;
}

/** A file name from the address when it carries one (…/files/<id>/<name>), else ''. */
function nameInUrl(url) {
  const m = /\/files\/(?:\d+\/)?([^/]+)$/.exec(new URL(url).pathname);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

const clean = (v) => String(v ?? '').replace(/[/\\#:*?"<>|\u0000-\u001f\u007f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();

/** The name a file is offered under: its own name, else the alt/link text; the extension from the type when the name has none. */
export function nameFor(item, mime = '') {
  let base = clean(item.name || item.alt || item.text || '');
  const ext = EXT_BY_MIME[String(mime).split(';')[0].trim().toLowerCase()] || '';
  if (!base) base = `attachment-${item.id.slice(1, 7)}`;
  return HAS_EXT.test(base) ? base : `${base}${ext}`;
}

const MD = /(!?)\[([^\]]*)\]\(\s*<?(https:\/\/[^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const IMG = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const ANCHOR = /<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

/** The file links of one text, in the order they appear: { url, alt?, text? }. */
function linksIn(text) {
  const found = [];
  const s = String(text ?? '');
  for (const m of s.matchAll(MD)) found.push({ at: m.index, url: m[3], ...(m[1] ? { alt: m[2] } : { text: m[2] }) });
  for (const m of s.matchAll(IMG)) found.push({ at: m.index, url: m[1], alt: (/\balt\s*=\s*["']([^"']*)["']/i.exec(m[0]) || [])[1] || '' });
  for (const m of s.matchAll(ANCHOR)) found.push({ at: m.index, url: m[1], text: m[2].replace(/<[^>]*>/g, '') });
  return found.sort((a, b) => a.at - b.at);
}

/**
 * The files an issue's body and comments link to: `[{ id, url, name?, alt?, text?, created? }]`, de-duplicated by address, at most
 * MAX_ATTACHMENTS, the issue's own first. `id` is 'a' + 16 hex of sha1(url): stable between the preview and the create.
 * `comments`: `[{ body, created }]`.
 */
export function findAttachments({ body, comments = [], created = null } = {}) {
  const out = [];
  const seen = new Set();
  const blocks = [{ text: body, created }, ...comments.map((c) => ({ text: c && c.body, created: (c && c.created) || null }))];
  for (const b of blocks) {
    for (const l of linksIn(b.text)) {
      const url = attachmentUrl(l.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const id = `a${createHash('sha1').update(url).digest('hex').slice(0, 16)}`;
      const name = nameInUrl(url);
      out.push({ id, url, ...(name ? { name } : {}), ...(l.alt ? { alt: l.alt } : {}), ...(l.text ? { text: l.text } : {}), created: b.created });
      if (out.length >= MAX_ATTACHMENTS) return out;
    }
  }
  return out;
}

const withDeadline = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { kind: 'network' })), ms);
  promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

/** One file's size and type from a ranged GET (not HEAD), through the token-free checked fetch. */
async function probeOne(item, { fetch, eachMs, deadline }) {
  const left = Math.min(eachMs, deadline - Date.now());
  const unreachable = { id: item.id, name: nameFor(item), mime: '', bytes: 0, created: item.created || null, unreachable: true };
  if (left <= 0) return unreachable;
  const signal = AbortSignal.timeout(left);
  let res;
  try {
    res = await withDeadline(fetchChecked({ url: item.url, headers: { range: 'bytes=0-0' }, fetch: (u, init) => fetch(u, { ...init, signal }) }), left);
  } catch (e) {
    return e && e.offList ? null : unreachable;
  }
  try { await res.body?.cancel(); } catch { /* nothing to read */ }
  const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  let bytes = null;
  if (res.status === 206) {
    const total = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
    bytes = total ? Number(total[1]) : null;
  } else if (res.status === 200) {
    const n = Number(res.headers.get('content-length'));
    bytes = res.headers.has('content-length') && Number.isFinite(n) ? n : null;
  } else if (res.status === 416) bytes = 0;   // nothing to range over: the file is empty
  if (bytes === null) return unreachable;
  return { id: item.id, name: nameFor(item, mime), mime, bytes, created: item.created || null };
}

/**
 * Size every file: `[{ id, name, mime, bytes, created, unreachable? }]`, in order, at most PROBE_CONCURRENCY at a time, each within
 * eachMs and all within budgetMs. A file that answers 401/403/404, errs, times out or is not reached before the budget is spent
 * stays listed with `unreachable: true, bytes: 0`; only an address the allow-list rejects (a redirect off GitHub) is left out.
 */
export async function probeAttachments(items, { fetch, eachMs = PROBE_EACH_MS, budgetMs = PROBE_BUDGET_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await probeOne(items[i], { fetch, eachMs, deadline });
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, items.length) }, worker));
  return results.filter(Boolean);
}
