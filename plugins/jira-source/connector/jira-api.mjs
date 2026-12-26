import { createWriteStream, rmSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
const err = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, ...extra });

export function authHeader({ email, token }) {
  return email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`;
}

export async function jiraFetch(jira, path, { method = 'GET', body, anonymous = false, timeoutMs = 0 } = {}) {
  const url = `${jira.base}${path}`;
  let res;
  try {
    res = await jira.fetch(url, {
      method,
      headers: { accept: 'application/json', 'content-type': 'application/json', ...(anonymous ? {} : { authorization: authHeader(jira) }),
        'user-agent': 'worca-cc-jira-source', 'x-atlassian-token': 'no-check' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    });
  } catch (e) {
    if (e?.name === 'TimeoutError') throw err('network', `Jira did not answer within ${Math.round(timeoutMs / 1000)} s`);
    throw err('network', `Jira unreachable: ${e?.message || e}`);
  }
  if (res.status === 401) throw err('auth', 'Jira token invalid or expired (or the email does not match it)', { status: 401 });
  if (res.status === 429) {
    const after = res.headers?.get?.('retry-after');
    throw err('rate-limit', `Jira rate limit${after ? ` (retry after ${after}s)` : ''}`);
  }
  let json = null;
  if (res.status !== 204) { try { json = await res.json(); } catch { json = null; } }
  if (!res.ok) {
    const detail = [...(json?.errorMessages || []), ...Object.values(json?.errors || {})].join('; ');
    throw err('plugin', `Jira ${res.status}${detail ? `: ${detail}` : ''} (${method} ${path})`, { status: res.status, body: json });
  }
  return json;
}

export async function jiraDownload(jira, content, { dest, maxBytes, allowHttpRedirect = false } = {}) {
  const site = new URL(jira.base).origin;
  let url;
  try { url = new URL(String(content || '')); } catch { throw err('plugin', 'the attachment has no address Jira serves'); }
  if (url.origin !== site) throw err('plugin', "the attachment's address is not on this Jira site");
  const get = (u, withAuth) => jira.fetch(u.href, { method: 'GET', redirect: 'manual',
    headers: { accept: '*/*', 'user-agent': 'worca-cc-jira-source', ...(withAuth ? { authorization: authHeader(jira) } : {}) } });
  const drop = async (r) => { try { await r.body?.cancel(); } catch {} };
  let res;
  let authed = true;
  try {
    res = await get(url, true);
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location') ? new URL(res.headers.get('location'), url) : null;
      if (!next) throw err('plugin', 'Jira redirected the file without saying where');
      const same = next.origin === site;
      if (!same && next.protocol !== 'https:' && !(allowHttpRedirect && next.protocol === 'http:')) throw err('plugin', 'Jira redirected the file to an address that is not https');
      await drop(res);
      authed = same;
      res = await get(next, same);
      if (res.status >= 300 && res.status < 400) { await drop(res); throw err('plugin', 'Jira redirected the file more than once'); }
    }
  } catch (e) {
    if (e && e.kind) throw e;
    throw err('network', `Jira unreachable: ${e?.message || e}`);
  }
  if (res.status === 401 && authed) { await drop(res); throw err('auth', 'Jira token invalid or expired (or the email does not match it)', { status: 401 }); }
  if (res.status === 403 || res.status === 404) { await drop(res); return { gone: true, ...(res.status === 403 ? { forbidden: true } : {}) }; }
  if (res.status === 429) { await drop(res); throw err('rate-limit', 'Jira rate limit'); }
  if (!res.ok || !res.body) { await drop(res); throw err('plugin', `Jira did not send the file (${res.status})`, { status: res.status }); }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) { await drop(res); return { tooLarge: true, bytes: declared }; }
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
    if (created) { try { rmSync(dest, { force: true }); } catch {} }
    if (e && e.code === 'EEXIST') throw err('plugin', 'a file is already where the download should go');
    if (over) return { tooLarge: true, bytes: written };
    throw err('network', `the download stopped: ${e?.message || e}`);
  }
  return { bytes: written };
}
