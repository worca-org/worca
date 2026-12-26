#!/usr/bin/env node

import http from 'node:http';
import net from 'node:net';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DEFAULT_ALLOW = Object.freeze([
  'api.anthropic.com',
  'github.com', '.github.com', '.githubusercontent.com',
  'registry.npmjs.org',
]);

export function normalizeHost(host) {
  let h = String(host ?? '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  return h.replace(/\.+$/, '');
}

const ONE_HOP = Object.freeze(['proxy-authorization', 'proxy-connection', 'connection', 'upgrade', 'keep-alive', 'te', 'trailer']);
const KEPT = new Set(['content-length', 'transfer-encoding', 'host']);

export function endToEndHeaders(headers) {
  const out = { ...headers };
  const named = String(out.connection || '').split(',').map((h) => h.trim().toLowerCase()).filter((h) => h && !KEPT.has(h));
  for (const h of [...ONE_HOP, ...named]) delete out[h];
  return out;
}

export function sendBody(req, up) {
  const drained = () => up.emit('drain');
  const idle = () => up.destroy();
  // Why: A client may leave once it has sent its whole body: the server must still get the rest.
  const gone = () => { if (!req.complete) up.destroy(); };
  up.on('socket', (s) => s.on('drain', drained).on('timeout', idle));
  up.on('response', () => req.socket.on('close', gone));
  up.on('close', () => {
    up.socket?.off('drain', drained).off('timeout', idle);
    req.socket.off('close', gone);
    req.unpipe(up); req.resume();
  });
  req.pipe(up);
}
export const KEEP_OPEN = Object.freeze({ connection: 'keep-alive' });

export function splitHostPort(target) {
  const s = String(target ?? '').trim();
  const v6 = /^\[([^\]]*)\](?::(\d+))?$/.exec(s);
  if (v6) return { host: normalizeHost(v6[1]), port: v6[2] ? Number(v6[2]) : null };
  const m = /^([^:]*):(\d+)$/.exec(s);
  if (m) return { host: normalizeHost(m[1]), port: Number(m[2]) };
  return { host: normalizeHost(s), port: null };
}

function normalizeEntry(entry) {
  const raw = String(entry ?? '').trim();
  if (!raw) return '';
  const dot = raw.startsWith('.');
  const host = splitHostPort(dot ? raw.slice(1) : raw).host;
  return host ? (dot ? `.${host}` : host) : '';
}

export function parseHostList(str) {
  const out = [];
  for (const part of String(str ?? '').split(',')) {
    const e = normalizeEntry(part);
    if (e && !out.includes(e)) out.push(e);
  }
  return out;
}

export function parseAllow(str) {
  const list = parseHostList(str);
  return list.length ? list : [...DEFAULT_ALLOW];
}

export function hostMatches(host, entry, { subdomainsOnly = false } = {}) {
  const h = normalizeHost(host);
  const e = String(entry || '');
  if (!h || !e) return false;
  if (!e.startsWith('.')) return h === e;
  return h.endsWith(e) || (!subdomainsOnly && h === e.slice(1));
}

export function isAllowed(host, allow) {
  return (allow || []).some((a) => hostMatches(host, a));
}

export function readEgressPolicy(env = process.env) {
  const raw = String(env.WORCA_EGRESS_MODE ?? '').trim();
  const allow = parseHostList(env.WORCA_EGRESS_ALLOW);
  const deny = parseHostList(env.WORCA_EGRESS_DENY);
  if (!raw) return { mode: 'open', enforced: false, allow, deny };
  const m = raw.toLowerCase();
  if (m === 'open') return { mode: 'open', enforced: false, allow, deny };
  if (m === 'block') return { mode: 'block', enforced: true, allow, deny };
  if (m === 'allow') return { mode: 'allow', enforced: true, allow, deny };
  return { mode: 'allow', enforced: true, allow, deny, invalidMode: raw };
}

export function decide(host, policy) {
  const h = normalizeHost(host);
  if (!h) return { ok: false, rule: 'not-allowed' };
  const opts = { subdomainsOnly: true };
  if ((policy.deny || []).some((e) => hostMatches(h, e, opts))) return { ok: false, rule: 'deny' };
  if (policy.mode === 'open' || policy.mode === 'block') return { ok: true, rule: 'open' };
  if ((policy.allow || []).some((e) => hostMatches(h, e, opts))) return { ok: true, rule: 'allow' };
  return { ok: false, rule: 'not-allowed' };
}

export function refusalText(host, policy) {
  if (!policy) return `egress denied: ${host}\n`;
  const why = policy.mode === 'block' || (policy.deny || []).some((e) => hostMatches(host, e, { subdomainsOnly: true }))
    ? 'it is on the blocklist'
    : 'it is not on the allowlist';
  return `worca: outbound connection to ${host} refused: your organization's outbound network policy `
    + `blocks this host (${why}). Ask an administrator to change the policy if this host is needed.\n`;
}

