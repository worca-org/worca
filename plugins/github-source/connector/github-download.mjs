// plugins/github-source/connector/github-download.mjs
// How the GitHub connector reaches a file that lives on a GitHub issue (an image or file dropped into a comment). GitHub has no
// attachments API: the files sit on github.com/user-attachments/…, user-images.githubusercontent.com/… and
// github.com/<owner>/<repo>/files/…, and a download redirects to a signed address on *.githubusercontent.com. One rule for every
// request to a file host, the size probe and the download alike: https only, an allow-listed host, redirects followed by hand
// and every hop checked again, and NO Authorization header on any hop, so the token never leaves the API host.
import { createWriteStream, rmSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Redirects followed before giving up. */
export const MAX_HOPS = 3;

const err = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, ...extra });

/** Is this address one a file may be read from? https, on github.com or a *.githubusercontent.com host. */
export function allowedUrl(u) {
  let url;
  try { url = u instanceof URL ? u : new URL(String(u)); } catch { return false; }
  const host = url.hostname.toLowerCase();
  return url.protocol === 'https:' && (host === 'github.com' || host.endsWith('.githubusercontent.com'));
}

/**
 * One GET through the allow-list: returns the final Response (its body unread). The first address and every redirect target are
 * checked; an address off the list throws `{ kind: 'plugin', offList: true }`, a network failure `network`. `headers` never
 * carries an Authorization header, whatever the caller passes.
 */
export async function fetchChecked({ url, headers = {}, fetch }) {
  const safe = Object.fromEntries(Object.entries({ accept: '*/*', 'user-agent': 'worca-cc-github-source', ...headers })
    .filter(([k]) => k.toLowerCase() !== 'authorization'));
  let next = new URL(String(url));
  for (let hop = 0; ; hop += 1) {
    if (!allowedUrl(next)) throw err('plugin', 'the file is not on a GitHub file address', { offList: true });
    let res;
    try { res = await fetch(next.href, { method: 'GET', redirect: 'manual', headers: safe }); } catch (e) {
      throw err('network', `GitHub unreachable: ${e?.message || e}`);
    }
    if (!(res.status >= 300 && res.status < 400)) return res;
    try { await res.body?.cancel(); } catch { /* nothing to read */ }
    const to = res.headers.get('location');
    if (!to) throw err('plugin', 'GitHub redirected the file without saying where');
    if (hop >= MAX_HOPS) throw err('plugin', 'GitHub redirected the file too many times');
    next = new URL(to, next);
  }
}

/**
 * A file's body streamed into `dest`, a path the host made: created exclusively (never overwrites), removed on any failure, the
 * byte cap enforced while it streams. → `{ bytes, mime }` | `{ tooLarge: true, bytes }` | `{ gone: true, forbidden?: true }`.
 */
export async function downloadTo({ url, dest, maxBytes, fetch }) {
  const res = await fetchChecked({ url, fetch });
  const drop = async () => { try { await res.body?.cancel(); } catch { /* nothing to read */ } };
  if (res.status === 401 || res.status === 403) { await drop(); return { gone: true, forbidden: true }; }   // a file that needs a browser session
  if (res.status === 404 || res.status === 410) { await drop(); return { gone: true }; }
  if (res.status === 429) { await drop(); throw err('rate-limit', 'GitHub rate limit'); }
  if (!res.ok || !res.body) { await drop(); throw err('plugin', `GitHub did not send the file (${res.status})`, { status: res.status }); }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) { await drop(); return { tooLarge: true, bytes: declared }; }
  let written = 0;
  let over = false;
  const counter = new Transform({ transform(chunk, _enc, cb) {
    written += chunk.length;
    if (written > maxBytes) { over = true; cb(new Error('the file is larger than allowed')); } else cb(null, chunk);
  } });
  let created = false;
  const out = createWriteStream(dest, { flags: 'wx', mode: 0o600 });
  out.once('open', () => { created = true; });
  try {
    await pipeline(Readable.fromWeb(res.body), counter, out);
  } catch (e) {
    if (created) { try { rmSync(dest, { force: true }); } catch { /* the host removes its folder anyway */ } }
    if (e && e.code === 'EEXIST') throw err('plugin', 'a file is already where the download should go');
    if (over) return { tooLarge: true, bytes: written };
    throw err('network', `the download stopped: ${e?.message || e}`);
  }
  return { bytes: written, mime: (res.headers.get('content-type') || '').split(';')[0].trim() };
}
