// src/core/mcp/api-definition.mjs
// The `tools` of an API server definition (plans/api-servers-plan.md): the REST calls the API bridge
// (api-bridge.mjs) serves as MCP tools. validateMcpDefinition checks the rest of an `api` definition exactly as
// it checks an http one: `url` is the base URL (field refs, https or loopback http, secrets only in path or
// query), `headers` carry the sign-in (`Authorization: Bearer <secret field>`, `X-API-Key: <secret field>`).
// Pure: no fs, no env. Maps holding user keys are null-prototype.

export const API_TOOL_MAX = 40;
export const API_TOOL_WARN = 15;
export const API_PARAM_MAX = 50;
export const API_KEEP_MAX = 50;
export const API_DEF_MAX_BYTES = 65536;
export const API_TOOL_NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const API_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
export const API_PARAM_PLACES = Object.freeze(['path', 'query', 'header', 'body']);
export const API_PARAM_TYPES = Object.freeze(['string', 'number', 'integer', 'boolean', 'array', 'object']);
const READ_METHODS = new Set(['GET', 'HEAD']);
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const KEEP_RE = /^[A-Za-z0-9_$-]{1,64}(?:\.[A-Za-z0-9_$-]{1,64}){0,15}$/;
const FORMAT_RE = /^[A-Za-z0-9_.-]{1,32}$/;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// A tool's own header may not replace what the definition or the HTTP stack sets.
const REFUSED_PARAM_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade',
  'authorization', 'proxy-authorization', 'cookie', 'content-type']);
const PATH_PARAM_RE = /\{([^{}]*)\}/g;
const DESCRIPTION_MAX = 1024;
const PARAM_DESCRIPTION_MAX = 500;
const PATH_MAX = 512;
const ENUM_MAX = 50;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
/** Plain text: no `${` (the CLI expands it), no control character. */
function textProblem(s) {
  if (s.includes('${')) return 'may not contain ${';
  if (/[\u0000-\u001F\u007F]/.test(s)) return 'may not contain control characters';
  return null;
}
/** A description: text, tabs and line breaks allowed. */
function proseProblem(s) {
  if (s.includes('${')) return 'may not contain ${';
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s)) return 'may not contain control characters';
  return null;
}

/** The place a parameter goes when its definition names none: the query for a call that sends no body, else the body. */
export const defaultPlace = (method) => (method === 'GET' || method === 'HEAD' || method === 'DELETE' ? 'query' : 'body');
/** A tool changes data unless it says otherwise or its method only reads. */
export const defaultChangesData = (method) => !READ_METHODS.has(method);

function validateParam(raw, at, method, err) {
  if (!isObj(raw)) { err(`${at}: must be an object`); return null; }
  const p = { in: raw.in === undefined ? defaultPlace(method) : raw.in, type: raw.type === undefined ? 'string' : raw.type };
  if (!API_PARAM_PLACES.includes(p.in)) err(`${at}: in must be ${API_PARAM_PLACES.join(', ')}`);
  if (!API_PARAM_TYPES.includes(p.type)) err(`${at}: type must be ${API_PARAM_TYPES.join(', ')}`);
  if ((method === 'GET' || method === 'HEAD') && p.in === 'body') err(`${at}: a ${method} call sends no body`);
  for (const b of ['required']) if (raw[b] !== undefined && typeof raw[b] !== 'boolean') err(`${at}: ${b} must be true or false`);
  p.required = p.in === 'path' ? true : raw.required === true;
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') err(`${at}: description must be text`);
    else if (raw.description.length > PARAM_DESCRIPTION_MAX) err(`${at}: description: at most ${PARAM_DESCRIPTION_MAX} characters`);
    else if (proseProblem(raw.description)) err(`${at}: description ${proseProblem(raw.description)}`);
    else if (raw.description) p.description = raw.description;
  }
  if (raw.format !== undefined) {
    if (typeof raw.format !== 'string' || !FORMAT_RE.test(raw.format)) err(`${at}: format must be 1–32 letters, digits, _ . or -`);
    else p.format = raw.format;
  }
  if (raw.enum !== undefined) {
    if (!Array.isArray(raw.enum) || !raw.enum.length || raw.enum.length > ENUM_MAX || !raw.enum.every(isScalar)) err(`${at}: enum must list 1–${ENUM_MAX} texts, numbers or booleans`);
    else if (raw.enum.some((v) => typeof v === 'string' && textProblem(v))) err(`${at}: enum: a value ${raw.enum.map((v) => (typeof v === 'string' ? textProblem(v) : null)).find(Boolean)}`);
    else p.enum = [...raw.enum];
  }
  if (raw.default !== undefined) {
    if (!isScalar(raw.default)) err(`${at}: default must be text, a number or a boolean`);
    else if (typeof raw.default === 'string' && textProblem(raw.default)) err(`${at}: default ${textProblem(raw.default)}`);
    else p.default = raw.default;
  }
  if (p.type === 'array' && raw.items !== undefined) {
    if (!isObj(raw.items) || !API_PARAM_TYPES.includes(raw.items.type) || raw.items.type === 'array') err(`${at}: items must be { "type": "string" | "number" | "integer" | "boolean" | "object" }`);
    else p.items = { type: raw.items.type };
  }
  if (p.type === 'object' && p.in !== 'body') err(`${at}: an object goes in the body`);
  if (p.type === 'array' && (p.in === 'path' || p.in === 'header')) err(`${at}: an array goes in the query or the body`);
  return p;
}

