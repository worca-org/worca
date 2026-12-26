import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripHostCredentials, isBackendSecret } from '../host-credentials.mjs';
import { mcpSecretFindings } from '../mcp-secrets.mjs';
import { VAULT_REF_PREFIX } from '../secrets/refs.mjs';

const hasVaultRef = (v) => typeof v === 'string' && v.includes(VAULT_REF_PREFIX);
import { remoteEnginesText, remoteEngineRefusal } from '../../shared/exec-env.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';

export const SANDBOX_TIMEOUT_MS = 30 * 60_000;
export const HEARTBEAT_MS = 5 * 60_000;
// Why: E2B ends a command after 60 seconds unless told otherwise, and an agent can work for many hours.
export const AGENT_COMMAND_TIMEOUT_MS = 24 * 3600_000;
export const SHELL_COMMAND_TIMEOUT_MS = 10 * 60_000;

export function redactKey(key) {
  const s = String(key || '');
  return s.length <= 8 ? '…' : `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export function modelCredential(env = process.env) {
  if (typeof env.CLAUDE_CODE_OAUTH_TOKEN === 'string' && env.CLAUDE_CODE_OAUTH_TOKEN.trim()) return { CLAUDE_CODE_OAUTH_TOKEN: env.CLAUDE_CODE_OAUTH_TOKEN };
  if (typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.trim()) return { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY };
  return null;
}

export const MODEL_CREDENTIAL_KEYS = Object.freeze(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']);
export const RELAY_OWNED_KEYS = Object.freeze([...MODEL_CREDENTIAL_KEYS, 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS']);
export const ENGINE_SANDBOX = Object.freeze({
  claude: Object.freeze({ allow: /^(ANTHROPIC_|CLAUDE_|MCP_|DISABLE_)|^(API_TIMEOUT_MS|API_FORCE_IDLE_TIMEOUT)$/,
    relayOwned: new RegExp(`^(${RELAY_OWNED_KEYS.join('|')})$`), hostOnly: Object.freeze([]), home: null,
    relay: Object.freeze({ upstream: 'anthropic', order: Object.freeze(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']),
      problem: "Neither CLAUDE_CODE_OAUTH_TOKEN nor ANTHROPIC_API_KEY is set in the worca server's environment; it stays on the server and signs the sandbox's model calls." }) }),
  codex: Object.freeze({ allow: /^(OPENAI_ORG_ID)$/, relayOwned: /^(CODEX_API_KEY|OPENAI_API_KEY|OPENAI_BASE_URL)$/,
    hostOnly: Object.freeze(['CODEX_HOME']), home: Object.freeze({ env: 'CODEX_HOME', dir: '.codex' }),
    relay: Object.freeze({ upstream: 'openai', order: Object.freeze(['CODEX_API_KEY', 'OPENAI_API_KEY']),
      problem: "Codex in a sandbox needs CODEX_API_KEY or OPENAI_API_KEY in the worca server's environment: worca signs its calls on the server. A ChatGPT sign-in (codex login) cannot be used in a sandbox." }) }),
  copilot: Object.freeze({ allow: /^(COPILOT_AUTO_UPDATE)$/, relayOwned: /^(COPILOT_GITHUB_TOKEN|COPILOT_PROVIDER_.*|COPILOT_OFFLINE|COPILOT_API_URL|COPILOT_DEBUG_GITHUB_API_URL)$/,
    hostOnly: Object.freeze(['COPILOT_HOME']), home: null,
    relay: Object.freeze({ upstream: 'copilot', order: Object.freeze(['COPILOT_GITHUB_TOKEN']), pat: true, needsModel: true,
      problem: "COPILOT_GITHUB_TOKEN is not set in the worca server's environment; worca signs a sandbox's Copilot calls with it on the server (copilot login stays in this machine's keychain). Use a fine-grained personal access token (github_pat_…) with only the Copilot Requests permission." }) }),
  cursor: Object.freeze({ allow: /^(CURSOR_MODEL)$/, relayOwned: /^(CURSOR_API_KEY|CURSOR_AUTH_TOKEN|CURSOR_API_ENDPOINT|CURSOR_AGENT_CLI_AUTHLESS_MODE)$/,
    hostOnly: Object.freeze(['CURSOR_CONFIG_DIR']), home: Object.freeze({ env: 'CURSOR_CONFIG_DIR', dir: '.cursor' }),
    relay: Object.freeze({ upstream: 'cursor', order: Object.freeze(['CURSOR_API_KEY']),
      problem: "CURSOR_API_KEY is not set in the worca server's environment; worca signs a sandbox's Cursor calls with it on the server (cursor-agent login stays in this machine's keychain)." }) }),
});
const relayOwned = (k) => Object.values(ENGINE_SANDBOX).some((s) => s.relayOwned.test(k));

export function engineSandbox(engine) {
  const name = engine || 'claude';
  if (!Object.hasOwn(ENGINE_SANDBOX, name)) throw new Error(`the ${name} engine cannot run in a remote sandbox (it runs the ${remoteEnginesText()} engines only)`);
  return ENGINE_SANDBOX[name];
}

const COMMON_ALLOW = /^LC_|^(LANG|LANGUAGE|TZ|NO_COLOR|FORCE_COLOR|CI)$/;
const SCRIPT_CONTRACT = /^WORCA_((IN|OUT|PARAM)_[A-Z0-9_]+|ENVELOPE|VERDICT|CWD|PIPELINE_DIR|PROJECT_DIR|CHECKPOINT_REF|CYCLE|RUN_ID|PLATFORM|EXEC_ENV|MOCK|BENCH)$/;
export const SECRET_VAR_NAME = /_(TOKEN|SECRET|KEY|PASSWORD|PASSWD|PASS|CREDENTIALS?)$/i;
const NEVER = /^(GH_|GITHUB_)/;
const never = (k) => NEVER.test(k) || isBackendSecret(k);
const HOST_ONLY = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'PORT',
  'CLAUDE_CONFIG_DIR', 'WORCA_HOST_PID', 'WORCA_HOME', 'WORCA_RUN_ROOT', 'WORCA_PROJECTS_ROOT']);
const HOST_ONLY_RE = /^WORCA_BROKER/;

export function sandboxEnv(env, { keep = [], engine = 'claude' } = {}) {
  const spec = engineSandbox(engine);
  const keepSet = new Set(keep);
  const allowed = (k) => keepSet.has(k) || SCRIPT_CONTRACT.test(k) || ((COMMON_ALLOW.test(k) || spec.allow.test(k)) && !SECRET_VAR_NAME.test(k));
  const out = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v !== 'string' || HOST_ONLY.has(k) || spec.hostOnly.includes(k) || HOST_ONLY_RE.test(k) || never(k) || relayOwned(k)) continue;
    if (hasVaultRef(v)) continue;
    if (allowed(k)) out[k] = v;
  }
  return stripHostCredentials(out);
}

export const FINE_GRAINED_PAT_RE = /^github_pat_[A-Za-z0-9_]{20,}$/;
const filled = (v) => typeof v === 'string' && !!v.trim();
const tokenKind = (t) => (/^ghp_/.test(t) ? 'a classic token (ghp_)' : /^gho_/.test(t) ? 'an OAuth token (gho_)'
  : /^gh[usr]_/.test(t) ? `a ${t.slice(0, 4)} token` : 'not a fine-grained token');

export function engineCredential(engine, env = process.env) {
  const r = Object.hasOwn(ENGINE_SANDBOX, engine || 'claude') ? ENGINE_SANDBOX[engine || 'claude'].relay : null;
  if (!r) return { problem: `the ${engine} engine cannot run in a remote sandbox` };
  const source = r.order.find((k) => filled(env[k]));
  if (!source) return { problem: r.problem };
  const value = env[source].trim();
  if (r.pat && !FINE_GRAINED_PAT_RE.test(value)) return { problem: `${source} is ${tokenKind(value)}: worca signs a sandbox's Copilot calls only with a fine-grained personal access token (github_pat_…), never a classic or OAuth token, which reaches every repository your account can. Create a fine-grained token with only the Copilot Requests permission.` };
  return { value, source };
}

