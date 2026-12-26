// Why: Secrets go over stdin: arguments show in ps, and every grandchild inherits the environment.

import { redactAskText } from './ask/redact.mjs';
import { crashLine, crashWords } from '../shared/error-text.mjs';
import { clipMiddle } from './run-text.mjs';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envFlag } from './model-env.mjs';
import { PROXY_URL_NAMES, proxyUrlHasLogin } from './env-proxy.mjs';
import { WORCA_PLUGIN_API } from './plugin-api.mjs';
import { normalizeManifest, negotiatedApi, DEFAULT_OP_TIMEOUT_MS } from './plugin-manifest.mjs';
import { readPluginsLock, pluginCurrentDir } from './plugins-lock.mjs';
import { readPluginConfig, readPluginState, writePluginState, listProfileIds, DEFAULT_PROFILE } from './plugin-config.mjs';
import { agentSpawn, killAgentGroup, pluginIdentity } from './agent-user.mjs';

const CHILD_PATH = fileURLToPath(new URL('./plugin-shim-child.mjs', import.meta.url));

export { DEFAULT_OP_TIMEOUT_MS };

const KINDS = new Set(['auth', 'rate-limit', 'network', 'plugin', 'timeout', 'protocol', 'unimplemented']);

export class PluginOpError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = 'PluginOpError';
    this.kind = KINDS.has(kind) ? kind : 'plugin';
  }
}

let _mockResponses = null;
let _mockModule = null;
const mockFixtures = () => (_mockModule ??= import('./plugin-shim-mock.mjs'));

export function setMockSourceResponses(map) {
  _mockResponses = map && typeof map === 'object' ? map : null;
  if (!_mockResponses && _mockModule) _mockModule.then((m) => m.resetMockTickets());
}

function mockMode() {
  return envFlag('WORCA_MOCK', 'ORCH_MOCK');
}

async function mockCall(op, args) {
  const entry = _mockResponses && op in _mockResponses ? _mockResponses[op] : (await mockFixtures()).MOCK_DEFAULTS[op];
  if (entry === undefined) {
    throw new PluginOpError('unimplemented', `mock: no canned response for op "${op}"`);
  }
  try {
    return await (typeof entry === 'function' ? entry(args) : entry);
  } catch (err) {
    if (err instanceof PluginOpError) throw err;
    throw new PluginOpError(err?.kind || 'plugin', err?.message || String(err));
  }
}

function loadSource(plugin, sourceId) {
  const lock = readPluginsLock();
  const entry = lock[plugin];
  if (!entry) throw new PluginOpError('plugin', `plugin "${plugin}" is not installed`);
  if (entry.enabled === false) throw new PluginOpError('plugin', `plugin "${plugin}" is disabled; enable it on the Marketplace page`);
  const dir = pluginCurrentDir(plugin);
  let manifest;
  try {
    const norm = normalizeManifest(JSON.parse(readFileSync(join(dir, 'worca-cc-plugin.json'), 'utf8')), { dir });
    if (!norm.ok) throw new Error(norm.errors.join('; '));
    manifest = norm.manifest;
  } catch (err) {
    throw new PluginOpError('plugin', `plugin "${plugin}": cannot read manifest: ${err.message}`);
  }
  const source = (manifest.taskSources || []).find((s) => s.id === sourceId);
  if (!source) throw new PluginOpError('plugin', `plugin "${plugin}" has no task source "${sourceId}"`);
  const apiVersion = negotiatedApi(manifest.engines?.worcaApi) ?? WORCA_PLUGIN_API;
  return { dir, source, apiVersion };
}

export function opTimeoutMs(source, callerMs) {
  if (Number.isFinite(callerMs) && callerMs > 0) return callerMs;
  return Number.isInteger(source?.timeoutMs) ? source.timeoutMs : DEFAULT_OP_TIMEOUT_MS;
}

export function raisedTimeoutMs(floorMs, declaredMs) {
  return Number.isInteger(declaredMs) && declaredMs > floorMs ? declaredMs : floorMs;
}

export function sourceTimeoutMs(plugin, sourceId) {
  try {
    const { timeoutMs } = loadSource(plugin, sourceId).source;
    return Number.isInteger(timeoutMs) ? timeoutMs : null;
  } catch {
    return null;
  }
}