export const PROXY_LIMITS = Object.freeze({
  maxConnections: 512,
  maxHeaderSize: 16 * 1024,
  headersTimeoutMs: 30_000,
  connectTimeoutMs: 30_000,
  idleTimeoutMs: 10 * 60_000,
});

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '::1']);
const validPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
const HOST_RE = /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*|[0-9a-f:.]*:[0-9a-f:.]*)$/;

export function createProxy({ allow, policy = null, log = () => {}, limits = {}, connector: first = null }) {
  const BASE = { ...PROXY_LIMITS, ...limits };
  const L = BASE;
  let current = { connector: first, L: BASE };
  const uses = new Map();
  const retired = new Set();
  const take = (c) => { if (c) uses.set(c, (uses.get(c) || 0) + 1); };
  const drop = (c) => {
    if (!c) return;
    const n = (uses.get(c) || 1) - 1;
    if (n > 0) { uses.set(c, n); return; }
    uses.delete(c);
    if (retired.delete(c)) { try { c.close(); } catch {} }
  };
  const pin = (cur, ...emitters) => {
    if (emitters.some((e) => e.destroyed || e.closed)) return () => {};
    take(cur.connector);
    let done = false;
    const release = () => { if (!done) { done = true; drop(cur.connector); } };
    for (const e of emitters) e.once('close', release);
    return release;
  };
  const ownAgent = new http.Agent({ keepAlive: false });
  const permits = policy ? (host) => decide(host, policy).ok : (host) => isAllowed(host, allow);
  const say = (line) => { try { log(line); } catch {} };
  const verdict = (ok, method, target) => say(`${new Date().toISOString()} ${ok ? 'ALLOW' : 'DENY'} ${method} ${target}`);
  const refusal = (host) => {
    const body = refusalText(host, policy);
    return { body, headers: { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(body), 'x-worca-egress': 'denied' } };
  };
  const rawReply = (socket, status, headers = {}, body = '') => {
    const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    try { if (socket.writable) socket.end(`HTTP/1.1 ${status}\r\n${lines}connection: close\r\n\r\n${body}`); } catch {}
    socket.destroy?.();
  };
  function upstreamTunnel(cur, clientSocket, head, host, port) {
    let up = null;
    clientSocket.on('close', () => { if (up) up.destroy(); });
    cur.connector.tunnel({ host, port }).then(({ socket, rest }) => {
      up = socket;
      if (clientSocket.destroyed) { socket.destroy(); return; }
      socket.setTimeout(cur.L.idleTimeoutMs, () => { socket.destroy(); clientSocket.destroy(); });
      socket.on('error', () => clientSocket.destroy());
      socket.on('close', () => clientSocket.destroy());
      try {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest && rest.length) clientSocket.write(rest);
        if (head && head.length) socket.write(head);
      } catch { socket.destroy(); clientSocket.destroy(); return; }
      socket.pipe(clientSocket);
      clientSocket.pipe(socket);
    }, (err) => {
      const status = Number(err && err.status) || 502;
      const body = `Worca: ${err && err.message ? err.message : 'the corporate proxy failed'}\n`;
      rawReply(clientSocket, `${status} ${http.STATUS_CODES[status] || 'Bad Gateway'}`, {
        'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(body),
        ...(err && err.needsLogin ? { 'x-worca-proxy': 'needs-login' } : {}),
      }, body);
    });
  }
  const selfPorts = new Set();
  const isSelf = (host, port) => {
    const a = server.address();
    return LOOPBACK_NAMES.has(host) && ((!!a && port === a.port) || selfPorts.has(port));
  };

  function onRequest(req, res) {
    const cur = current;
    pin(cur, res);
    const { connector, L } = cur;
    // Why: Without this the short limit for the head stays on and cuts every answer that takes longer.
    req.socket.setTimeout(L.idleTimeoutMs);
    req.on('error', () => res.destroy());
    let url;
    try { url = new URL(req.url); } catch { url = null; }
    if (!url || url.protocol !== 'http:' || !url.hostname) {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('bad proxy request: an absolute http:// URL is required\n');
      return;
    }
    const host = normalizeHost(url.hostname);
    const port = url.port ? Number(url.port) : 80;
    if (isSelf(host, port)) { res.writeHead(400, { 'x-worca-proxy': 'local' }).end(); return; }
    if (!permits(host)) {
      verdict(false, req.method, url.host);
      const r = refusal(host);
      res.writeHead(403, r.headers).end(r.body);
      return;
    }
    verdict(true, req.method, url.host);
    if (connector && connector.route(host) === 'upstream') { connector.forward(req, res, { host, port, url }); return; }
    const up = http.request({ host, port, method: req.method, path: url.pathname + url.search,
      headers: { ...endToEndHeaders(req.headers), ...KEEP_OPEN }, timeout: L.connectTimeoutMs,
      agent: connector && connector.directAgent ? connector.directAgent : ownAgent });
    up.on('timeout', () => up.destroy(new Error('upstream timeout')));
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end(`bad gateway: ${host} did not answer\n`);
      else res.destroy();
    });
    up.on('response', (ur) => {
      up.setTimeout(L.idleTimeoutMs);
      ur.on('error', () => res.destroy());
      try { res.writeHead(ur.statusCode, endToEndHeaders(ur.headers)); } catch { res.destroy(); up.destroy(); return; }
      ur.pipe(res);
    });
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    sendBody(req, up);
  }

  function onConnect(req, clientSocket, head) {
    const cur = current;
    const { connector, L } = cur;
    clientSocket.on('error', () => clientSocket.destroy());
    clientSocket.setTimeout(L.idleTimeoutMs, () => clientSocket.destroy());
    const { host, port } = splitHostPort(req.url);
    if (!host || port === null || !validPort(port) || !HOST_RE.test(host)) {
      verdict(false, 'CONNECT', String(req.url).slice(0, 200));
      rawReply(clientSocket, '400 Bad Request', { 'content-type': 'text/plain' }, 'bad CONNECT target: host:port is required\n');
      return;
    }
    if (isSelf(host, port)) { rawReply(clientSocket, '400 Bad Request'); return; }
    if (!permits(host)) {
      verdict(false, 'CONNECT', req.url);
      const r = refusal(host);
      rawReply(clientSocket, '403 Forbidden', r.headers, r.body);
      return;
    }
    verdict(true, 'CONNECT', req.url);
    pin(cur, clientSocket);
    if (connector && connector.route(host) === 'upstream') { upstreamTunnel(cur, clientSocket, head, host, port); return; }
    let connected = false;
    const up = net.connect({ port, host });
    up.setTimeout(L.connectTimeoutMs, () => up.destroy(new Error('upstream timeout')));
    up.on('connect', () => {
      connected = true;
      up.setTimeout(L.idleTimeoutMs, () => { up.destroy(); clientSocket.destroy(); });
      try {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) up.write(head);
      } catch { up.destroy(); clientSocket.destroy(); return; }
      up.pipe(clientSocket);
      clientSocket.pipe(up);
    });
    up.on('error', (err) => {
      if (connected) { clientSocket.destroy(); return; }
      const timeout = err && err.message === 'upstream timeout';
      rawReply(clientSocket, timeout ? '504 Gateway Timeout' : '502 Bad Gateway', { 'content-type': 'text/plain' },
        `${timeout ? 'gateway timeout' : 'bad gateway'}: ${host} did not answer\n`);
    });
    up.on('close', () => { if (connected) clientSocket.destroy(); });
    clientSocket.on('close', () => up.destroy());
  }

  const server = http.createServer({
    maxHeaderSize: L.maxHeaderSize,
    headersTimeout: L.headersTimeoutMs,
    // Why: Node ends a request after 5 minutes by default, which would cut a long upload.
    requestTimeout: 0,
  }, (req, res) => {
    try { onRequest(req, res); } catch { try { res.destroy(); } catch {} }
  });
  server.maxConnections = L.maxConnections;
  server.addSelfPort = (p) => { selfPorts.add(p); };
  // Why: Add no 'timeout' listener here: with one, Node leaves an idle socket open and they pile up.
  server.setTimeout(L.idleTimeoutMs);
  server.on('connection', (socket) => { socket.setTimeout(L.headersTimeoutMs); });

  server.on('clientError', (err, socket) => {
    const status = err && err.code === 'HPE_HEADER_OVERFLOW' ? '431 Request Header Fields Too Large'
      : err && err.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout' : '400 Bad Request';
    rawReply(socket, status);
  });
  server.on('connect', (req, clientSocket, head) => {
    try { onConnect(req, clientSocket, head); } catch { clientSocket.destroy(); }
  });

  server.useConnector = (next = null, nextLimits = {}) => {
    const prev = current.connector;
    current = { connector: next, L: { ...BASE, ...nextLimits } };
    if (next) retired.delete(next);
    if (prev && prev !== next) {
      if (uses.get(prev)) retired.add(prev);
      else { try { prev.close(); } catch {} }
    }
    return prev;
  };
  server.connector = () => current.connector;

  return server;
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isEntryPoint()) {
  const port = Number(process.env.WORCA_EGRESS_PORT) || 3128;
  const policy = readEgressPolicy(process.env);
  // Why: With no mode the policy reads as open: passing it here would let every host through.
  const opts = String(process.env.WORCA_EGRESS_MODE ?? '').trim()
    ? { policy }
    : { allow: parseAllow(process.env.WORCA_EGRESS_ALLOW) };
  const server = createProxy({ ...opts, log: (line) => process.stdout.write(line + '\n') });
  server.listen(port, '0.0.0.0', () => {
    const what = opts.policy
      ? `mode = ${policy.mode}; allow = ${policy.mode === 'allow' ? policy.allow.join(', ') : '(any)'}; deny = ${policy.deny.join(', ') || '(none)'}`
      : `allow = ${opts.allow.join(', ')}`;
    process.stdout.write(`worca-egress-proxy listening on :${port}; ${what}\n`);
  });
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
}