const LOOPBACK = /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)$/i;
export const isLoopbackHost = (h) => LOOPBACK.test(String(h || ''));
export const isLoopbackUrl = (url) => { try { return isLoopbackHost(new URL(String(url)).hostname); } catch { return false; } };
const GITHUB_TOKEN_RE = /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/;
const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g;

export function sandboxMcpConfig(config) {
  const servers = config?.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};
  const kept = {}; const dropped = [];
  for (const [name, s] of Object.entries(servers)) {
    if (typeof s?.url !== 'string') { dropped.push({ name, reason: 'runs a command on the worca host' }); continue; }
    let host; try { host = new URL(s.url).hostname; } catch { dropped.push({ name, reason: 'has an invalid url' }); continue; }
    if (isLoopbackHost(host)) { dropped.push({ name, reason: `points at ${host}, which inside the sandbox is the sandbox itself` }); continue; }
    if (GITHUB_TOKEN_RE.test(JSON.stringify(s))) { dropped.push({ name, reason: 'carries a GitHub token' }); continue; }
    if (hasVaultRef(JSON.stringify(s))) { dropped.push({ name, reason: 'carries a secret vault reference, which only this machine can read' }); continue; }
    const found = mcpSecretFindings(s);
    if (found.length) { dropped.push({ name, reason: `carries a secret (${found.join(', ')})` }); continue; }
    kept[name] = s;
  }
  const refsOf = (v) => [...new Set([...JSON.stringify(v).matchAll(ENV_REF_RE)].map((m) => m[1]))].sort();
  const exposed = Object.entries(kept).map(([name, s]) => ({ name, envRefs: refsOf(s) })).filter((e) => e.envRefs.length);
  return { config: { ...(config || {}), mcpServers: kept }, dropped, envRefs: refsOf(kept), exposed };
}

