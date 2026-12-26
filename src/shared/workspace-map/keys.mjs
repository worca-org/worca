import { LIMITS } from './limits.mjs';
import { isAzureHost, parseAzurePath } from '../azure-remote.mjs';

const HTTP_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT', 'ALL', 'ANY', '*']);
const PKG_ECOSYSTEMS = Object.freeze(['npm', 'pypi', 'maven', 'go', 'cargo', 'nuget', 'gem', 'composer', 'git']);
const LOCAL_HOSTS = Object.freeze(['localhost', '0.0.0.0', '127.0.0.1', '::1', 'host.docker.internal']);
const PATH_CHARS = /^\/[\w.~!$&'()*+,;=:@%{}\-/]*$/;
const BRACE_PARAM = /\{\*{0,2}[A-Za-z_][\w-]{0,64}(?:\?|:(?:[^{}]|\{[^{}]{0,20}\}){0,200})?\}/g;

// Why: Unbounded, this pattern takes quadratic time: a 1 MB literal of colons would hang the scan.
const USERINFO_END = /:\/\/[^\s/?#'"`]{0,256}:(?!\d{1,5}(?:[/?#]|$))[^\s/'"`@]{0,2048}@/y;
export function queryAt(s) {
  if (typeof s !== 'string') return -1;
  const at = s.indexOf('://');
  USERINFO_END.lastIndex = at;
  const u = at === -1 ? null : USERINFO_END.exec(s);
  const open = [];
  let outer = -1;
  let quoted = -1;
  for (let i = 0; i < s.length; i += 1) {
    if (u && i === at) { i = u.index + u[0].length - 1; continue; }
    const c = s[i];
    const top = open.length ? open[open.length - 1] : '';
    if (top === '{') {
      if (c === '{') open.push('{');
      else if (c === '}') { open.pop(); if (!open.length && quoted !== -1) return outer; }
      else if (c === '"' || c === "'" || c === '`') open.push(c);
      continue;
    }
    if (top && c === '\\') { i += 1; continue; }
    if (top && c === top) { open.pop(); continue; }
    const opens = c === '{' ? 1 : (c === '$' || c === '#') && s[i + 1] === '{' ? 2 : 0;
    if (opens) {
      if (!open.length) outer = i;
      open.push('{');
      i += opens - 1;
    } else if (c === '?' || c === '#') {
      if (!top) return i;
      if (quoted === -1 && /[\w${]/.test(s[i + 1] ?? '')) quoted = i;
    }
  }
  return quoted;
}
export function cutQuery(s) {
  const c = queryAt(s);
  return c > 0 ? s.slice(0, c).trimEnd() || s.slice(0, c) : c === 0 ? s.replace(/=[^]*$/, '=') : s;
}
export function cutCode(e) {
  if (typeof e !== 'string') return e;
  for (let i = 0; i < e.length; i += 1) {
    const q = e[i];
    if (q !== '"' && q !== "'" && q !== '`') continue;
    let j = i + 1;
    while (j < e.length && e[j] !== q) j += e[j] === '\\' ? 2 : 1;
    const at = queryAt(e.slice(i + 1, j));
    if (at !== -1) return e.slice(0, i + 1 + at).trimEnd();
    i = j;
  }
  return e;
}

export function normPath(path) {
  if (typeof path !== 'string') return null;
  let s = path.trim();
  if (!s || s.length > 2048) return null;
  s = s.replace(/\$\{[^}]*\}/g, '{}');
  s = s.replace(BRACE_PARAM, '{}');
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(s) || /^\/\/[^/?#]*/.exec(s);
  if (scheme) s = s.slice(scheme[0].length);
  s = s.replace(/[?#].*$/, '');
  if (/\s/.test(s)) return null;
  if (s === '{}' || s.startsWith('{}/')) s = s.slice(2);
  if (!s.startsWith('/')) s = '/' + s;
  s = s
    .replace(/<[^<>/]*>/g, '{}')
    .replace(/\[[^[\]/]*\]/g, '{}')
    .replace(/\{[^{}/]*\}/g, '{}')
    .replace(/%[sd]/g, '{}')
    .replace(/(^|\/):[A-Za-z_][\w-]*\??(?=\/|$)/g, '$1{}');
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  if (!s) s = '/';
  return PATH_CHARS.test(s) ? s : null;
}

export function normHttp(method, path) {
  const raw = typeof method === 'string' ? method.trim().toUpperCase() : '';
  const m = !raw || raw === 'ANY' || raw === 'ALL' ? '*' : raw;
  if (m !== '*' && !/^[A-Z]+$/.test(m)) return null;
  const p = normPath(path);
  return p ? `http:${m} ${p}` : null;
}

export function normPkg(ecosystem, name) {
  const eco = typeof ecosystem === 'string' ? ecosystem.trim().toLowerCase() : '';
  if (!PKG_ECOSYSTEMS.includes(eco) || typeof name !== 'string') return null;
  let n = name.trim();
  if (!n || n.length > 214 || /\s/.test(n)) return null;
  if (eco === 'pypi') n = n.toLowerCase().replace(/[-_.]+/g, '-');
  else if (eco === 'maven') {
    const parts = n.split(':');
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    n = `${parts[0]}:${parts[1]}`;
  } else if (eco === 'cargo' || eco === 'nuget' || eco === 'gem' || eco === 'composer' || eco === 'git') n = n.toLowerCase();
  return `pkg:${eco}:${n}`;
}

export function hostAlias(value) {
  if (typeof value !== 'string') return null;
  let s = value.trim();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\/\//, '');
  s = s.replace(/^[^@/]*@/, '');
  s = s.split(/[/?#]/)[0];
  if (!s || s.length > 270 || s.startsWith('[')) return null;
  s = s.replace(/:(\d+|\{\}|\$\{[^}]*\})$/, '').toLowerCase();
  if (!s || LOCAL_HOSTS.includes(s) || /^\d+(\.\d+){3}$/.test(s)) return null;
  const label = s.split('.')[0];
  return /^[a-z0-9]([a-z0-9_-]*[a-z0-9])?$/.test(label) ? label : null;
}

const ENV_URL_TAILS = Object.freeze(['url', 'uri', 'host', 'hostname', 'endpoint', 'addr', 'address']);
const ENV_SOFT_TAILS = Object.freeze(['base', 'service', 'svc', 'server', 'api']);
const ENV_HEADS = Object.freeze(['app', 'services', 'service', 'clients', 'client', 'remote', 'upstream', 'config']);

export function envStems(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) return [];
  const toks = value.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[._:\-\s]+/).filter(Boolean);
  let end = toks.length;
  if (!end || !ENV_URL_TAILS.includes(toks[end - 1])) return [];
  end -= 1;
  let start = 0;
  while (start < end - 1 && ENV_HEADS.includes(toks[start])) start += 1;
  const out = [];
  while (end > start) {
    const core = toks.slice(start, end);
    out.push(core.join('-'));
    if (core.length > 1) out.push(core.join('_'));
    if (!ENV_SOFT_TAILS.includes(toks[end - 1])) break;
    end -= 1;
  }
  return [...new Set(out)];
}

export function hostName(value) {
  if (typeof value !== 'string') return null;
  let s = value.trim();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\/\//, '');
  s = s.replace(/^[^@/]*@/, '');
  s = s.split(/[/?#]/)[0];
  if (!s || s.length > 270 || s.startsWith('[')) return null;
  s = s.replace(/:(\d+|\{\}|\$\{[^}]*\})$/, '').toLowerCase();
  if (!s || LOCAL_HOSTS.includes(s) || /^\d+(\.\d+){3}$/.test(s)) return null;
  return /^[a-z0-9]([a-z0-9_-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9_-]*[a-z0-9])?)*$/.test(s) ? s : null;
}

export function remoteSlug(url) {
  if (typeof url !== 'string') return null;
  let s = url.trim();
  if (!s) return null;
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(s);
  if (scp) s = `${scp[1]}/${scp[2]}`;
  else {
    const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(s);
    if (!m) return null;
    s = `${m[1]}/${m[2]}`;
  }
  const slash = s.indexOf('/');
  const host0 = s.slice(0, slash).toLowerCase();
  if (host0 === 'altssh.bitbucket.org') s = `bitbucket.org${s.slice(slash)}`;
  if (isAzureHost(host0)) {
    const az = parseAzurePath(host0, s.slice(slash + 1).replace(/\/+$/, '').replace(/\.git$/i, '').split('/'));
    if (az) s = ['dev.azure.com', az.org, az.project, az.repo].map((x, i) => (i ? encodeURIComponent(x) : x)).join('/');
  }
  s = s.toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '').replace(/\.git$/, '');
  return /^[a-z0-9.-]+\/[\w.~/-]+$/.test(s) ? s : null;
}

export function pathSuffixMatch(consumerPath, providerPath) {
  if (typeof consumerPath !== 'string' || typeof providerPath !== 'string') return false;
  const c = consumerPath.split('/').filter(Boolean);
  const p = providerPath.split('/').filter(Boolean);
  if (!p.length || p.length > c.length) return false;
  const off = c.length - p.length;
  let agree = false;
  let provParam = false;
  let consParam = false;
  let agreeBefore = false;
  let agreeAfter = false;
  for (let i = 0; i < p.length; i += 1) {
    const cs = c[off + i];
    if (p[i] === '{}' || cs === '{}') {
      if (p[i] !== cs) { if (p[i] === '{}') provParam = true; else consParam = true; }
      continue;
    }
    if (p[i] !== cs) return false;
    agree = true;
    if (!consParam) agreeBefore = true;
    if (consParam && !provParam) agreeAfter = true;
  }
  const lead = off === 0 && /^v?\d/.test(p[0]);
  return agree && !(provParam && consParam && !(agreeAfter && (agreeBefore || lead)));
}

export function topicMatches(pattern, name) {
  if (typeof pattern !== 'string' || typeof name !== 'string' || !pattern || !name) return false;
  const p = pattern.split(/([.:])/);
  const n = name.split(/([.:])/);
  for (let i = 0; i < p.length; i += 2) {
    if (p[i] === '#') return true;
    if (p[i] === '>') return n.length > i;
    if (i >= n.length) return false;
    if (i > 0 && p[i - 1] !== n[i - 1]) return false;
    if (p[i] !== '*' && p[i] !== n[i]) return false;
  }
  return p.length === n.length;
}

export function httpTerm(normalisedPath) {
  if (typeof normalisedPath !== 'string' || !normalisedPath.startsWith('/')) return null;
  const segs = normalisedPath.split('/').filter(Boolean);
  const stat = [];
  for (const seg of segs) {
    if (seg.includes('{}')) break;
    stat.push(seg);
  }
  if (!stat.length) return null;
  const term = '/' + stat.join('/');
  return stat.length >= 2 || term.length >= 8 ? term : null;
}

function splitHttpKey(key) {
  const m = /^([A-Za-z]+|\*)\s+(\S.*)$/.exec(key);
  if (m && HTTP_METHODS.includes(m[1].toUpperCase())) return [m[1], m[2]];
  return ['*', key];
}

function normDb(key) {
  const m = /^(db|table):(.*)$/i.exec(key);
  const prefix = m ? m[1].toLowerCase() : 'table';
  const name = (m ? m[2] : key).replace(/["`[\]]/g, '').trim().toLowerCase();
  return /^[\w$-]+(\.[\w$-]+)?$/.test(name) ? `${prefix}:${name}` : null;
}

function normGraphql(key) {
  const op = /^(?:op:|query\s+|mutation\s+|subscription\s+)(\w+)$/i.exec(key);
  if (op) return `graphql:op:${op[1]}`;
  return /^\w+\.\w+$/.test(key) ? `graphql:${key}` : null;
}

export function normKey(kind, key) {
  if (typeof key !== 'string') return null;
  const k = key.trim();
  if (!k) return null;
  switch (kind) {
    case 'http': {
      const [method, path] = splitHttpKey(k);
      return normHttp(method, path);
    }
    case 'pkg': {
      const i = k.indexOf(':');
      return i > 0 ? normPkg(k.slice(0, i), k.slice(i + 1)) : null;
    }
    case 'grpc': {
      const g = k.replace(/^\/+/, '');
      return /^[\w.]*\w(\/\w+)?$/.test(g) ? `grpc:${g}` : null;
    }
    case 'graphql': return normGraphql(k);
    case 'topic': return k.length <= 200 && !/\s/.test(k) ? `topic:${k}` : null;
    case 'db': return normDb(k);
    case 'service': {
      const a = hostAlias(k);
      return a ? `service:${a}` : null;
    }
    case 'other': return `other:${k.toLowerCase().replace(/\s+/g, ' ').slice(0, LIMITS.OTHER_KEY_MAX)}`;
    default: return null;
  }
}

export function normBody(norm) {
  if (typeof norm !== 'string') return '';
  const i = norm.indexOf(':');
  return i < 0 ? norm : norm.slice(i + 1);
}
