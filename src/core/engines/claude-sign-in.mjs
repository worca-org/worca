import { lstatSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, posix } from 'node:path';

export const SIGN_IN_ENV_KEYS = new Set([
  'CLAUDE_CODE_OAUTH_TOKEN', 'NODE_EXTRA_CA_CERTS', 'CLOUD_ML_REGION', 'GOOGLE_APPLICATION_CREDENTIALS',
  'CLAUDE_CODE_CLIENT_CERT', 'CLAUDE_CODE_CLIENT_KEY',
]);
export const isSignInEnvKey = (k) => SIGN_IN_ENV_KEYS.has(k) || /^https?_proxy$/i.test(k) || k.startsWith('ANTHROPIC_')
  || k.startsWith('CLAUDE_CODE_USE_') || k.startsWith('AWS_');
export const SIGN_IN_SETTINGS_KEYS = Object.freeze(['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport']);

export function userSettingsFile({ env = process.env, home } = {}) {
  const set = typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim() ? env.CLAUDE_CONFIG_DIR.trim() : null;
  if (set !== null && !isAbsolute(set)) return null;
  return join(set ?? join(home ?? homedir(), '.claude'), 'settings.json');
}

const none = (state) => ({ state, env: {}, settings: {} });

export function readUserSignIn({ env = process.env, home, read = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    const file = userSettingsFile({ env, home });
    if (!file) return none('none');
    let raw;
    try { raw = String(read(file)); } catch (err) {
      return none(err && (err.code === 'ENOENT' || err.code === 'ENOTDIR') ? 'none' : 'unreadable');
    }
    const text = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
    if (!text.trim()) return none('none');
    let s;
    try { s = JSON.parse(text); } catch { return none('unreadable'); }
    if (!s || typeof s !== 'object' || Array.isArray(s)) return none('none');
    const settings = {};
    for (const k of SIGN_IN_SETTINGS_KEYS) if (typeof s[k] === 'string' && s[k] !== '') settings[k] = s[k];
    const out = {};
    const e = s.env;
    if (e && typeof e === 'object' && !Array.isArray(e)) {
      for (const [k, v] of Object.entries(e)) {
        if (!isSignInEnvKey(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
      }
    }
    return Object.keys(out).length || Object.keys(settings).length ? { state: 'found', env: out, settings } : none('none');
  } catch { return none('none'); }
}

export const SAFETY_DENY_MAX = 500;
export const SETTINGS_FILE_MAX = 1024 * 1024;
const noSafety = () => ({ deny: [], sandbox: null });
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const readCapped = (p) => {
  if (statSync(p).size > SETTINGS_FILE_MAX) throw Object.assign(new Error('settings file too large'), { code: 'EFBIG' });
  return readFileSync(p, 'utf8');
};
function settingsObject(file, read) {
  try {
    const raw = String(read(file));
    if (raw.length > SETTINGS_FILE_MAX) return null;
    const s = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
    return isPlain(s) ? s : null;
  } catch { return null; }
}

// Why: Claude Code silently drops a whole settings file, guards included, when one sandbox key is invalid.
const isBool = (v) => typeof v === 'boolean';
const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isText = (v) => typeof v === 'string' && v !== '';
const isPort = (v) => Number.isInteger(v) && v >= 0 && v <= 65535;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isEnvName = (v) => typeof v === 'string' && ENV_NAME_RE.test(v);
const isMachName = (s) => typeof s === 'string' && !(s.endsWith('*') ? s.slice(0, -1) : s).includes('*');
function capturingRegex(src) {
  if (typeof src !== 'string') return false;
  try { return new RegExp(`${new RegExp(src).source}|`).exec('').length - 1 >= 1; } catch { return false; }
}
function shapeProblem(o, shape, at) {
  if (!isPlain(o)) return at;
  for (const [k, v] of Object.entries(o)) {
    const here = `${at}.${k}`;
    const check = k !== '__proto__' && Object.hasOwn(shape, k) ? shape[k] : null;
    if (!check) return here;
    const p = typeof check === 'function' ? (check(v) ? null : here)
      : typeof check.problem === 'function' ? check.problem(v, here) : shapeProblem(v, check, here);
    if (p) return p;
  }
  return null;
}
const isCredMode = (v) => v === 'deny' || v === 'mask';
const CRED_COMMON = Object.freeze({ mode: isCredMode, extract: (v) => typeof v === 'string', decode: (v) => v === 'jwt',
  onExtractNoMatch: (v) => v === 'warn' || v === 'deny' || v === 'error', maskClaims: isStrList, injectHosts: isStrList });
const CRED_FILE = Object.freeze({ ...CRED_COMMON, path: isText, maskDuplicates: isBool });
const CRED_ENV = Object.freeze({ ...CRED_COMMON, name: isEnvName });
function credentialProblem(e, env, at) {
  const p = shapeProblem(e, env ? CRED_ENV : CRED_FILE, at);
  if (p) return p;
  if (env ? !isEnvName(e.name) : !isText(e.path)) return `${at}.${env ? 'name' : 'path'}`;
  if (!isCredMode(e.mode)) return `${at}.mode`;
  if (e.mode !== 'mask') return null;
  if (!env && e.path.endsWith('/')) return `${at}.path`;
  if (e.extract !== undefined && !capturingRegex(e.extract)) return `${at}.extract`;
  if (e.maskClaims !== undefined && (!e.maskClaims.length || e.maskClaims.some((c) => !c) || e.decode === undefined)) return `${at}.maskClaims`;
  if (env && e.decode !== undefined && (e.extract !== undefined || e.onExtractNoMatch === 'deny' || e.onExtractNoMatch === 'error')) return `${at}.decode`;
  return null;
}
const listOf = (entry) => ({ problem: (v, at) => {
  if (!Array.isArray(v)) return at;
  for (let i = 0; i < v.length; i++) { const p = entry(v[i], `${at}[${i}]`); if (p) return p; }
  return null;
} });
const AWS_PAIR = Object.freeze({ accessKeyIdVar: isEnvName, secretAccessKeyVar: isEnvName, sessionTokenVar: isEnvName });
const SIGV4_POLICY = (v) => v === 'deny' || v === 'passthrough';
const CREDENTIALS = Object.freeze({
  files: listOf((e, at) => credentialProblem(e, false, at)),
  envVars: listOf((e, at) => credentialProblem(e, true, at)),
  allowPlaintextInject: isBool,
  awsPairs: { problem: (v, at) => {
    // Why: The CLI refuses a variable used in two slots and then drops the whole settings file, guards too.
    const seen = new Set();
    return listOf((e, here) => {
      const p = shapeProblem(e, AWS_PAIR, here);
      if (p) return p;
      if (!isEnvName(e.accessKeyIdVar) || !isEnvName(e.secretAccessKeyVar)) return here;
      for (const n of [e.accessKeyIdVar, e.secretAccessKeyVar, e.sessionTokenVar]) {
        if (n === undefined) continue;
        if (seen.has(n)) return here;
        seen.add(n);
      }
      return null;
    }).problem(v, at);
  } },
  sigv4: { streaming: SIGV4_POLICY, presigned: SIGV4_POLICY, sigv4a: SIGV4_POLICY },
});
const SANDBOX_SHAPE = Object.freeze({
  enabled: isBool, failIfUnavailable: isBool, autoAllowBashIfSandboxed: isBool, allowUnsandboxedCommands: isBool,
  network: {
    allowedDomains: isStrList, deniedDomains: isStrList, strictAllowlist: isBool, allowManagedDomainsOnly: isBool, allowUnixSockets: isStrList,
    allowAllUnixSockets: isBool, allowLocalBinding: isBool, allowMachLookup: (v) => Array.isArray(v) && v.every(isMachName),
    httpProxyPort: isPort, socksProxyPort: isPort, tlsTerminate: { caCertPath: isText, caKeyPath: isText },
  },
  filesystem: { allowWrite: isStrList, denyWrite: isStrList, denyRead: isStrList, allowRead: isStrList, allowManagedReadPathsOnly: isBool, disabled: isBool },
  credentials: CREDENTIALS,
  ignoreViolations: (v) => isPlain(v) && Object.entries(v).every(([k, x]) => k !== '__proto__' && isStrList(x)),
  enableWeakerNestedSandbox: isBool, enableWeakerNetworkIsolation: isBool, allowAppleEvents: isBool,
  allowNestedUserNamespaces: isBool,
  excludedCommands: isStrList,
  ripgrep: { problem: (v, at) => shapeProblem(v, { command: (x) => typeof x === 'string', args: isStrList }, at) || (typeof v.command === 'string' ? null : at) },
  bwrapPath: (v) => typeof v === 'string', socatPath: (v) => typeof v === 'string',
});

export function sandboxProblem(sandbox) {
  return shapeProblem(sandbox, SANDBOX_SHAPE, 'sandbox');
}
export const sandboxNotCarried = (who, problem) => `Worca did not carry ${who} sandbox settings: ${problem} is not valid.`;

export function layerSandbox(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__') continue;
    const b = Object.hasOwn(out, k) ? out[k] : undefined;
    out[k] = Array.isArray(b) && Array.isArray(v) ? [...new Set([...b, ...v])] : isPlain(b) && isPlain(v) ? layerSandbox(b, v) : v;
  }
  return out;
}

const PATH_RULE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Glob', 'Grep', 'LS']);
const BACKSLASH = String.fromCharCode(92);
function posixDir(dir) {
  const f = String(dir).split(BACKSLASH).join('/');
  if (f.startsWith('//')) return null;
  const m = /^([A-Za-z]):(\/.*)?$/.exec(f);
  const p = m ? `/${m[1].toLowerCase()}${m[2] || '/'}` : f;
  return p.startsWith('/') ? p.replace(/\/+$/, '') : null;
}
export function anchoredDenyRule(rule, configDir) {
  const m = folderRule(rule);
  if (!m) return rule;
  const dir = posixDir(configDir);
  return dir === null ? rule : `${m[1]}(/${dir}${m[2]})`;
}
function folderRule(rule) {
  const m = /^([A-Za-z][A-Za-z0-9_]*)\(([\s\S]*)\)$/.exec(String(rule));
  return m && PATH_RULE_TOOLS.has(m[1]) && m[2].startsWith('/') && !m[2].startsWith('//') ? m : null;
}
const unanchoredNote = (n) => `${n} of your deny rules ${n === 1 ? 'names' : 'name'} a path in your Claude Code settings folder (they start with one "/"), `
  + 'and that folder is on a network path, so Worca could not carry them as written: in this try they do not protect that folder.';

// Why: Claude Code ignores these in a project's settings; carried in Worca's own file they would take effect.
export const PROJECT_IGNORED_SANDBOX_KEYS = Object.freeze(['network.strictAllowlist', 'network.tlsTerminate', 'network.allowManagedDomainsOnly',
  'filesystem.disabled', 'filesystem.allowManagedReadPathsOnly', 'credentials.allowPlaintextInject', 'credentials.awsPairs', 'credentials.sigv4',
  'allowAppleEvents', 'ripgrep', 'bwrapPath', 'socatPath']);
// Why: Claude Code ignores a project's true here but obeys its false, so only the true may be left out.
export const PROJECT_TRUE_IGNORED_SANDBOX_KEYS = Object.freeze(['allowUnsandboxedCommands', 'allowNestedUserNamespaces']);
export const STRICT_ALLOWLIST_IGNORED_SANDBOX_KEYS = Object.freeze(['network.allowedDomains', 'network.httpProxyPort', 'network.socksProxyPort']);
// Why: Inside Worca's own file the CLI does not filter a project's values: its
// allowRead would re-open a path that a deny rule closes.
function ownTriggers(ownDeny) {
  const rules = (Array.isArray(ownDeny) ? ownDeny : []).filter((r) => typeof r === 'string').map((r) => r.trim());
  return { readDeny: rules.some((r) => /^Read\((?!\))[\s\S]*\)$/.test(r)), domainDeny: rules.some((r) => /^WebFetch\(domain:[\s\S]+\)$/.test(r)) };
}
const ownFilteredKeys = (own) => [...(own.readDeny ? ['filesystem.allowRead', 'filesystem.allowWrite'] : []),
  ...(own.domainDeny ? ['network.httpProxyPort', 'network.socksProxyPort'] : [])];