export function instanceTag(worcaHomeDir) {
  const file = join(worcaHomeDir, INSTANCE_ID_FILE);
  try { const id = readFileSync(file, 'utf8').trim(); if (/^[0-9a-f]{12}$/.test(id)) return id; } catch {}
  let home = worcaHomeDir; try { home = realpathSync(worcaHomeDir); } catch {}
  // Why: Two hosts can share a home path: with the same tag, a sweep of one ends the other's sandboxes.
  const id = createHash('sha1').update(`${home}\0${hostname()}`).digest('hex').slice(0, 12);
  try {
    mkdirSync(worcaHomeDir, { recursive: true });
    writeFileSync(file, `${id}\n`, { flag: 'wx' });
  } catch (err) {
    if (err?.code === 'EEXIST') { try { const won = readFileSync(file, 'utf8').trim(); if (/^[0-9a-f]{12}$/.test(won)) return won; } catch {} }
  }
  return id;
}
export const INSTANCE_ID_FILE = 'instance-id';

export function remotePreflight({ title, engine, isWorkspace, workMode = 'git', runRootMode = 'detached', platform = process.platform }) {
  const errors = [];
  if (workMode === 'folder') errors.push(`${title} execution needs a git project; this is a Folder project. Pick Local.`);
  if (workMode === 'none') errors.push(`${title} execution needs a project; this run has none. Pick Local.`);
  const engineRefusal = engine ? remoteEngineRefusal(title, engine) : null;
  if (engineRefusal) errors.push(engineRefusal);
  if (isWorkspace) errors.push(`${title} execution runs single-project runs only; this is a workspace run. Pick Local for workspace runs.`);
  if (runRootMode === 'legacy') errors.push(`${title} execution needs the detached run-root mode, but WORCA_RUN_ROOT (or the runRootMode setting) is "legacy". Unset it, or pick Local.`);
  if (platform === 'win32') errors.push(`${title} execution needs a macOS or Linux worca host (it mirrors POSIX paths into the sandbox).`);
  return errors;
}
export function remoteHarnessRefusal(title, engine, elsewhere) {
  if (!Array.isArray(elsewhere) || !elsewhere.length) return null;
  const sets = elsewhere.map((e) => `${e.step} to ${engineLabel(e.engine)}`).join(', ');
  return `${title} execution runs every step on the run's harness (${engineLabel(engine || 'claude')}), but this run sets ${sets}. Pick Local, or let those steps follow the run.`;
}
export { remoteRefusesDefault } from '../../shared/exec-env.mjs';

export const withArticle = (label) => `${/^[aeiou]/i.test(String(label)) ? 'an' : 'a'} ${label}`;
