import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

export function fetchUpstream(url, { method = 'GET', headers = {}, timeout = 0 } = {}) {
  const req = new EventEmitter();
  const ac = new AbortController();
  let res = null;
  let destroyed = false;
  let timer = null;
  const idle = () => {
    if (!timeout || destroyed) return;
    clearTimeout(timer);
    timer = setTimeout(() => req.emit('timeout'), timeout);
    timer.unref?.();
  };

  req.destroy = (err) => {
    if (destroyed) return req;
    destroyed = true;
    clearTimeout(timer);
    const e = err || Object.assign(new Error(res ? 'aborted' : 'socket hang up'), { code: 'ECONNRESET' });
    if (res && !res.readableEnded) res.destroy(e);
    ac.abort();
    if (err || !res) process.nextTick(() => req.emit('error', e));
    return req;
  };

  req.end = (body) => {
    const h = {};
    for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== 'content-length') h[k] = Array.isArray(v) ? v.join(', ') : v;
    const withBody = body && body.length && method !== 'GET' && method !== 'HEAD';
    idle();
    fetch(url, { method, headers: h, body: withBody ? body : undefined, redirect: 'manual', signal: ac.signal }).then((r) => {
      if (destroyed) { r.body?.cancel().catch(() => {}); return; }
      res = r.body ? Readable.fromWeb(r.body) : Readable.from([]);
      res.statusCode = r.status;
      res.headers = Object.fromEntries(r.headers);
      res.on('data', idle);
      res.on('end', () => clearTimeout(timer));
      res.on('error', () => clearTimeout(timer));
      idle();
      req.emit('response', res);
    }, (err) => {
      clearTimeout(timer);
      if (!destroyed) { destroyed = true; req.emit('error', err); }
    });
    return req;
  };
  return req;
}