export function scrubbedEnv(platform = process.platform, env = process.env) {
  const child = {};
  if (env.PATH) child.PATH = env.PATH;
  if (env.HOME) child.HOME = env.HOME;
  const names = proxyUrlHasLogin(env) ? NO_PROXY_NAMES : [...PROXY_URL_NAMES, ...NO_PROXY_NAMES];
  for (const k of [...names, ...CA_NAMES]) if (env[k]) child[k] = env[k];
  if (platform === 'win32') {
    for (const k of WIN32_ENV_BASELINE) if (env[k]) child[k] = env[k];
  }
  return child;
}

const NO_PROXY_NAMES = ['NO_PROXY', 'no_proxy'];
const CA_NAMES = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'GIT_SSL_CAINFO', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE'];

let withheldProxyNoticed = false;

export function withheldProxyNotice() {
  if (withheldProxyNoticed || !proxyUrlHasLogin()) return null;
  withheldProxyNoticed = true;
  return 'proxy: HTTP(S)_PROXY carries credentials, which plugin code never receives, and the corporate proxy is not running; plugin connectors and chat channels go direct';
}

export function warnWithheldProxy() {
  const text = withheldProxyNotice();
  if (text) console.error(`worca: ${text}`);
}

export function _resetWithheldProxyNotice() {
  withheldProxyNoticed = false;
}

export const WIN32_ENV_BASELINE = Object.freeze([
  'USERPROFILE', 'SYSTEMROOT', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA',
]);

export function pluginChildSpawn(nodeArgs, { env = process.env, platform = process.platform } = {}) {
  const childEnv = scrubbedEnv(platform, env);
  const user = platform !== 'win32' ? pluginIdentity(env) : null;
  if (!user) return { file: process.execPath, args: nodeArgs, options: { env: childEnv }, user: null };
  const s = agentSpawn(process.execPath, nodeArgs, childEnv, user);
  return { file: s.file, args: s.args, options: { env: s.env, detached: true }, user };
}

export function killPluginChild(child, user, killGroup = killAgentGroup) {
  const alive = child.exitCode == null && child.signalCode == null;
  try { child.kill('SIGKILL'); } catch {}
  if (user && alive) killGroup(child.pid, user);
}

function assertProfileInvariant({ plugin, sourceId, source, profile, allowLegacyDefault }) {
  if (source.multiProfile === true) {
    if (!profile) {
      throw new PluginOpError('plugin',
        `task source "${plugin}/${sourceId}" has per-profile configuration; pass a profile (e.g. --profile <id>)`);
    }
    if (profile === DEFAULT_PROFILE) {
      if (!allowLegacyDefault) {
        throw new PluginOpError('plugin',
          `"${DEFAULT_PROFILE}" is the reserved shared bucket, not a profile of "${plugin}/${sourceId}"; pass a profile from the roster`);
      }
    } else if (!listProfileIds(plugin).includes(profile)) {
      throw new PluginOpError('plugin',
        `plugin "${plugin}" has no profile "${profile}"; create it on the Marketplace page (or POST /api/plugins/${plugin}/profiles) first`);
    }
  } else if (profile && profile !== DEFAULT_PROFILE) {
    throw new PluginOpError('plugin', `task source "${plugin}/${sourceId}" does not use profiles`);
  }
}

function completeFrame(stdout) {
  try {
    const frame = JSON.parse(stdout);
    return frame && typeof frame === 'object' && !Array.isArray(frame) && typeof frame.ok === 'boolean' && Array.isArray(frame.logs) ? frame : null;
  } catch {
    return null;
  }
}

function saidShort(said) {
  if (said.length <= 400) return said;
  const crash = crashWords(said);
  if (crash) return clipMiddle(crash, 400);
  const [ends, why] = [clipMiddle(said, 400), clipMiddle(crashLine(said), 200)];
  return ends.includes(why) ? ends : `${why} (${clipMiddle(said, 200)})`;
}

