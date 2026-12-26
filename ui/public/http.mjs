import { httpError, UNREACHABLE_DETAIL, UNREACHABLE_READ } from './action-errors.mjs';

const unreachable = (method) => (method === 'GET' ? UNREACHABLE_READ : UNREACHABLE_DETAIL);
const isAbort = (err) => Boolean(err) && err.name === 'AbortError';

async function readBody(res) {
  try { return (await res.json()) ?? {}; } catch (err) {
    if (isAbort(err)) throw err;
    return {};
  }
}

export const safeJson = (res) => readBody(res).catch(() => ({}));

export const refusalText = (status, data, method) => (status ? httpError({ status }, data).message : unreachable(method));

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

export async function jsonFetch(method, url, body, opts) {
  const { res, data } = await request(method, url, body, opts);
  if (!res.ok) throw httpError(res, data);
  return data;
}

export async function jsonResult(method, url, body, { aborted = false, ...opts } = {}) {
  try {
    const { res, data } = await request(method, url, body, opts);
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: {}, ...(aborted && isAbort(err) ? { aborted: true } : {}) };
  }
}