function projectLayer(sb, { strict, own = [] }) {
  const drop = new Set([...PROJECT_IGNORED_SANDBOX_KEYS, ...(strict ? STRICT_ALLOWLIST_IGNORED_SANDBOX_KEYS : [])]);
  const left = new Set(own);
  const dropped = [];
  const walk = (o, prefix) => {
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      if (k === '__proto__') continue;
      const path = prefix ? `${prefix}.${k}` : k;
      if (drop.has(path) || (PROJECT_TRUE_IGNORED_SANDBOX_KEYS.includes(path) && v === true)) { dropped.push(`sandbox.${path}`); continue; }
      if (left.has(path)) continue;
      if (isPlain(v) && [...drop, ...left].some((d) => d.startsWith(`${path}.`))) {
        const sub = walk(v, path);
        if (Object.keys(sub).length || !Object.keys(v).length) out[k] = sub;
        continue;
      }
      out[k] = v;
    }
    return out;
  };
  return { sandbox: walk(sb, ''), dropped };
}

// Why: The CLI resolves a relative path against the folder of its settings file:
// moved as it is, the rule would protect another folder.
const SANDBOX_FS_PATH_KEYS = Object.freeze(['allowWrite', 'denyWrite', 'denyRead', 'allowRead']);
const fwdSlashes = (p) => (process.platform === 'win32' ? String(p).split(BACKSLASH).join('/') : String(p));
const isRelativeSandboxPath = (v) => {
  const t = v.trim();
  return !(t === '~' || /^~[\\/]/.test(t) || t.startsWith('//') || isAbsolute(t)
    || (process.platform === 'win32' && /^%(?:USERPROFILE|APPDATA|LOCALAPPDATA)%/i.test(t)));
};
function placeSandboxPaths(sb, root) {
  const base = root ? fwdSlashes(root) : null;
  const placeable = !!base && !base.startsWith('//');
  const place = (v) => posix.join(base, fwdSlashes(v.trim()));
  const dropped = [];
  const keep = (list, at) => list.filter((v, i) => {
    const out = typeof v === 'string' && isRelativeSandboxPath(v);
    if (out) dropped.push(`${at}[${i}]`);
    return !out;
  });
  const fix = (list, at) => (placeable ? list.map((v) => (typeof v === 'string' && isRelativeSandboxPath(v) ? place(v) : v)) : keep(list, at));
  const out = { ...sb };
  if (isPlain(out.filesystem)) {
    const f = { ...out.filesystem };
    for (const k of SANDBOX_FS_PATH_KEYS) if (Array.isArray(f[k])) f[k] = fix(f[k], `sandbox.filesystem.${k}`);
    out.filesystem = f;
  }
  if (isPlain(out.credentials) && Array.isArray(out.credentials.files)) {
    const files = [];
    out.credentials.files.forEach((e, i) => {
      if (!isPlain(e) || typeof e.path !== 'string' || !isRelativeSandboxPath(e.path)) files.push(e);
      else if (placeable) files.push({ ...e, path: place(e.path) });
      else dropped.push(`sandbox.credentials.files[${i}]`);
    });
    out.credentials = { ...out.credentials, files };
  }
  if (isPlain(out.ignoreViolations)) {
    const iv = {};
    for (const [pat, list] of Object.entries(out.ignoreViolations)) {
      if (pat !== '__proto__') iv[pat] = Array.isArray(list) ? keep(list, `sandbox.ignoreViolations.${pat}`) : list;
    }
    out.ignoreViolations = iv;
  }
  if (isPlain(out.network) && Array.isArray(out.network.allowUnixSockets)) {
    out.network = { ...out.network, allowUnixSockets: keep(out.network.allowUnixSockets, 'sandbox.network.allowUnixSockets') };
  }
  return { sandbox: out, dropped };
}
function leftOutNote(who, keys, paths) {
  const parts = [];
  if (keys.length) parts.push(`Worca did not carry these sandbox settings from ${who}: ${keys.join(', ')}. Claude Code takes them only from your own, managed or command-line settings.`);
  if (paths.length) parts.push(`Worca did not carry these sandbox paths from ${who}, as it could not tell what they point at once moved: ${paths.join(', ')}.`);
  return parts.length ? parts.join(' ') : null;
}
function checkoutSettingsFile(cwd, name) {
  try {
    if (!lstatSync(join(cwd, '.claude')).isDirectory()) return null;
    const p = join(cwd, '.claude', name);
    return lstatSync(p).isFile() ? p : null;
  } catch { return null; }
}

