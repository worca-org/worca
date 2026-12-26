import { envStems, hostAlias, hostName } from '../../../../shared/workspace-map/keys.mjs';
import { authorityEnd, notPort } from './text.mjs';

export const aliasOf = (host) => hostAlias(host);

const INTERNAL_SUFFIXES = Object.freeze(['.internal', '.local', '.localhost', '.lan', '.svc', '.cluster.local', '.consul', '.docker', '.home.arpa']);
export const internalHost = (host) => typeof host === 'string' && !!host && (!host.includes('.') || INTERNAL_SUFFIXES.some((s) => host.endsWith(s)));

const DB_SCHEMES = /^(postgres|postgresql|mysql|mariadb|mongodb|mongodb\+srv|mssql|sqlserver|cockroachdb|clickhouse)$/i;
const SERVICE_SCHEMES = /^(amqp|amqps|nats|kafka|redis|rediss|tcp|ws|wss|grpc|grpcs|lb)$/i;
// Why: Keep the scheme length bounded: without a limit a 1 MB value such as a.a.a.a hangs the scan for minutes.
const URL_RE = /\b((?:jdbc:)?[a-z][a-z0-9+.-]{1,20}):\/\/((?:\$\(\w{1,100}\)|[^\s"'<>`,;|)]){1,2048})/gi;
const CUT_IN_USERINFO_RE = /[,;')|"<>`](?:[^\s"<>`@:]|:(?!\/\/)){0,2048}@/y;
const CRED_PARAM_RE = /^[\w.-]{0,40}(?:pass(?:word)?|passwd|pwd|secret|token)[\w.-]{0,40}=/i;
const SQLSERVER_PROP_RE = /^;\s{0,8}[A-Za-z][\w ]{0,40}=/;
const inCredParam = (rest) => { const q = rest.indexOf('?'); const i = Math.max(q, rest.lastIndexOf('&')); return q !== -1 && CRED_PARAM_RE.test(rest.slice(i + 1, i + 90)); };
const HOST_ONLY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}(?:\.[A-Za-z0-9-]{1,63}){0,8}(?::\d{1,5})?$/;
const ADO_DB_RE = /(?:^|;)\s*(?:Database|Initial Catalog)\s*=\s*([^;]+)/i;
const ADO_HOST_RE = /(?:^|;)\s*(?:Server|Host|Data Source|Address|Addr)\s*=\s*([^;]+)/i;
const SQLSERVER_DB_ALL_RE = /;\s*database(?:Name)?\s*=\s*([^;]+)/gi;
const PLACEHOLDER_RE = /\$\{|\$\(\w|\{\{|%\(|^\$[A-Za-z_]/;
const HOST_KEY_RE = /(host|hostname|addr|address|endpoint|server)$/i;
const PORT_TEMPLATE_RE = /:(?:\d*|\$\{[^{}]{0,200}\}|\$\(\w{1,100}\)|\{\{?[\w.-]{0,100}\}?\}|%\w{1,100}%|\$\w{1,100})$/;
const BROKER_KEY_RE = /(?:^|[-_.])(?:bootstrap[-_.]?servers|brokers|broker[-_.]list)(?:\.\d+)?$/i;
const brokerKey = (k) => BROKER_KEY_RE.test(k) && /kafka|bootstrap|binder|broker[-_.]list|msk|redpanda/i.test(k);
const NOT_HOST_RE = /^(?:true|false|yes|no|on|off|none|null|nil|default|always|never|enabled?|disabled?|auto|any|all)$/i;
// Why: On a public host the text after /hooks/ or /webhooks/ is the token: kept as a route key, it lands in the map.
const SECRET_PATH_RE = /\/(?:hooks?|webhooks?|webhookb2)\/[^/?#]|\/with\/key\//i;
// Why: A looser word rule takes a token of letters and many digits for a
// slug, and the token lands in the map as a route key.
const SLUG_PIECE_RE = /^(?:[a-z]{2,}\d{0,4}|[A-Z][a-z]+\d{0,4}|\d{1,8}|v\d+)$/;
const tokenSegment = (path) => path.split('/').some((s) => s.length >= 16 && /^[\w=+-]+$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s)
  && !s.split(/[-_]/).every((p) => SLUG_PIECE_RE.test(p)));
const HOOK_HOST_RE = /^hooks?\./i;
export const SECRET_PATH_HOST_RE = /^(?:hooks\.slack\.com|(?:ptb\.|canary\.)?discord(?:app)?\.com|[a-z0-9-]{1,63}\.webhook\.office\.com|api\.telegram\.org)$/i;

export function splitAuthority(rest) {
  const s = String(rest ?? '');
  const end = authorityEnd(s);
  const auth = end === -1 ? s : s.slice(0, end);
  const tail = end === -1 ? '' : s.slice(end);
  const host = auth.slice(auth.lastIndexOf('@') + 1).split(',')[0];
  return { host, path: /^[^?#]*/.exec(tail)[0] };
}

function trimUnbalanced(s) {
  let open = 0;
  let close = 0;
  for (let i = 0; i < s.length; i += 1) { if (s[i] === '{') open += 1; else if (s[i] === '}') close += 1; }
  let end = s.length;
  while (end > 0 && s[end - 1] === '}' && close > open) { end -= 1; close -= 1; }
  return s.slice(0, end);
}

export function classifyValue(value, keyName = '') {
  const out = [];
  if (typeof value !== 'string' || !value.trim()) return out;
  const v = value.trim();
  if (v.includes(';') && ADO_DB_RE.test(v) && ADO_HOST_RE.test(v) && !v.includes('://')) {
    const dbm = ADO_DB_RE.exec(v);
    const db = dbm[1].trim();
    const host = ADO_HOST_RE.exec(v)[1].trim().replace(/^tcp:/i, '').split(/[,\\]/)[0];
    if (db && !PLACEHOLDER_RE.test(db)) {
      out.push({ kind: 'db', key: `db:${db}`, target: aliasOf(host) ? host : undefined, needle: dbm[0].replace(/^;/, '').trim(), confidence: 'exact' });
    }
    return out;
  }
  let ssAll = null;
  let ssI = 0;
  for (const m of v.matchAll(URL_RE)) {
    const scheme = m[1].toLowerCase();
    const rest = trimUnbalanced(m[2]);
    const { host, path } = splitAuthority(rest);
    // Why: A value cut before its '@' shows the password as host, port or path:
    // no shell may be made from it, redaction misses it.
    const end = authorityEnd(rest);
    const auth = end === -1 ? rest : rest.slice(0, end);
    const at = auth.lastIndexOf('@');
    CUT_IN_USERINFO_RE.lastIndex = m.index + m[0].length;
    const bare = scheme.replace(/^jdbc:/, '');
    const props = scheme === 'jdbc:sqlserver' || (bare === 'sqlserver' && !/[/@?#]/.test(rest) && SQLSERVER_PROP_RE.test(v.slice(m.index + m[0].length, m.index + m[0].length + 64)));
    if (notPort(host) || host.endsWith(':') || (!props && !inCredParam(rest) && CUT_IN_USERINFO_RE.test(v))) continue;
    const from = at !== -1 && auth.slice(0, at).includes('/') ? at + 1 : -1;
    const needle = from === -1 ? `${m[1]}://${rest}` : rest.slice(from);
    const hostOnly = host.replace(PORT_TEMPLATE_RE, '');
    const target = aliasOf(hostOnly) ? (hostOnly === host || /:\d+$/.test(host) ? host : hostOnly) : undefined;
    if (scheme !== 'http' && scheme !== 'https' && !/^wss?$/.test(scheme) && (path.includes('@') || (end !== -1 && rest[end] !== '/' && rest.includes('@', end)))) continue;
    if (scheme.startsWith('jdbc:') || DB_SCHEMES.test(bare)) {
      let db = path.replace(/^\//, '').split(/[/;?]/)[0];
      if (!db) {
        ssAll ??= [...v.matchAll(SQLSERVER_DB_ALL_RE)];
        while (ssI < ssAll.length && ssAll[ssI].index < m.index) ssI += 1;
        if (ssI < ssAll.length) db = ssAll[ssI][1].trim();
      }
      if (db && !/^\d+$/.test(db) && !PLACEHOLDER_RE.test(db) && !db.includes('{')) {
        out.push({ kind: 'db', key: `db:${db}`, target, needle, confidence: 'exact' });
      }
      continue;
    }
    if (scheme === 'http' || scheme === 'https') {
      const secretPath = SECRET_PATH_HOST_RE.test(hostOnly)
        || ((SECRET_PATH_RE.test(path) || HOOK_HOST_RE.test(hostOnly) || tokenSegment(path)) && !!target && !internalHost(hostName(hostOnly)));
      const upToPath = from === -1 ? `${m[1]}://${auth}` : auth.slice(from);
      if (target) out.push({ kind: 'service', key: hostOnly, target, needle: secretPath && end !== -1 ? upToPath : needle, confidence: 'exact' });
      if (path && path !== '/' && !secretPath) out.push({ kind: 'http', key: path, target, needle, confidence: 'exact' });
      continue;
    }
    if (SERVICE_SCHEMES.test(scheme) && target) out.push({ kind: 'service', key: hostOnly, target, needle, confidence: 'exact' });
  }
  const broker = !out.length && brokerKey(keyName);
  if (!out.length && (broker || HOST_KEY_RE.test(keyName))) {
    for (const h of broker ? v.split(',').map((x) => x.trim()) : [v]) {
      const bare = h.replace(PORT_TEMPLATE_RE, '');
      if (HOST_ONLY_RE.test(bare) && /[a-z]/i.test(bare) && !NOT_HOST_RE.test(bare) && aliasOf(bare)) out.push({ kind: 'service', key: bare, target: bare === h || /:\d*$/.test(h) ? h : bare, needle: h, confidence: 'heuristic' });
    }
  }
  return out;
}

const CRED_NAME = '(?:code|[\\w.-]{0,40}(?:pass|pwd|secret|token|key|auth|sig|credential)[\\w.-]{0,40})=';
const CRED_VALUE_RE = new RegExp(`(;${CRED_NAME})(?:\\{[^}]{0,512}\\}|[^;]{0,2048})|([?&]${CRED_NAME})[^&]{0,2048}`, 'gi');
export function unresolvedValue(value) {
  const v = String(value ?? '').replace(CRED_VALUE_RE, (all, prop, param) => `${prop ?? param}***`);
  let out = '';
  let from = 0;
  for (let s = v.indexOf('://'); s !== -1; s = v.indexOf('://', from)) {
    const next = v.indexOf('://', s + 3);
    const at = v.slice(s + 3, next === -1 ? v.length : next).lastIndexOf('@');
    out += v.slice(from, s + 3);
    from = at === -1 ? s + 3 : s + 4 + at;
  }
  return (out + v.slice(from)).slice(0, 1024);
}

export const isPlaceholder = (value) => typeof value === 'string' && PLACEHOLDER_RE.test(value.trim());

export const PEER_KEY_RE = /(url|uri|host|hostname|endpoint|addr|address)$/i;

export function shellTarget(shell, key) {
  const k = typeof key === 'string' ? key : '';
  if (shell.target || shell.kind !== 'http' || !envStems(k).length) return { target: shell.target, confidence: shell.confidence };
  return { target: k, confidence: 'heuristic' };
}