export async function callSource({ plugin, sourceId, op, args = {}, profile, timeoutMs, logger, allowLegacyDefault = false } = {}) {
  const log = typeof logger === 'function'
    ? logger
    : (level, msg) => console.error(`[plugin:${plugin}] ${level}: ${msg}`);
  const prof = profile || DEFAULT_PROFILE;
  // Why: Loads the vault key first: without it the config read below sees a vaulted secret as unset.
  await (await import('./settings.mjs')).primeSettingsVaultIfEnabled();

  if (mockMode()) {
    let mockSource = null;
    try { mockSource = loadSource(plugin, sourceId).source; } catch { mockSource = null; }
    if (mockSource) assertProfileInvariant({ plugin, sourceId, source: mockSource, profile, allowLegacyDefault });
    const r = await mockCall(op, args);
    if (op === 'reportResult') writePluginState(plugin, { lastReport: JSON.stringify(args) }, prof);
    return r;
  }

  const { dir, source, apiVersion } = loadSource(plugin, sourceId);
  const limit = opTimeoutMs(source, timeoutMs);
  assertProfileInvariant({ plugin, sourceId, source, profile, allowLegacyDefault });
  const payload = JSON.stringify({
    apiVersion,
    module: resolve(dir, source.module),
    op,
    profile: prof,
    config: readPluginConfig(plugin, source.configSchema, prof),
    state: readPluginState(plugin, prof),
    args,
  });

  warnWithheldProxy();

  const frame = await new Promise((resolveFrame, rejectFrame) => {
    const run = pluginChildSpawn([...(process.env.WORCA_PLUGIN_INSPECT ? ['--inspect-brk'] : []), CHILD_PATH]);
    const child = spawn(run.file, run.args, { ...run.options, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const killTimer = setTimeout(() => { timedOut = true; killPluginChild(child, run.user); }, limit);
    const settle = (fn, v) => { if (!settled) { settled = true; clearTimeout(killTimer); fn(v); } };
    child.stdout?.setEncoding('utf8').on('data', (c) => { stdout += c; });
    child.stderr?.setEncoding('utf8').on('data', (c) => { stderr += c; });
    child.on('error', (err) => settle(rejectFrame, new PluginOpError('protocol', `plugin "${plugin}": spawn failed: ${err.message}`)));
    child.on('close', (code, signal) => {
      const answered = completeFrame(stdout);
      if (timedOut) {
        if (answered) {
          log('warn', `plugin "${plugin}" op "${op}": the child was killed after answering `
            + `(timeout ${limit}ms); its answer is kept`);
          return settle(resolveFrame, answered);
        }
        return settle(rejectFrame, new PluginOpError('timeout', `plugin "${plugin}" op "${op}" exceeded ${limit}ms (child killed)`));
      }
      if (code !== 0) {
        if (answered) {
          const lines = stderr.split(/\r?\n/).filter((l) => l.trim());
          const line = lines.length ? lines[lines.length - 1] : '';
          log('warn', `plugin "${plugin}" op "${op}": the child crashed on exit after answering `
            + `(exit ${code ?? signal})${line ? `: ${redactAskText(line.trim()).slice(0, 160)}` : ''}; its answer is kept`);
          return settle(resolveFrame, answered);
        }
        const said = redactAskText(stderr);
        return settle(rejectFrame, new PluginOpError('protocol',
          `plugin "${plugin}" op "${op}": child exited ${code ?? signal}${said ? `: ${saidShort(said)}` : ''}`));
      }
      if (answered) return settle(resolveFrame, answered);
      settle(rejectFrame, new PluginOpError('protocol',
        `plugin "${plugin}" op "${op}": non-JSON on stdout (stdout is protocol-reserved; use ctx.log); got: ${redactAskText(stdout).slice(0, 200)}`));
    });
    // Why: A child that ends without reading its input raises EPIPE here, which would crash the server.
    child.stdin?.on('error', () => {});
    // Why: Any user can read process arguments and child processes inherit the env, so secrets go only over stdin.
    child.stdin?.end(payload);
  });

  for (const l of Array.isArray(frame.logs) ? frame.logs : []) {
    log(l?.level || 'info', String(l?.msg ?? ''));
  }
  if (!frame.ok) {
    throw new PluginOpError(frame.error?.kind || 'plugin', frame.error?.message || `plugin "${plugin}" op "${op}" failed`);
  }
  if (frame.stateDelta && typeof frame.stateDelta === 'object' && Object.keys(frame.stateDelta).length) {
    try { writePluginState(plugin, frame.stateDelta, prof); } catch (err) {
      if (err?.code !== 'JSON_UNREADABLE') throw err;
      log('error', `state not saved: ${err.message}`);
    }
  }
  return frame.result;
}