function validateTool(raw, at, headerNames, err) {
  if (!isObj(raw)) { err(`${at}: must be an object`); return null; }
  const t = Object.create(null);
  if (typeof raw.name !== 'string' || !API_TOOL_NAME_RE.test(raw.name)) err(`${at}: name must be 1–48 lowercase letters, digits or _, starting with a letter`);
  t.name = typeof raw.name === 'string' ? raw.name : '';
  const where = t.name && API_TOOL_NAME_RE.test(t.name) ? `tool ${t.name}` : at;
  if (typeof raw.description !== 'string' || !raw.description.trim()) err(`${where}: description is required (the model reads it to choose the tool)`);
  else if (raw.description.length > DESCRIPTION_MAX) err(`${where}: description: at most ${DESCRIPTION_MAX} characters`);
  else if (proseProblem(raw.description)) err(`${where}: description ${proseProblem(raw.description)}`);
  t.description = typeof raw.description === 'string' ? raw.description : '';
  const method = typeof raw.method === 'string' ? raw.method.toUpperCase() : '';
  if (!API_METHODS.includes(method)) err(`${where}: method must be ${API_METHODS.join(', ')}`);
  t.method = method;
  const path = raw.path;
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > PATH_MAX) err(`${where}: path must start with / (at most ${PATH_MAX} characters)`);
  else if (textProblem(path)) err(`${where}: path ${textProblem(path)}`);
  else if (/[?#\s\\]/.test(path)) err(`${where}: path may not contain ?, #, \\ or spaces (query parameters are inputs with "in": "query")`);
  else if (path.split('/').some((seg) => seg === '..' || seg === '.')) err(`${where}: path may not contain . or .. segments`);
  t.path = typeof path === 'string' ? path : '';

  const input = Object.create(null);
  if (raw.input !== undefined && !isObj(raw.input)) err(`${where}: input must be an object`);
  const entries = isObj(raw.input) ? Object.entries(raw.input) : [];
  if (entries.length > API_PARAM_MAX) err(`${where}: at most ${API_PARAM_MAX} inputs`);
  const seenHeaders = new Set();
  for (const [name, rawParam] of entries.slice(0, API_PARAM_MAX)) {
    const pat = `${where} input ${name}`;
    if (!PARAM_NAME_RE.test(name)) { err(`${where}: input name "${name.slice(0, 64)}": letters, digits, _ . -, starting with a letter or _`); continue; }
    const p = validateParam(rawParam, pat, method, err);
    if (!p) continue;
    if (p.in === 'header') {
      const lower = name.toLowerCase();
      if (!HEADER_NAME_RE.test(name) || REFUSED_PARAM_HEADERS.has(lower)) err(`${pat}: not a header a tool may set`);
      else if (headerNames.has(lower)) err(`${pat}: the definition's headers already set ${name}`);
      else if (seenHeaders.has(lower)) err(`${pat}: declared twice (header names are compared ignoring case)`);
      seenHeaders.add(lower);
    }
    input[name] = p;
  }
  // Every {name} in the path is an input "in": "path", and every such input is in the path.
  const inPath = new Set();
  for (const m of t.path.matchAll(PATH_PARAM_RE)) {
    const n = m[1];
    inPath.add(n);
    if (!Object.hasOwn(input, n) || input[n].in !== 'path') err(`${where}: {${n}} in the path needs an input "${n}" with "in": "path"`);
  }
  if (/[{}]/.test(t.path.replace(PATH_PARAM_RE, ''))) err(`${where}: path has an unmatched { or }`);
  for (const [n, p] of Object.entries(input)) if (p.in === 'path' && !inPath.has(n)) err(`${where}: input ${n} is "in": "path" but the path has no {${n}}`);
  t.input = input;

  if (raw.keep !== undefined) {
    if (!Array.isArray(raw.keep) || raw.keep.length > API_KEEP_MAX || !raw.keep.every((k) => typeof k === 'string' && KEEP_RE.test(k))) {
      err(`${where}: keep must list at most ${API_KEEP_MAX} dotted field paths (e.g. "owner.name")`);
    } else if (raw.keep.length) t.keep = [...new Set(raw.keep)];
  }
  for (const b of ['changesData', 'off']) if (raw[b] !== undefined && typeof raw[b] !== 'boolean') err(`${where}: ${b} must be true or false`);
  t.changesData = typeof raw.changesData === 'boolean' ? raw.changesData : defaultChangesData(method);
  if (raw.off === true) t.off = true;
  return t;
}

/**
 * Validate and normalize an api definition's `tools`.
 * @param {unknown} raw  the definition's `tools`
 * @param {{ headers?: object, err: (m: string) => void }} o  headers = the definition's normalized headers
 * @returns {object[]} the normalized tools (each a null-prototype object; `input` too)
 */
export function validateApiTools(raw, { headers, err }) {
  if (!Array.isArray(raw) || !raw.length) { err('tools: list at least one tool'); return []; }
  if (raw.length > API_TOOL_MAX) { err(`tools: at most ${API_TOOL_MAX} tools (every tool's description rides every model call)`); return []; }
  const headerNames = new Set(Object.keys(headers ?? {}).map((k) => k.toLowerCase()));
  const tools = [];
  const names = new Set();
  raw.forEach((x, i) => {
    const t = validateTool(x, `tools[${i}]`, headerNames, err);
    if (!t) return;
    if (t.name && names.has(t.name)) err(`tool ${t.name}: declared twice`);
    names.add(t.name);
    tools.push(t);
  });
  if (tools.length && tools.every((t) => t.off)) err('tools: at least one tool must be on');
  return tools;
}

/** Every literal text of the tools the secret screen reads, with where it sits. */
export function* apiToolTexts(tools) {
  for (const t of Array.isArray(tools) ? tools : []) {
    yield [`tool ${t.name} description`, t.description];
    yield [`tool ${t.name} path`, t.path];
    for (const [n, p] of Object.entries(t.input ?? {})) {
      yield [`tool ${t.name} input ${n} description`, p.description];
      if (typeof p.default === 'string') yield [`tool ${t.name} input ${n} default`, p.default];
      for (const v of p.enum ?? []) if (typeof v === 'string') yield [`tool ${t.name} input ${n} enum`, v];
    }
  }
}

/** One tool as MCP tools/list offers it: its JSON Schema built from `input`, annotations from `changesData`. */
export function listedApiTool(t) {
  const properties = {};
  const required = [];
  for (const [n, p] of Object.entries(t.input ?? {})) {
    const s = { type: p.type };
    if (p.description) s.description = p.description;
    if (p.format) s.format = p.format;
    if (p.enum) s.enum = [...p.enum];
    if (p.default !== undefined) s.default = p.default;
    if (p.items) s.items = { type: p.items.type };
    properties[n] = s;
    if (p.required) required.push(n);
  }
  return {
    name: t.name,
    description: t.description,
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
    annotations: { readOnlyHint: !t.changesData, destructiveHint: !!t.changesData, openWorldHint: true },
  };
}
