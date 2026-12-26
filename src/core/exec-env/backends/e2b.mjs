// Why: Load e2b-sdk.mjs only inside a call: a static import closes a cycle through settings.mjs and can crash at start.
import { createHash } from 'node:crypto';
import { E2B_DEFAULT_TEMPLATE, CONTROL_REQUEST_TIMEOUT_MS, FILE_REQUEST_TIMEOUT_MS, STATUS_REQUEST_TIMEOUT_MS, DEFAULT_E2B_MAX_SANDBOXES,
  DEFAULT_E2B_MAX_WAIT_MIN, e2bConnection, e2bPreflight, redactKey } from '../e2b-config.mjs';
import { renderProjectDockerfile, e2bBaseVersion, pinnedClaudeCodeVersion } from './e2b-template.mjs';
import { sandboxEgress, SANDBOX_EGRESS_HELP } from '../../sandbox-egress.mjs';

const named = (err, sdk, name) => (typeof sdk?.[name] === 'function' && err instanceof sdk[name])
  || err.name === name || err.constructor?.name === name;
export function isSandboxGone(err, sdk = null) {
  return !!err && (named(err, sdk, 'SandboxNotFoundError') || named(err, sdk, 'SandboxNotRunningError'));
}
export function isSandboxUnreachable(err, sdk = null) {
  return !!err && named(err, sdk, 'SandboxUnreachableError');
}
export function e2bInstalled() {
  try { import.meta.resolve('e2b'); return true; } catch { return false; }
}

export const TEMPLATE_RE = /^[a-z0-9][a-z0-9_-]{0,62}(:[a-z0-9][a-z0-9._-]{0,62})?$/;
const BUILD_CPU = 2;
const BUILD_MEMORY_MB = 4096;
const E2B_CLOUD_API = 'https://api.e2b.app';

export function e2bServerIdentity(env = process.env) {
  let url = String(env.E2B_API_URL || '').trim() || (env.E2B_DOMAIN ? `https://api.${env.E2B_DOMAIN}` : E2B_CLOUD_API);
  try { const u = new URL(url); url = `${u.origin}${u.pathname.replace(/\/+$/, '')}`; } catch {}
  const key = String(env.E2B_API_KEY || '');
  const fingerprint = key ? createHash('sha256').update(key).digest('hex').slice(0, 16) : 'none';
  return { id: `${url}#${fingerprint}`, label: `${url === E2B_CLOUD_API ? 'E2B Cloud' : url} (key ${redactKey(key)})` };
}

async function baseTemplateSize(sdk, conn, onLog) {
  const base = (conn.template || E2B_DEFAULT_TEMPLATE).split(':')[0];
  const fallback = `using ${BUILD_CPU} vCPU, ${BUILD_MEMORY_MB} MB`;
  try {
    const client = new sdk.ApiClient(new sdk.ConnectionConfig({ ...conn.opts, requestTimeoutMs: CONTROL_REQUEST_TIMEOUT_MS }));
    const res = await client.api.GET('/templates');
    if (!Array.isArray(res?.data)) throw new Error(res?.error?.message || `the API answered ${res?.response?.status}`);
    const t = res.data.find((x) => (x.aliases || []).includes(base) || (x.names || []).some((n) => n === base || n.endsWith(`/${base}`)));
    if (!Number.isInteger(t?.cpuCount) || !Number.isInteger(t?.memoryMB)) { onLog(`${base} is not on this server; ${fallback}`); return { cpuCount: BUILD_CPU, memoryMB: BUILD_MEMORY_MB }; }
    onLog(`sized like ${base} on this server: ${t.cpuCount} vCPU, ${t.memoryMB} MB`);
    return { cpuCount: t.cpuCount, memoryMB: t.memoryMB };
  } catch (err) {
    onLog(`could not read ${base}'s size (${err?.message || err}); ${fallback}`);
    return { cpuCount: BUILD_CPU, memoryMB: BUILD_MEMORY_MB };
  }
}

