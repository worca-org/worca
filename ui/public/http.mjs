// ui/public/http.mjs — the page's one way to ask the server for JSON. Two shapes over one request: `jsonFetch` gives
// the answer or throws, `jsonResult` never throws. Both take the caller's own `fetch`, so a view can be tested without
// a server; without one they use the page's, looked up at each call.
import { httpError, UNREACHABLE_DETAIL, UNREACHABLE_READ } from './action-errors.mjs';

const unreachable = (method) => (method === 'GET' ? UNREACHABLE_READ : UNREACHABLE_DETAIL);
const isAbort = (err) => Boolean(err) && err.name === 'AbortError';

// An abort can land while the body is still coming in: that is no empty answer, so it goes on to the caller.
async function readBody(res) {
  try { return (await res.json()) ?? {}; } catch (err) {
    if (isAbort(err)) throw err;
    return {};
  }
}

/** A response's JSON body; an empty, broken or null one reads as `{}`. Never throws. */
export const safeJson = (res) => readBody(res).catch(() => ({}));

/** What a failed request says: the server's own words, else its number, else that it could not be reached. With no answer
 *  to anything but a `GET` the person is told to check what was changed, so a read passes its `method`. */
export const refusalText = (status, data, method) => (status ? httpError({ status }, data).message : unreachable(method));

/** `{ res, data }` for any answer, a refusal too. Throws the caller's abort as it is, and a dropped connection as an
 *  error that already holds the sentence a person reads (`status: 0`). */
async function request(method, url, body, { signal, fetch = globalThis.fetch, headers } = {}) {
  const init = { method };
  if (body != null) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  if (headers) init.headers = { ...init.headers, ...headers };
  if (signal) init.signal = signal;
  let res;
  try { res = await fetch(url, init); } catch (err) {
    if (isAbort(err)) throw err;
    throw Object.assign(new Error(unreachable(method), { cause: err }), { status: 0 });
  }
  return { res, data: await readBody(res) };
}

/** The parsed body of an ok answer. A refusal throws `httpError` (`status`, `code`, `data`), see `request` for the rest. */
export async function jsonFetch(method, url, body, opts) {
  const { res, data } = await request(method, url, body, opts);
  if (!res.ok) throw httpError(res, data);
  return data;
}

/** `{ ok, status, data }`, whatever happens. Status 0 is a dropped connection, with no words in `data`: a caller whose
 *  readers look for `data.error` puts `refusalText` there. With `aborted: true` the caller's own abort is marked. */
export async function jsonResult(method, url, body, { aborted = false, ...opts } = {}) {
  try {
    const { res, data } = await request(method, url, body, opts);
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: {}, ...(aborted && isAbort(err) ? { aborted: true } : {}) };
  }
}
