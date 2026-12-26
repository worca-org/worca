import { isIP } from 'node:net';
import { httpsTransport, looksLikeData, WEB_LIMITS } from '../ask/web-fetch.mjs';
import { linksIn } from '../../shared/workflow-tests/exact-checks.mjs';

export const linkDefaults = { transport: httpsTransport };
export const LINKS_MAX = 20;
export const LINK_TIMEOUT_MS = 15_000;
export const LINKS_DEADLINE_MS = 120_000;
const LINK_REDIRECTS = 3;
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const REFUSES_BOTS = new Set([401, 403, 429]);
const HEADERS = Object.freeze({ 'user-agent': 'worca-link-check/1', accept: '*/*' });
const clip = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const HOST_MAX_CHARS = 100;
const LABEL_WORDY_CHARS = 25;
const LABEL_ENCODED_CHARS = 16;
function labelLooksEncoded(label) {
  const s = label.replace(/-/g, '');
  if (s.length < LABEL_ENCODED_CHARS || !/^[a-z0-9]+$/.test(s)) return false;
  if (/^[0-9a-f]+$/.test(s) && /\d/.test(s)) return true;
  if ((s.match(/[a-z](?=\d)|\d(?=[a-z])/g) || []).length >= 3) return true;
  const letters = s.replace(/\d/g, '');
  return (letters.match(/[aeiouy]/g) || []).length * 4 < letters.length;
}
function hostCarriesData(hostname) {
  if (hostname.length > HOST_MAX_CHARS) return true;
  return hostname.toLowerCase().split('.').slice(0, -2).some((l) => looksLikeData(l, LABEL_WORDY_CHARS) || labelLooksEncoded(l));
}

// Why: Worca opens whatever a result wrote: encoded data in the path would send an example's data to any public host.
export function linkCarriesData(url) {
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  const q = url.search.replace(/^\?/, '');
  return url.href.length > WEB_LIMITS.urlMaxChars || q.length > WEB_LIMITS.queryMaxChars || url.pathname.length > WEB_LIMITS.pathMaxChars
    || hostCarriesData(url.hostname) || looksLikeData(dec(url.pathname)) || looksLikeData(dec(q));
}

export function linkUrlOk(url) {
  // Why: A link's user and password would be sent to its host in an Authorization header.
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port) return false;
  return !isIP(url.hostname.replace(/^\[|\]$/g, ''));
}

function untilAborted(p, signal) {
  const close = () => p.then((r) => { try { r.destroy(); } catch {} }, () => {});
  if (signal.aborted) { close(); return Promise.reject(signal.reason); }
  return new Promise((resolve, reject) => {
    const onAbort = () => { close(); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    p.then((r) => { signal.removeEventListener('abort', onAbort); resolve(r); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}

export async function linkState(raw, { transport = linkDefaults.transport, timeoutMs = LINK_TIMEOUT_MS, signal = null } = {}) {
  let url;
  try { url = new URL(raw); } catch { return 'broken'; }
  for (let hop = 0; hop <= LINK_REDIRECTS; hop += 1) {
    if (url.protocol === 'http:') { try { url = new URL(`https:${url.href.slice('http:'.length)}`); } catch { return 'broken'; } }
    if (!linkUrlOk(url)) return 'broken';
    if (linkCarriesData(url)) return 'skipped';
    if (signal?.aborted) return 'unreached';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const hopSignal = signal ? AbortSignal.any([ctrl.signal, signal]) : ctrl.signal;
    let res;
    try { res = await untilAborted(transport({ url, signal: hopSignal, headers: HEADERS }), hopSignal); } catch (e) {
      if (signal?.aborted) return 'unreached';
      return hop === 0 && !(e && e.code === 'EWORCA_BLOCKED') ? 'unreached' : 'broken';
    } finally { clearTimeout(timer); }
    try { res.destroy(); } catch {}
    if ((res.status >= 200 && res.status < 300) || REFUSES_BOTS.has(res.status)) return 'works';
    const to = res.headers && res.headers.location;
    if (!REDIRECT.has(res.status) || typeof to !== 'string') return 'broken';
    try { url = new URL(to, url); } catch { return 'broken'; }
  }
  return 'broken';
}

export async function checkLinks(text, { transport = linkDefaults.transport, timeoutMs = LINK_TIMEOUT_MS, max = LINKS_MAX,
  deadlineMs = LINKS_DEADLINE_MS, now = Date.now } = {}) {
  const links = linksIn(text);
  if (!links.length) return { met: true, value: 'No links' };
  let answered = false;
  const counted = async (o) => { const r = await transport(o); answered = true; return r; };
  const until = now() + deadlineMs;
  const deadline = new AbortController();
  const cap = setTimeout(() => deadline.abort(), Math.max(0, deadlineMs));
  const states = [];
  try {
    for (const u of links.slice(0, max)) {
      if (deadline.signal.aborted || now() >= until) break;
      const state = await linkState(u, { transport: counted, timeoutMs, signal: deadline.signal });
      if (state === 'unreached' && deadline.signal.aborted) break;
      states.push([u, state]);
    }
  } finally { clearTimeout(cap); }
  if (!states.length) return { met: false, notChecked: true, value: 'Not checked: Worca could not reach these links' };
  const broken = states.filter(([, s]) => s === 'broken' || (answered && s === 'unreached')).map(([u]) => u);
  if (!broken.length && states.some(([, s]) => s === 'unreached')) {
    return { met: false, notChecked: true, value: 'Not checked: Worca could not reach these links' };
  }
  if (broken.length) return { met: false, value: `Not working: ${clip(broken[0])}${broken.length > 1 ? ` and ${broken.length - 1} more` : ''}` };
  const checked = states.filter(([, s]) => s !== 'skipped').length;
  if (!checked) return { met: false, notChecked: true, value: 'Not checked: Worca does not open links that may carry data' };
  return { met: true, value: checked < links.length ? `Met · ${checked} of ${links.length} checked` : 'Met' };
}
