import { loadYaml } from '../workspace-map/detectors/lib/yaml.mjs';
import { validateMcpDefinition } from './definitions.mjs';
import { API_TOOL_MAX, API_TOOL_WARN, API_PARAM_MAX, API_KEEP_MAX, defaultChangesData } from './api-definition.mjs';

export const SPEC_MAX_BYTES = 5 * 1024 * 1024;
export const SPEC_YAML_MAX_BYTES = 3 * 1024 * 1024;
export const OPERATIONS_MAX = 2000;
const REF_DEPTH_MAX = 32;
export const IMPORT_STEPS_MAX = 200_000;
export class ImportTooComplexError extends Error {}
const KEEP_SUGGEST_MAX = 20;
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head'];
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const KEEP_PART_RE = /^[A-Za-z0-9_$-]{1,64}$/;
const SKIPPED_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'content-type', 'accept', 'content-length', 'host', 'user-agent']);
const LIST_KEYS = ['data', 'items', 'results', 'records', 'entries', 'values', 'content', 'rows'];
const SCALARS = new Set(['string', 'number', 'integer', 'boolean']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');
const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
const plainValue = (v) => (typeof v === 'string' && !v.includes('${') && !/[\u0000-\u001F]/.test(v) && !v.match(INVISIBLE_RE))
  || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
export function cleanText(s, max, { prose = false } = {}) {
  let t = str(s).replace(prose ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, prose ? '' : ' ');
  t = t.replace(INVISIBLE_RE, '').replace(/\$\{/g, '$ {').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export function parseSpec(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  if (Buffer.byteLength(src) > SPEC_MAX_BYTES) return { doc: null, version: null, errors: [`the description is over ${SPEC_MAX_BYTES / 1024 / 1024} MB`] };
  let doc = null;
  if (/^\s*\{/.test(src)) {
    try { doc = JSON.parse(src); } catch (err) { return { doc: null, version: null, errors: [`not valid JSON: ${err.message}`] }; }
  } else {
    const y = loadYaml(src, { maxBytes: SPEC_YAML_MAX_BYTES });
    if (y.errors.length && !y.docs[0]?.js) return { doc: null, version: null, errors: [y.errors[0] === 'yaml too large' ? `the YAML description is over ${SPEC_YAML_MAX_BYTES / 1024 / 1024} MB` : `not valid YAML: ${y.errors[0]}`] };
    doc = y.docs[0]?.js ?? null;
  }
  if (!isObj(doc)) return { doc: null, version: null, errors: ['not an OpenAPI or Swagger description'] };
  const version = typeof doc.openapi === 'string' && /^3\./.test(doc.openapi) ? '3'
    : String(doc.swagger ?? '') === '2.0' ? '2' : null;
  if (!version) return { doc: null, version: null, errors: ['not an OpenAPI 3 or Swagger 2.0 description (no "openapi: 3.x" or "swagger: 2.0")'] };
  if (!isObj(doc.paths)) return { doc: null, version, errors: ['the description has no paths'] };
  return { doc, version, errors: [] };
}

function refResolver(doc, warn, { steps = IMPORT_STEPS_MAX } = {}) {
  const seenExternal = new Set();
  let left = steps;
  const lookup = (ref) => {
    if (!ref.startsWith('#/')) {
      if (!seenExternal.has(ref)) { seenExternal.add(ref); warn(`a reference to another file (${cleanText(ref, 80)}) was left out`); }
      return undefined;
    }
    let cur = doc;
    for (const raw of ref.slice(2).split('/')) {
      const key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
      if (!isObj(cur) && !Array.isArray(cur)) return undefined;
      cur = cur[key];
    }
    return cur;
  };
  return function deref(v, stack = []) {
    left -= 1;
    if (left < 0) throw new ImportTooComplexError('the description is too complex to read: its schemas refer to themselves too often');
    let cur = v;
    const seen = [...stack];
    while (isObj(cur) && typeof cur.$ref === 'string') {
      if (seen.includes(cur.$ref) || seen.length >= REF_DEPTH_MAX) return {};
      seen.push(cur.$ref);
      cur = lookup(cur.$ref);
    }
    return cur === undefined ? {} : cur;
  };
}

function along(s, seen) {
  if (!isObj(s) || typeof s.$ref !== 'string') return seen;
  if (seen.has(s.$ref)) return null;
  return new Set([...seen, s.$ref]);
}

function schemaType(s, deref) {
  return typeOf(s, deref, new Set(), 0) ?? 'string';
}
function typeOf(s, deref, seen, depth) {
  const path = along(s, seen);
  if (!path || depth > REF_DEPTH_MAX) return null;
  const x = deref(s);
  if (!isObj(x)) return 'string';
  if (typeof x.type === 'string') return x.type === 'null' ? 'string' : x.type;
  if (Array.isArray(x.type)) return x.type.find((t) => t !== 'null') ?? 'string';
  for (const k of ['allOf', 'oneOf', 'anyOf']) {
    if (Array.isArray(x[k])) for (const b of x[k]) { const t = typeOf(b, deref, path, depth + 1); if (t) return t; }
  }
  if (isObj(x.properties)) return 'object';
  if (x.items) return 'array';
  return 'string';
}

function propertiesOf(s, deref, depth = 0, seen = new Set()) {
  const out = { props: {}, required: [] };
  const path = along(s, seen);
  if (!path || depth > 8) return out;
  const x = deref(s);
  if (!isObj(x)) return out;
  if (isObj(x.properties)) Object.assign(out.props, x.properties);
  if (Array.isArray(x.required)) out.required.push(...x.required.filter((r) => typeof r === 'string'));
  for (const b of Array.isArray(x.allOf) ? x.allOf : []) {
    const sub = propertiesOf(b, deref, depth + 1, path);
    Object.assign(out.props, sub.props);
    out.required.push(...sub.required);
  }
  return out;
}

function inputFrom(schema, { place, required, description }, deref) {
  const x = deref(schema);
  let type = schemaType(x, deref);
  if (!['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(type)) type = 'string';
  if (type === 'object' && place !== 'body') type = 'string';
  if (type === 'array' && (place === 'path' || place === 'header')) type = 'string';
  const p = { in: place, type, ...(required ? { required: true } : {}) };
  const d = cleanText(description || (isObj(x) ? x.description : ''), 500, { prose: true });
  if (d) p.description = d;
  if (isObj(x)) {
    if (typeof x.format === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(x.format)) p.format = x.format;
    if (Array.isArray(x.enum)) {
      const e = x.enum.filter(plainValue).slice(0, 50);
      if (e.length) p.enum = e;
    }
    const def = x.default;
    if (plainValue(def)) p.default = def;
    if (type === 'array') {
      const it = schemaType(x.items, deref);
      if (['string', 'number', 'integer', 'boolean', 'object'].includes(it)) p.items = { type: it };
    }
  }
  return p;
}

function keepFrom(schema, deref) {
  let x = deref(schema);
  if (schemaType(x, deref) === 'array') x = deref(x.items);
  else {
    const { props } = propertiesOf(x, deref);
    const lists = LIST_KEYS.filter((k) => Object.hasOwn(props, k) && schemaType(props[k], deref) === 'array');
    if (lists.length === 1) x = deref(deref(props[lists[0]]).items);
  }
  const { props } = propertiesOf(x, deref);
  return Object.keys(props).filter((k) => KEEP_PART_RE.test(k) && SCALARS.has(schemaType(props[k], deref))).slice(0, KEEP_SUGGEST_MAX);
}

export function toolNameFor({ operationId, method, path }) {
  let base = str(operationId)
    ? str(operationId).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    : [method, ...str(path).split('/').filter(Boolean).map((seg) => (/^\{.*\}$/.test(seg) ? `by_${seg.slice(1, -1)}` : seg))].join('_');
  base = base.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = `op_${base}`;
  return base.slice(0, 48).replace(/_+$/, '') || 'op';
}

function uniqueNames(names) {
  const used = new Set();
  return names.map((n) => {
    let name = n;
    for (let i = 2; used.has(name); i += 1) name = `${n.slice(0, 48 - String(i).length - 1)}_${i}`;
    used.add(name);
    return name;
  });
}

function baseUrlOf(doc, version, warn) {
  const fields = [];
  let raw = '';
  let vars = {};
  if (version === '3') {
    const s = Array.isArray(doc.servers) ? doc.servers.find((x) => isObj(x) && typeof x.url === 'string') : null;
    raw = s ? s.url : '';
    vars = isObj(s?.variables) ? s.variables : {};
  } else {
    const scheme = Array.isArray(doc.schemes) && doc.schemes.includes('https') ? 'https' : Array.isArray(doc.schemes) && doc.schemes[0] ? doc.schemes[0] : 'https';
    raw = typeof doc.host === 'string' && doc.host ? `${scheme}://${doc.host}${str(doc.basePath)}` : str(doc.basePath);
  }
  raw = raw.replace(/\/+$/, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    if (raw && !raw.startsWith('/')) raw = `/${raw}`;
    fields.push({ key: 'host', label: 'API host (and port)', required: true });
    warn('the description names no host: each set fills in the API host');
    return { url: [{ field: 'host', prefix: 'https://' }, ...(raw ? [raw] : [])], fields };
  }
  if (!raw.includes('{')) return { url: raw, fields };
  const parts = [];
  let rest = raw;
  const keyOf = (name) => {
    let k = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z]+/, '').slice(0, 32) || 'value';
    while (fields.some((f) => f.key.toUpperCase() === k.toUpperCase())) k = `${k.slice(0, 30)}_2`;
    return k;
  };
  for (const m of raw.matchAll(/\{([^{}]+)\}/g)) {
    const before = rest.slice(0, rest.indexOf(m[0]));
    rest = rest.slice(rest.indexOf(m[0]) + m[0].length);
    const v = isObj(vars[m[1]]) ? vars[m[1]] : {};
    const key = keyOf(m[1]);
    const label = cleanText(v.description || m[1], 60) || key;
    fields.push({ key, label, required: true, ...(typeof v.default === 'string' && v.default && !v.default.includes('${') ? { default: cleanText(v.default, 200) } : {}) });
    if (!parts.length) parts.push({ field: key, ...(before ? { prefix: before } : {}) });
    else { if (before) parts.push(before); parts.push({ field: key }); }
  }
  if (rest) parts.push(rest);
  return { url: parts, fields };
}

function authOf(doc, version, warn, baseUrl = null) {
  const schemes = version === '3' ? doc.components?.securitySchemes : doc.securityDefinitions;
  if (!isObj(schemes)) return null;
  const reqs = (Array.isArray(doc.security) ? doc.security : []).filter(isObj).map((r) => Object.keys(r).filter((n) => isObj(schemes[n])));
  const names = reqs.find((r) => r.length) ?? [Object.keys(schemes).find((n) => isObj(schemes[n]))].filter(Boolean);
  if (!names.length) return null;
  const auth = { fields: [], headers: {}, query: [], basic: null, oauth: null };
  const keyFor = (base) => {
    let k = base;
    for (let i = 2; auth.fields.some((f) => f.key === k); i += 1) k = `${base}${i}`;
    return k;
  };
  const hasAuthorization = () => !!auth.basic || !!auth.oauth || Object.keys(auth.headers).some((h) => h.toLowerCase() === 'authorization');
  const requirement = (Array.isArray(doc.security) ? doc.security : []).find((r) => isObj(r) && names.every((n) => Object.hasOwn(r, n)));
  const clientCredentials = (s) => {
    const flow = version === '3' ? (isObj(s.flows) ? s.flows.clientCredentials : null) : (str(s.flow) === 'application' ? s : null);
    if (!isObj(flow) || !str(flow.tokenUrl)) return null;
    let url = null;
    try { url = new URL(str(flow.tokenUrl), baseUrl ?? undefined); } catch {}
    if (!url) { warn('the OAuth token URL is relative to a server URL worca cannot know yet; paste an access token instead'); return null; }
    const want = Array.isArray(requirement?.[names.find((n) => schemes[n] === s)]) ? requirement[names.find((n) => schemes[n] === s)] : [];
    const scopes = want.filter((x) => typeof x === 'string' && /^[\x21\x23-\x5B\x5D-\x7E]{1,128}$/.test(x)).slice(0, 20);
    return { tokenUrl: url.href, scopes };
  };
  for (const name of names.slice(0, 4)) {
    const s = schemes[name];
    const type = str(s.type).toLowerCase();
    const scheme = str(s.scheme).toLowerCase();
    if ((type === 'http' && scheme === 'bearer') || type === 'oauth2' || type === 'openidconnect') {
      if (hasAuthorization()) { warn(`the sign-in "${cleanText(name, 40)}" also uses Authorization; only the first is kept`); continue; }
      const cc = type === 'oauth2' ? clientCredentials(s) : null;
      if (cc) {
        const id = keyFor('client_id');
        const secret = keyFor('client_secret');
        auth.fields.push({ key: id, label: 'Client ID', required: true }, { key: secret, label: 'Client secret', secret: true, required: true });
        auth.oauth = { tokenUrl: cc.tokenUrl, ...(cc.scopes.length ? { scopes: cc.scopes } : {}), clientId: { field: id }, clientSecret: { field: secret } };
        continue;
      }
      if (type !== 'http') warn('the API signs in with OAuth that is not client credentials; worca runs no browser sign-in, so paste an access token on each set');
      const key = keyFor('token');
      auth.fields.push({ key, label: 'Bearer token', secret: true, required: true });
      auth.headers.Authorization = { field: key, prefix: 'Bearer ' };
    } else if ((type === 'http' && scheme === 'basic') || type === 'basic') {
      if (hasAuthorization()) { warn(`the sign-in "${cleanText(name, 40)}" also uses Authorization; only the first is kept`); continue; }
      const user = keyFor('username');
      const password = keyFor('password');
      auth.fields.push({ key: user, label: 'User', required: true }, { key: password, label: 'Password', secret: true, required: true });
      auth.basic = { user: { field: user }, password: { field: password } };
    } else if (type === 'apikey') {
      const header = str(s.name);
      const where = str(s.in).toLowerCase();
      const key = keyFor('key');
      if (where === 'header' && HEADER_NAME_RE.test(header) && !['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade'].includes(header.toLowerCase())) {
        if (Object.keys(auth.headers).some((h) => h.toLowerCase() === header.toLowerCase()) || (auth.basic && header.toLowerCase() === 'authorization')) continue;
        auth.fields.push({ key, label: cleanText(header, 40), secret: true, required: true });
        auth.headers[header] = { field: key };
      } else if (where === 'query' && /^[A-Za-z0-9_.~-]{1,64}$/.test(header)) {
        if (auth.query.some(([q]) => q === header)) continue;
        auth.fields.push({ key, label: cleanText(header, 40), secret: true, required: true });
        auth.query.push([header, key]);
      } else warn(`the API key goes in ${where || 'an unknown place'}, which worca cannot send; the sign-in was left out`);
    } else warn(`the sign-in "${cleanText(name, 40)}" (${cleanText(type, 20)}) is not one worca sends; it was left out`);
  }
  return auth.fields.length ? auth : null;
}

export function operationsOf(doc, version) {
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m) && warnings.length < 50) warnings.push(m); };
  const deref = refResolver(doc, warn);
  const base = baseUrlOf(doc, version, warn);
  const auth = authOf(doc, version, warn, typeof base.url === 'string' ? base.url : null);
  const ops = [];
  let total = 0;
  for (const [path, rawItem] of Object.entries(doc.paths)) {
    const item = deref(rawItem);
    if (!isObj(item)) continue;
    for (const method of METHODS) {
      if (item[method] === undefined) continue;
      const op = deref(item[method]);
      if (!isObj(op)) continue;
      total += 1;
      if (ops.length >= OPERATIONS_MAX) continue;
      ops.push(operationOf({ path, method: method.toUpperCase(), op, item, version, deref, warn }));
    }
  }
  if (total > OPERATIONS_MAX) warn(`the description has ${total} operations; only the first ${OPERATIONS_MAX} are listed`);
  const names = uniqueNames(ops.map((o) => o.name));
  ops.forEach((o, i) => { o.name = names[i]; });
  return { base, auth, operations: ops, warnings };
}

function operationOf({ path, method, op, item, version, deref, warn }) {
  const out = {
    id: `${method} ${path}`, method, path,
    name: toolNameFor({ operationId: op.operationId, method, path }),
    description: cleanText(op.summary || op.description || '', 1024, { prose: true }) || `${method} ${cleanText(path, 200)}`,
    tag: cleanText(Array.isArray(op.tags) && typeof op.tags[0] === 'string' ? op.tags[0] : '', 60),
    deprecated: op.deprecated === true,
    changesData: defaultChangesData(method),
    input: {},
  };
  const skip = (why) => { out.skipped = why; return out; };
  if (path.length > 512 || !path.startsWith('/') || /[?#\s\\]/.test(path) || path.includes('${')
    || path.split('/').some((seg) => seg === '..' || seg === '.')) return skip('its path cannot be called as written');

  const params = new Map();
  for (const p of [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
    const x = deref(p);
    if (isObj(x) && typeof x.name === 'string' && typeof x.in === 'string') params.set(`${x.in}|${x.name}`, x);
  }
  let bodySchema = null;
  let formOnly = false;
  for (const p of params.values()) {
    const place = p.in.toLowerCase();
    if (place === 'body') { bodySchema = p.schema ?? {}; continue; }
    if (place === 'formdata') { formOnly = true; continue; }
    if (!['path', 'query', 'header'].includes(place)) continue;
    if (!PARAM_NAME_RE.test(p.name)) { if (place === 'path') return skip(`its path parameter "${cleanText(p.name, 40)}" has a name worca cannot use`); continue; }
    if (place === 'header' && (!HEADER_NAME_RE.test(p.name) || SKIPPED_HEADERS.has(p.name.toLowerCase()))) continue;
    const schema = version === '3' ? p.schema : p;
    out.input[p.name] = inputFrom(schema, { place, required: place === 'path' || p.required === true, description: p.description }, deref);
  }
  for (const m of path.matchAll(/\{([^{}]*)\}/g)) {
    if (!PARAM_NAME_RE.test(m[1])) return skip(`its path parameter "${cleanText(m[1], 40)}" has a name worca cannot use`);
    if (!out.input[m[1]] || out.input[m[1]].in !== 'path') out.input[m[1]] = { in: 'path', type: 'string', required: true };
  }
  for (const [n, p] of Object.entries(out.input)) if (p.in === 'path' && !path.includes(`{${n}}`)) delete out.input[n];

  if (version === '3' && op.requestBody) {
    const rb = deref(op.requestBody);
    const content = isObj(rb?.content) ? rb.content : {};
    const json = Object.keys(content).find((t) => /json/i.test(t));
    if (json) bodySchema = content[json]?.schema ?? {};
    else if (Object.keys(content).length) formOnly = true;
  }
  if (bodySchema && (method === 'GET' || method === 'HEAD')) bodySchema = null;
  if (bodySchema) {
    const { props, required } = propertiesOf(bodySchema, deref);
    const names = Object.keys(props).filter((n) => PARAM_NAME_RE.test(n) && !Object.hasOwn(out.input, n));
    const type = schemaType(bodySchema, deref);
    if (type === 'object' && names.length && names.length + Object.keys(out.input).length <= API_PARAM_MAX) {
      for (const n of names) out.input[n] = inputFrom(props[n], { place: 'body', required: required.includes(n) }, deref);
    } else if (!Object.hasOwn(out.input, 'body')) {
      out.input.body = { in: 'body', type: type === 'array' ? 'array' : 'object', required: true, description: 'The request body, as JSON.' };
    }
  } else if (formOnly) return skip('it sends a form or a file, which worca does not send');

  if (Object.keys(out.input).length > API_PARAM_MAX) return skip(`it has more than ${API_PARAM_MAX} inputs`);
  const responses = isObj(op.responses) ? op.responses : {};
  const okCode = Object.keys(responses).filter((c) => /^2\d\d$/.test(c)).sort()[0];
  if (okCode) {
    const r = deref(responses[okCode]);
    const schema = version === '3'
      ? (() => { const c = isObj(r?.content) ? r.content : {}; const j = Object.keys(c).find((t) => /json/i.test(t)); return j ? c[j]?.schema : null; })()
      : r?.schema;
    if (schema) {
      const keep = keepFrom(schema, deref).slice(0, API_KEEP_MAX);
      if (keep.length) out.keep = keep;
    }
  }
  return out;
}

export const toolOf = (o) => ({
  name: o.name, description: o.description, method: o.method, path: o.path,
  ...(Object.keys(o.input).length ? { input: structuredClone(o.input) } : {}),
  ...(o.keep ? { keep: o.keep } : {}),
  changesData: o.changesData,
});

export function draftDefinition({ name, description, base, auth, operations }, picked) {
  const want = new Set(picked);
  const fields = [...base.fields];
  let url = base.url;
  let headers;
  const queryKeys = new Set();
  if (auth) {
    fields.push(...auth.fields);
    if (auth.headers && Object.keys(auth.headers).length) headers = auth.headers;
    for (const [param, key] of auth.query ?? []) {
      const parts = Array.isArray(url) ? [...url] : [url];
      const last = parts.length - 1;
      const hasQuery = parts.some((p) => typeof p === 'string' && p.includes('?'));
      const sep = hasQuery ? '&' : '?';
      if (typeof parts[last] === 'string') parts[last] = `${parts[last]}${sep}${param}=`;
      else parts.push(`${sep}${param}=`);
      parts.push({ field: key });
      url = parts;
      queryKeys.add(param);
    }
  }
  const shell = { type: 'api', description: cleanText(description, 200), url, ...(headers ? { headers } : {}),
    ...(auth?.basic ? { basic: auth.basic } : {}), ...(auth?.oauth ? { oauth: auth.oauth } : {}), fields };
  const problems = [];
  const tools = [];
  for (const o of operations) {
    if (!want.has(o.id) || o.skipped) continue;
    const t = toolOf(o);
    const signed = new Set(Object.keys(headers ?? {}).map((k) => k.toLowerCase()));
    if (auth?.basic || auth?.oauth) signed.add('authorization');
    if (t.input) for (const [n, p] of Object.entries(t.input)) if ((p.in === 'header' && signed.has(n.toLowerCase())) || (p.in === 'query' && queryKeys.has(n))) delete t.input[n];
    const { errors } = validateMcpDefinition({ ...shell, tools: [t] }, { name, source: 'manual' });
    const own = errors.filter((e) => e.startsWith(`tool ${t.name}`) || e.startsWith('tools['));
    if (own.length) { problems.push({ id: o.id, errors: own }); continue; }
    tools.push(t);
  }
  const def = { ...shell, tools };
  const { errors } = validateMcpDefinition(def, { name, source: 'manual' });
  return { def, errors, problems };
}

export function defaultPicks(operations) {
  return operations.filter((o) => !o.skipped && !o.deprecated && !o.changesData).slice(0, API_TOOL_WARN).map((o) => o.id);
}

export function draftFrom({ name, description, base, auth, operations }, chosen) {
  const known = new Set(operations.map((o) => o.id));
  const picked = Array.isArray(chosen) ? [...new Set(chosen.filter((id) => typeof id === 'string' && known.has(id)))] : defaultPicks(operations);
  const draft = draftDefinition({ name, description, base, auth, operations }, picked);
  return { picked: picked.filter((id) => !draft.problems.some((p) => p.id === id)), draft };
}

export function importSpec(text, { name = 'api', picked: chosen } = {}) {
  const { doc, version, errors } = parseSpec(text);
  if (!doc) return { ok: false, errors };
  let listed;
  try { listed = operationsOf(doc, version); } catch (err) {
    if (err instanceof ImportTooComplexError) return { ok: false, errors: [err.message] };
    throw err;
  }
  const { base, auth, operations, warnings } = listed;
  const title = cleanText(doc.info?.title, 120);
  const description = cleanText(doc.info?.title ? `${doc.info.title}${doc.info.version ? ` (${doc.info.version})` : ''}` : '', 200);
  const { picked, draft } = draftFrom({ name, description, base, auth, operations }, chosen);
  return { ok: true, version, title, base, auth, operations, warnings, picked, draft, limit: API_TOOL_MAX };
}