export function readUserSafety({ env = process.env, home, read = readCapped, cwd = null, sources = ['project', 'local'], userLoaded = true, ownDeny = [] } = {}) {
  try {
    const file = userSettingsFile({ env, home });
    if (!file) return noSafety();
    const s = settingsObject(file, read);
    if (!s) return noSafety();
    const configDir = dirname(file);
    const d = isPlain(s.permissions) && Array.isArray(s.permissions.deny) ? s.permissions.deny : [];
    const kept = [...new Set(d.filter((x) => typeof x === 'string' && x.trim()))];
    const deny = [...new Set(kept.map((r) => anchoredDenyRule(r, configDir)))].slice(0, SAFETY_DENY_MAX);
    const warnings = [];
    const notes = [];
    const unanchored = posixDir(configDir) === null ? kept.filter((r) => folderRule(r)).length : 0;
    if (unanchored) notes.push(unanchoredNote(unanchored));
    let sandbox = isPlain(s.sandbox) ? s.sandbox : null;
    const bad = sandbox ? sandboxProblem(sandbox) : null;
    if (bad) { warnings.push(sandboxNotCarried('your', bad)); sandbox = null; }
    if (sandbox) {
      const placed = placeSandboxPaths(sandbox, configDir);
      sandbox = placed.sandbox;
      const n = leftOutNote('your Claude Code settings', [], placed.dropped);
      if (n) notes.push(n);
      // Why: Else the person's sandbox would auto-approve Bash in a run that loads only project settings.
      if (userLoaded === false) sandbox = { ...sandbox, autoAllowBashIfSandboxed: false };
    }
    if (sandbox && typeof cwd === 'string' && cwd) {
      const strict = isPlain(sandbox.network) && sandbox.network.strictAllowlist === true;
      const list = Array.isArray(sources) ? sources : [];
      for (const [name, source] of [['settings.json', 'project'], ['settings.local.json', 'local']]) {
        if (!list.includes(source)) continue;
        const f = checkoutSettingsFile(cwd, name);
        const p = f ? settingsObject(f, read) : null;
        if (!p || !isPlain(p.sandbox)) continue;
        const pBad = sandboxProblem(p.sandbox);
        if (pBad) { warnings.push(sandboxNotCarried(`the project's .claude/${name}`, pBad)); continue; }
        const layer = projectLayer(p.sandbox, { strict, own: ownFilteredKeys(ownTriggers(ownDeny)) });
        const placed = placeSandboxPaths(layer.sandbox, cwd);
        const n = leftOutNote(`the project's .claude/${name}`, layer.dropped, placed.dropped);
        if (n) notes.push(n);
        sandbox = layerSandbox(sandbox, placed.sandbox);
      }
      const clash = sandboxProblem(sandbox);
      if (clash) { warnings.push(sandboxNotCarried('your', `${clash} (with the project's laid over it)`)); sandbox = null; }
    }
    return { deny, sandbox, ...(warnings.length ? { warnings } : {}), ...(notes.length ? { notes } : {}) };
  } catch { return noSafety(); }
}