export function e2bClient(sdk, conn, { mock = false } = {}) {
  const ctl = () => ({ ...conn.opts, requestTimeoutMs: CONTROL_REQUEST_TIMEOUT_MS });
  const handle = (sb) => ({ id: sb.sandboxId, pathPrefix: sb.pathPrefix || '', box: sb });
  const all = async (pager) => { const out = []; while (pager.hasNext) out.push(...await pager.nextItems()); return out; };
  return {
    create: async ({ environment, tags, timeoutMs, network = null }) => {
      try {
        return handle(await sdk.Sandbox.create(environment, { ...ctl(), metadata: tags, timeoutMs, ...(network ? { network } : {}) }));
      } catch (err) {
        if (network && err?.statusCode === 400) {
          throw Object.assign(new Error(`E2B refused the sandbox's network settings (${err.message}). Check WORCA_EGRESS_ALLOW `
            + 'and WORCA_EGRESS_DENY, or set the project\'s sandbox network back to open.', { cause: err }), { errorClass: 'config' });
        }
        throw err;
      }
    },
    connect: async (id) => handle(await sdk.Sandbox.connect(id, ctl())),
    info: (id) => sdk.Sandbox.getInfo(id, ctl()),
    list: async (tags) => (await all(sdk.Sandbox.list({ ...conn.opts, query: { metadata: tags } })))
      .map((i) => ({ id: i.sandboxId, tags: i.metadata || {} })),
    countRunning: async ({ timeoutMs } = {}) => (await all(sdk.Sandbox.list({ ...conn.opts,
      ...(timeoutMs ? { requestTimeoutMs: timeoutMs } : {}), query: { state: ['running'] } }))).length,
    remove: (id) => sdk.Sandbox.kill(id, ctl()),
    run: async (box, cmd, { background = false, cwd, env, user, timeoutMs, stdin, onStdout, onStderr } = {}) => {
      // Why: The SDK keeps all output of a command: the stdout of a relay would fill the memory of the server.
      let handle = null;
      const drain = (self) => { const h = handle || self; if (h && typeof h._stdout === 'string') { h._stdout = ''; h._stderr = ''; } };
      const drained = (fn) => function (d) { try { return fn?.(d); } finally { drain(this); } };
      const out = stdin ? drained(onStdout) : onStdout; const err = stdin ? drained(onStderr) : onStderr;
      const r = await box.commands.run(cmd, {
        ...(background ? { background: true } : {}), ...(stdin ? { stdin: true, retainOutput: false } : {}), ...(cwd !== undefined ? { cwd } : {}), ...(env !== undefined ? { envs: env } : {}),
        ...(user ? { user } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(out ? { onStdout: out } : {}), ...(err ? { onStderr: err } : {}) });
      if (stdin) { handle = r; drain(r); }
      return r;
    },
    // Why: The sandbox decides the size: reading the whole file before the check could use up all memory.
    readFile: async (box, path, { maxBytes = null } = {}) => {
      if (maxBytes == null) return Buffer.from(await box.files.read(path, { format: 'bytes', requestTimeoutMs: FILE_REQUEST_TIMEOUT_MS }));
      const stream = await box.files.read(path, { format: 'stream', requestTimeoutMs: FILE_REQUEST_TIMEOUT_MS });
      const parts = []; let n = 0;
      for await (const c of stream) {
        n += c.length;
        if (n > maxBytes) { try { await stream.cancel?.(); } catch {} throw Object.assign(new Error(`${path} is larger than ${maxBytes} bytes`), { code: 'E_TOO_LARGE' }); }
        parts.push(Buffer.from(c));
      }
      return Buffer.concat(parts, n);
    },
    writeFile: (box, path, data) => box.files.write(path, new Blob([data]), { requestTimeoutMs: FILE_REQUEST_TIMEOUT_MS }),
    setTimeout: (box, ms) => box.setTimeout(ms),
    classifyError: (err) => (isSandboxGone(err, sdk) ? 'gone' : isSandboxUnreachable(err, sdk) ? 'unreachable' : null),
    describe: () => `key ${conn.keyHint}`,
    async buildEnvironment(spec, { name, onLog = () => {} }) {
      if (mock) throw new Error('E2B templates cannot be built in mock mode (the loopback fake has no Template API)');
      if (typeof sdk.Template !== 'function' || typeof sdk.Template.build !== 'function') {
        throw new Error('this e2b SDK cannot build templates (no Template API); install e2b@2.56.0');
      }
      const version = pinnedClaudeCodeVersion();
      const tpl = sdk.Template().fromDockerfile(renderProjectDockerfile(spec, { version }));
      const size = await baseTemplateSize(sdk, conn, onLog);
      const info = await sdk.Template.build(tpl, name, { ...conn.opts, ...size,
        onBuildLogs: (e) => onLog(String(e?.message ?? e)) });
      return { name: info?.name || name, id: info?.templateId ?? null, buildId: info?.buildId ?? null,
        specHash: spec.hash, baseVersion: e2bBaseVersion({ version }) };
    },
  };
}

const errText = (err) => { const why = err?.cause?.code || err?.cause?.message; return `${err?.message || err}${why ? ` (${why})` : ''}`; };

async function e2bStatus({ env = process.env, mock = false } = {}) {
  const server = mock ? 'the loopback fake (mock mode)' : e2bServerIdentity(env).label;
  if (!mock && !env.E2B_API_KEY) return { state: 'not-configured', server, error: "E2B_API_KEY is not set in the worca server's environment" };
  let sdk;
  try { const { loadE2b } = await import('../e2b-sdk.mjs'); sdk = await loadE2b({ mock }); }
  catch (err) { return { state: 'not-configured', server, error: errText(err) }; }
  try {
    const running = await e2bClient(sdk, e2bConnection(env), { mock }).countRunning({ timeoutMs: STATUS_REQUEST_TIMEOUT_MS });
    return { state: 'connected', server, running };
  } catch (err) {
    return { state: err && named(err, sdk, 'AuthenticationError') ? 'key-refused' : 'unreachable', server, error: errText(err) };
  }
}

const FROM = { project: 'the project setting', build: "the project's build", env: 'WORCA_E2B_TEMPLATE', default: 'the default' };

export const e2bBackend = Object.freeze({
  name: 'e2b',
  label: 'E2B sandbox',
  title: 'E2B',
  environmentNoun: 'template',
  workDir: '/tmp/worca-e2b',
  rebuildHint: 'npm run e2b:build',
  capabilities: Object.freeze({ pause: false, buildEnvironment: true,
    defaultMaxConcurrent: DEFAULT_E2B_MAX_SANDBOXES, defaultMaxWaitMin: DEFAULT_E2B_MAX_WAIT_MIN }),
  limitSettings: Object.freeze({ maxConcurrent: 'e2bMaxSandboxes', maxWaitMin: 'e2bMaxWaitMin' }),
  secretEnv: /^(E2B_|WORCA_E2B_)/,
  projectFields: Object.freeze([
    Object.freeze({ key: 'template', label: 'E2B template',
      hint: 'an E2B template name (lowercase letters, digits, - and _, optional :tag)', validate: (v) => TEMPLATE_RE.test(v) }),
    Object.freeze({ key: 'egress', label: 'Sandbox network', hint: 'open or allow', help: SANDBOX_EGRESS_HELP, placeholder: 'open',
      options: Object.freeze([Object.freeze({ value: 'open', label: 'Open' }), Object.freeze({ value: 'allow', label: 'Allow listed hosts only' })]),
      validate: (v) => v === 'open' || v === 'allow' }),
  ]),
  network: ({ config = {}, env = process.env } = {}) => sandboxEgress(config, env),
  preflight: (ctx) => e2bPreflight({ ...ctx, sdkInstalled: e2bInstalled }),
  configured: (env = process.env) => !!env.E2B_API_KEY && e2bInstalled(),
  async open({ mock = false, env = process.env } = {}) {
    const { loadE2b } = await import('../e2b-sdk.mjs');
    return e2bClient(await loadE2b({ mock }), e2bConnection(env), { mock });
  },
  resolveEnvironment({ config = {}, build = null, env = process.env } = {}) {
    const pick = (name, source) => ({ name, source, from: FROM[source] });
    if (typeof config.template === 'string' && config.template) return pick(config.template, 'project');
    if (typeof build?.name === 'string' && build.name) return pick(build.name, 'build');
    if (env.WORCA_E2B_TEMPLATE) return pick(env.WORCA_E2B_TEMPLATE, 'env');
    return pick(E2B_DEFAULT_TEMPLATE, 'default');
  },
  serverIdentity: (env = process.env) => e2bServerIdentity(env),
  status: (o) => e2bStatus(o),
  baseVersion: () => e2bBaseVersion(),
  environmentName: (projectKey) => e2bEnvironmentName(projectKey),
});

export function e2bEnvironmentName(projectKey) {
  const name = `${E2B_DEFAULT_TEMPLATE}-${projectKey}`;
  if (name.length <= 63) return name;
  const hash = projectKey.slice(-9);
  return `${name.slice(0, 63 - hash.length).replace(/-+$/, '')}${hash}`;
}
