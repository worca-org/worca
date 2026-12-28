import { posix } from 'node:path';
import { splitLines, fact, blankComments, onePerKey, cleanUnresolved, isSamplePath, memberForImage, hasCode } from './lib/text.mjs';
import { isTestPath } from '../files.mjs';
import { loadYaml, walkScalars, yamlProblem } from './lib/yaml.mjs';
import { classifyValue, isPlaceholder, PEER_KEY_RE, shellTarget, unresolvedValue } from './lib/urls.mjs';
import { COMPOSE_FILE_RE } from './deploy-compose.mjs';

const ENV_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]{0,200})\s*=([^]*)$/;
const PROP_RE = /^\s*([^#!\s=:][^=:\s]{0,300})\s*[=:\s]([^]*)$/;
const BINDING_RE = /^spring\.cloud\.stream\.bindings\.([^.]+)\.destination$/;
const SQS_RE = /^https:\/\/sqs\.[a-z0-9-]+\.amazonaws\.com(?:\.cn)?\/\d+\/([A-Za-z0-9_.-]{1,80})$/;
const TOPIC_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/*#>]{0,248}$/;
const TOPIC_WORDS = new Set(['topic', 'topics', 'queue', 'queues', 'name', 'names', 'destination', 'exchange', 'subject', 'channel', 'stream']);
const ATTRIBUTE_WORDS = new Set(['host', 'hostname', 'port', 'url', 'uri', 'endpoint', 'addr', 'address', 'region', 'timeout', 'type', 'provider',
  'prefix', 'suffix', 'size', 'count', 'enabled', 'partitions', 'replicas', 'retries', 'ttl', 'delay', 'concurrency', 'arn', 'id', 'group',
  'user', 'username', 'mode', 'version', 'format']);
const CREDENTIAL_WORDS = new Set(['pw', 'pwd', 'passphrase', 'passcode', 'auth', 'authorization', 'cred', 'creds', 'hmac', 'sas', 'sig', 'signature',
  'jwt', 'conn', 'connection', 'cert', 'certificate', 'private', 'salt', 'seed', 'psk', 'cipher', 'nonce', 'bearer', 'session', 'cookie', 'otp',
  'keystore', 'truststore']);
const EVENT_WORDS = new Set(['reset', 'resets', 'expired', 'expiry', 'revoked', 'revocation', 'created', 'changed', 'change', 'updated', 'deleted',
  'rotated', 'rotation', 'issued', 'refreshed', 'refresh', 'requested', 'request', 'requests', 'event', 'events', 'notification',
  'notifications', 'audit', 'verified', 'verification', 'confirmed', 'failed', 'locked',
  'started', 'start', 'ended', 'stopped', 'completed', 'cancelled', 'canceled', 'closed', 'opened', 'login', 'logins', 'logout',
  'signin', 'signout', 'signup', 'usage', 'status', 'sync', 'decisions', 'messages', 'cleanup', 'emails', 'sms', 'consent',
  'renewal', 'renewed', 'expiring', 'granted', 'denied', 'invalidated', 'generated', 'sent', 'received', 'alerts']);
const CREDENTIAL_WORD_RE = /^(?:pass|secret|token|cred)|(?:pass|password|passwd|secret|secrets|token|tokens|key|keys)$/;
const keyWords = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !/^v?\d+$/.test(w));
const stem = (w) => (w.length <= 3 ? w : w.replace(/s$/, '').replace(/(?:ed|ing)$/, ''));
function topicKey(key, value = '') {
  if (!/topic|queue/i.test(key)) return false;
  const words = keyWords(key);
  const last = words[words.length - 1] ?? '';
  if (TOPIC_WORDS.has(last) || /(?:topic|queue)s?$/.test(last)) return true;
  if (ATTRIBUTE_WORDS.has(last)) return false;
  const cred = (w) => { const b = w.replace(/(?<=[a-z])\d+$/, ''); return CREDENTIAL_WORDS.has(b) || CREDENTIAL_WORD_RE.test(b); };
  const named = keyWords(value).map(stem);
  const names = (x) => { const e = stem(x); return named.some((v) => { if (v === e) return true; const n = Math.min(5, v.length, e.length); return n >= 4 && /^[a-z]+$/.test(v) && v.length <= e.length + 4 && v.slice(0, n) === e.slice(0, n); }); };
  let licensed = false;
  for (let i = words.length - 1; i >= 0; i -= 1) {
    if (!licensed && cred(words[i])) return false;
    if (!licensed && EVENT_WORDS.has(words[i]) && names(words[i])) licensed = true;
  }
  return true;
}
const SPEC_RE = /(?:^|[{,])[ \t]*["']?(?:openapi|swagger|asyncapi)["']?[ \t]*:[ \t]*["']?[23]\./m;
const springModule = (rel) => { const i = rel.search(/(?:^|\/)src\/main\/resources\//); return i <= 0 ? '' : rel.slice(0, i); };

function unquote(v) {
  const t = v.trim();
  if (/^"[^]*"$/.test(t) || /^'[^]*'$/.test(t)) return t.slice(1, -1);
  return t.replace(/[ \t]#[^]*$/, '').trimEnd();
}

export function configPairs(rel, text) {
  const base = posix.basename(rel);
  const out = [];
  if (/\.properties$/i.test(base) || /(^|\.)env$|^\.env(\..*)?$/i.test(base)) {
    const isEnv = !/\.properties$/i.test(base);
    splitLines(text).forEach((line, i) => {
      if (/^\s*[#!]/.test(line) || !line.trim()) return;
      const m = (isEnv ? ENV_RE : PROP_RE).exec(line);
      if (m) out.push({ key: m[1], value: isEnv ? unquote(m[2]) : m[2].trim(), line: i + 1 });
    });
    return { pairs: out, errors: [] };
  }
  const json = /\.json$/i.test(base);
  const src = json ? blankComments(text, { slash: true, quotes: '"' }) : text;
  if (!json && /^apiVersion\s*:/m.test(src) && /^kind\s*:/m.test(src)) return { pairs: [], errors: [] };
  if (SPEC_RE.test(src)) return { pairs: [], errors: [] };
  const y = loadYaml(src, { json });
  const budget = {};
  for (const { doc, root } of y.docs) {
    const cut = walkScalars(y, doc, root, ({ path, value, line }) => {
      if (value == null || typeof value === 'object') return;
      out.push({ key: path.join('.'), value: String(value), line });
    }, budget);
    if (cut) { y.errors.push('config too large'); break; }
  }
  const problem = yamlProblem(y);
  return { pairs: out, errors: problem ? [problem] : [] };
}

const DOCKERFILE_RE = /(?:^|\/)(?:(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?|[\w.-]+\.(?:Dockerfile|Containerfile))$/i;
function dirFiles(ctx) {
  const st = ctx.state || {};
  if (!st.dirFiles) {
    st.dirFiles = new Map();
    for (const f of ctx.files) {
      if (typeof f !== 'string') continue;
      const d = posix.dirname(f);
      const list = st.dirFiles.get(d);
      if (list) list.push(posix.basename(f)); else st.dirFiles.set(d, [posix.basename(f)]);
    }
  }
  return st.dirFiles;
}
function stackEnv(rel, ctx) {
  if (!/^\.env(?:\.[\w.-]+)?$|^[\w.-]+\.env$/i.test(posix.basename(rel)) || !Array.isArray(ctx?.files)) return false;
  if (hasCode(ctx)) return false;
  const here = dirFiles(ctx).get(posix.dirname(rel)) ?? [];
  return here.some((b) => COMPOSE_FILE_RE.test(b)) && !here.some((b) => DOCKERFILE_RE.test(b));
}

const SERVED_EXT_RE = /\.(?:ya?ml|properties|json)$/i;
const SPRING_SHARED_RE = /^application(?:-[\w.-]+)?\.(?:ya?ml|properties)$/i;
const SPRING_FILE_RE = /\.(?:ya?ml|properties)$/i;
const SPEC_REST_RE = /-(?:api|apis|openapi|swagger|asyncapi|specs?|schema|contracts?|clients?|routes?|stubs?|mocks?)(?:-|$)/;
const STORE_CODE_RE = /\.(?:rb|py|php|java|kt|go|cs|exs?)$/i;
function servedConfig(rel, ctx) {
  if (!SERVED_EXT_RE.test(rel) || !Array.isArray(ctx?.files) || !Array.isArray(ctx?.members)) return false;
  const st = ctx.state || {};
  const dir = posix.dirname(rel);
  st.served ??= new Map();
  if (!st.served.has(dir)) {
    const names = [...new Set(ctx.members.filter((m) => m && m.key !== ctx.member?.key).flatMap((m) => [m.key, m.name])
      .filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim().toLowerCase()))];
    const all = dirFiles(ctx).get(dir) ?? [];
    const siblings = all.filter((b) => SPRING_FILE_RE.test(b));
    const hits = new Set();
    for (const b of siblings) {
      const s = b.replace(SPRING_FILE_RE, '').toLowerCase();
      for (const n of names) if (s === n || (s.startsWith(`${n}-`) && !SPEC_REST_RE.test(s.slice(n.length)))) hits.add(n);
    }
    st.served.set(dir, !all.some((b) => STORE_CODE_RE.test(b)) && !/(?:^|\/)src\/main\/resources$/.test(dir) && siblings.some((b) => SPRING_SHARED_RE.test(b))
      && (hits.size >= 3 || (hits.size >= 2 && [...hits].some((n) => /[-_.]/.test(n)))));
  }
  return st.served.get(dir);
}

function detect({ rel, text }, ctx) {
  const lines = splitLines(text);
  if (stackEnv(rel, ctx) || servedConfig(rel, ctx)) return undefined;
  const { pairs, errors } = configPairs(rel, text);
  const facts = [];
  const aliases = [];
  const unresolved = errors.length ? [{ kind: 'service', raw: rel, file: rel, line: 1, reason: `parse error: ${errors[0]}` }] : [];
  const topic = (dir, name, p, confidence) => facts.push(fact({ kind: 'topic', dir, key: name, rel, lines, line: p.line, needle: name, alt: p.key.split('.').pop(), detail: p.key, confidence }));
  for (const p of pairs) {
    const lastKey = p.key.split('.').pop();
    const value = p.value.trim();
    if (!value) continue;
    if (p.key === 'spring.application.name') {
      const other = Array.isArray(ctx?.members) ? memberForImage(ctx, value) : null;
      if (!isPlaceholder(value) && !isTestPath(rel) && (!springModule(rel) || /[-_.]/.test(value)) && !(other && other.key !== ctx.member?.key)) aliases.push({ value, source: 'spring' });
      continue;
    }
    const binding = BINDING_RE.exec(p.key);
    if (binding) {
      const b = binding[1];
      const dir = /(-out-\d+|^output)$/i.test(b) ? 'provides' : /(-in-\d+|^input)$/i.test(b) ? 'consumes' : null;
      for (const name of value.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!dir || isPlaceholder(name)) unresolved.push({ kind: 'topic', raw: `${b}=${name}`, file: rel, line: p.line, reason: dir ? 'placeholder' : 'binding direction unknown' });
        else topic(dir, name, p, 'exact');
      }
      continue;
    }
    if (p.key === 'spring.kafka.template.default-topic') {
      if (!isPlaceholder(value)) topic('provides', value, p, 'exact');
      continue;
    }
    const sqs = SQS_RE.exec(value);
    if (sqs) { topic('consumes', sqs[1], p, 'exact'); continue; }
    if (TOPIC_NAME_RE.test(value) && topicKey(p.key, value) && !/^\d+$/.test(value) && !/^(true|false)$/i.test(value)) {
      topic('consumes', value, p, 'heuristic');
      continue;
    }
    const shells = classifyValue(value, p.key);
    if (!shells.length && isPlaceholder(value) && PEER_KEY_RE.test(lastKey)) {
      unresolved.push({ kind: 'service', raw: `${p.key}=${unresolvedValue(value)}`, file: rel, line: p.line, reason: 'placeholder' });
    }
    for (const s of shells) {
      const { target, confidence } = shellTarget(s, p.key);
      facts.push(fact({ kind: s.kind, dir: 'consumes', key: s.key, rel, lines, line: p.line, needle: s.needle, alt: lastKey, detail: p.key, target, confidence }));
    }
  }
  return { facts: onePerKey(facts), aliases, unresolved: cleanUnresolved(ctx?.state, rel, unresolved) };
}

export function claimsConfig(rel) {
  const base = posix.basename(rel);
  if (COMPOSE_FILE_RE.test(rel) || isSamplePath(rel)) return false;
  if (/(?:^|\/)src\/main\/resources\/META-INF\/microprofile-config\.properties$/.test(rel)) return true;
  if (/(?:^|\/)src\/main\/resources\/(?!config\/)[^/]+\//.test(rel)) return false;
  if (/(?:^|\/)src\/main\/resources\//.test(rel) && !/^(application|bootstrap)([-.][\w.-]+)?\.(ya?ml|properties)$/i.test(base) && !/^\.env$/i.test(base)) return false;
  return /^\.env(\..+)?$/i.test(base) || /^[\w.-]+\.env$/i.test(base)
    || /^(application|bootstrap)([-.][\w.-]+)?\.(ya?ml|properties)$/i.test(base)
    || /^appsettings(\.[\w.-]+)?\.json$/i.test(base)
    || /(^|\/)config\/[^/]+\.(json|ya?ml)$/i.test(rel);
}

export default Object.freeze({ id: 'config-env', claims: claimsConfig, detect });
