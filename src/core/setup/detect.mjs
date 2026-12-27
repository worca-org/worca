import { detectClaude } from '../onboarding.mjs';
import { gitState } from '../git-available.mjs';
import { engineReadiness } from '../engines/readiness.mjs';
import { probeReachable, ANTHROPIC_API } from '../upstream-probe.mjs';
import { upstreamEnv } from '../proxy-credentials.mjs';
import { sidecarConfigured } from '../egress-sidecar-client.mjs';
import { loadUndici, noProxyEntries } from '../env-proxy.mjs';
import { CLAUDE_SIGNED_OUT_HINT } from '../model-test.mjs';
import { userLine } from '../settings-errors.mjs';
import { claudeCheckedWhere } from '../../shared/claude-sign-in.mjs';
import { readTeamSetupFile } from './team-file.mjs';
import { hasGh, ghHasLogin } from '../git-info.mjs';
import { homedir } from 'node:os';
import { otherSideProjects } from '../cli-check.mjs';
import { remoteModeOf } from '../remote-access.mjs';
import { sideLine } from '../../shared/cli-finding.mjs';

export const DETECT_BUDGET_MS = 2500;
export const ENGINES_BUDGET_FACTOR = 4;
export const OLLAMA_URL = 'http://127.0.0.1:11434';
const TIMEOUT = Symbol('timeout');

let directAgent;
function directFetch(url, opts = {}) {
  const undici = loadUndici();
  if (!undici) return fetch(url, opts);
  directAgent ??= new undici.Agent();
  // Why: Node's own fetch refuses an Agent of another undici major, so every direct check would fail.
  return undici.fetch(url, { ...opts, dispatcher: directAgent });
}

function proxyHostOf(raw) {
  const s = String(raw).trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
    return u.hostname ? (u.port ? `${u.hostname}:${u.port}` : u.hostname) : null;
  } catch { return null; }
}

export function defaultProbes({ sourceEnv = () => upstreamEnv(process.env), recheck = false } = {}) {
  return {
    claude: () => detectClaude({ recheck }),
    git: () => gitState({ fresh: recheck }),
    gh: async () => {
      const installed = await hasGh({ fresh: recheck });
      return { installed, signedIn: installed ? await ghHasLogin(process.env.GH_HOST || 'github.com') : false };
    },
    sourceEnv,
    processEnv: () => process.env,
    direct: () => probeReachable(ANTHROPIC_API, { timeoutMs: DETECT_BUDGET_MS - 300, fetch: directFetch }),
    engines: () => engineReadiness({ force: recheck }),
    ollama: async () => {
      try {
        const res = await directFetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(1500) });
        if (!res.ok) return null;
        const body = await res.json().catch(() => ({}));
        return { models: Array.isArray(body.models) ? body.models.length : 0 };
      } catch { return null; }
    },
    teamSetup: () => { const r = readTeamSetupFile(); return r.path ? { ...r, path: r.path.replace(homedir(), '~') } : r; },
    docker: async () => (await import('../exec-env/backends/docker.mjs')).dockerBackend.status({ env: process.env }),
    e2b: async () => e2bFacts(process.env, (await import('../exec-env/backends/e2b.mjs')).e2bInstalled),
    wsl: () => otherSideProjects({ remoteMode: remoteModeOf(process.env) }),
    vault: () => vaultFacts(),
  };
}

export async function vaultFacts({ env = process.env } = {}) {
  const { vaultOffer } = await import('../secrets/offer.mjs');
  const o = vaultOffer({ env });
  return { offer: o.offer, state: o.state, label: o.label, inFiles: o.inFiles, ...(o.settingsKeys === false ? { settingsKeys: false } : {}) };
}

export function e2bFacts(env = process.env, installed = () => false) {
  const keySet = !!String(env.E2B_API_KEY || '').trim();
  const url = String(env.E2B_API_URL || '').trim() || (env.E2B_DOMAIN ? `https://api.${env.E2B_DOMAIN}` : '');
  let server = 'E2B Cloud';
  if (url) { try { server = new URL(url).host; } catch { server = 'the E2B_API_URL server'; } }
  return { keySet, installed: !!installed(), server };
}

const row = (id, label, state, line, facts, timedOut) => ({ id, label, state, line, ...(facts ? { facts } : {}), ...(timedOut ? { timedOut: true } : {}) });

export const DETECT_CHECKS = Object.freeze([
  { id: 'claude', label: 'Claude Code', run: (p) => p.claude(), read: (c) => {
    const facts = { installed: !!c.ready, auth: c.ready ? c.auth : null };
    return !c.ready ? ['no', c.hint ? userLine(c.hint, 'Claude Code') : 'Claude Code was not found on this machine.', facts]
      : c.auth === 'signed-in' ? ['ok', 'Claude Code is installed and signed in.', facts]
        : c.auth === 'signed-out' ? (c.configDirectory
          ? ['no', `${CLAUDE_SIGNED_OUT_HINT}. ${claudeCheckedWhere(c.configDirectory)}`, { ...facts, configDirectory: c.configDirectory }]
          : ['no', CLAUDE_SIGNED_OUT_HINT, facts])
          : ['warn', "Claude Code is installed. Worca couldn't tell whether it is signed in.", facts];
  } },
  { id: 'git', label: 'Git', run: (p) => p.git(), read: (g) =>
    g.available ? ['ok', g.version ? `Git ${g.version} is installed.` : 'Git is installed.']
      : g.reason === 'probe-failed' ? ['warn', "Git didn't answer when Worca checked it."]
        : g.reason === 'forced-off' ? ['warn', 'Worca is set not to use Git here (WORCA_GIT=0).']
          : g.reason === 'not-probed' ? ['warn', "Git hasn't been checked yet."]
            : ['no', 'Git was not found on this machine.'] },
  { id: 'gh', label: 'GitHub CLI', run: (p) => p.gh(), read: (g) => {
    const facts = { installed: !!g?.installed, signedIn: !!g?.signedIn };
    return !facts.installed ? ['no', 'GitHub CLI is not installed.', facts]
      : facts.signedIn ? ['ok', 'GitHub CLI is installed and signed in.', facts]
        : ['warn', 'GitHub CLI is installed but not signed in.', facts];
  } },
  { id: 'proxyEnv', label: 'Proxy in your environment', run: (p) => (sidecarConfigured(p.processEnv ? p.processEnv() : {}) ? {} : p.sourceEnv()), read: (env) => {
    const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
    const host = raw ? proxyHostOf(raw) : null;
    const noProxy = noProxyEntries(env).join(',');
    return host ? ['ok', `Your environment sends traffic through ${host}.`, { host, noProxy }] : ['no', 'No proxy is set in your environment.'];
  } },
  { id: 'direct', label: 'Direct connection', run: (p) => p.direct(), read: (up) =>
    up ? ['ok', 'api.anthropic.com answers directly.']
      : ['no', "api.anthropic.com can't be reached directly. On a company network this usually means a proxy is needed."] },
  { id: 'harnesses', label: 'Engines', budgetFactor: ENGINES_BUDGET_FACTOR, run: (p) => p.engines(), read: (list) => {
    const ready = list.filter((e) => e.ready);
    const why = (r) => { const t = userLine(r, 'Engines'); return t.length > 160 ? `${t.slice(0, 159).trimEnd()}…` : t; };
    const facts = { engines: list.map(({ name, label, ready: r, reason, cause, broker, finding, command, inUse }) =>
      ({ name, label, ready: r, reason, line: reason ? why(reason) : r ? 'Ready.' : 'Not ready.',
        ...(cause ? { cause } : {}), ...(broker ? { broker: true } : {}), ...(finding ? { finding, ...(command ? { command } : {}), ...(typeof inUse === 'boolean' ? { inUse } : {}) } : {}) })) };
    if (!ready.length) return ['no', 'No engine is ready on this machine.', facts];
    if (ready.length === list.length) return ['ok', `All ${list.length} engines are ready.`, facts];
    return ['warn', `${ready.length} of ${list.length} engines are ready.`, facts];
  } },
  { id: 'ollama', label: 'Local Ollama', run: (p) => p.ollama(), read: (o) =>
    o ? ['ok', `Ollama is running here with ${o.models} model${o.models === 1 ? '' : 's'}.`, { models: o.models }]
      : ['no', 'No Ollama is running on port 11434.'] },
  { id: 'apiKey', label: 'Anthropic API key', run: (p) => p.processEnv(), read: (env) =>
    env.ANTHROPIC_API_KEY ? ['ok', 'ANTHROPIC_API_KEY is set in your environment.'] : ['no', 'ANTHROPIC_API_KEY is not set.'] },
  { id: 'docker', label: 'Docker', budgetFactor: 2, run: (p) => p.docker(), read: (d) =>
    d?.state === 'connected' ? ['ok', 'Docker is running here. Runs can use the Local sandbox (Docker).', { state: 'up' }]
      : d?.state === 'not-configured' ? ['no', 'Docker is not installed here (or not on Worca’s PATH).', { state: 'missing' }]
        : ['warn', 'Docker is installed but not running. Start it to use the Local sandbox (Docker).', { state: 'down' }] },
  { id: 'e2b', label: 'E2B sandbox', run: (p) => p.e2b(), read: (e) =>
    e?.keySet && e.installed ? ['ok', `An E2B key is set for ${e.server}. Runs can use the E2B sandbox.`, { configured: true, server: e.server }]
      : e?.keySet ? ['warn', 'E2B_API_KEY is set, but the e2b package is not installed with Worca.', { configured: false }]
        : ['no', 'E2B_API_KEY is not set.', { configured: false }] },
  { id: 'teamSetup', label: 'Team setup', run: (p) => p.teamSetup(), read: (t) =>
    !t?.found ? ['no', 'No team setup file was found.']
      : !t.ok ? ['warn', `The team setup in ${t.path || 'WORCA_TEAM_SETUP'} was not used: ${t.error}`, { path: t.path, field: t.field }]
        : ['ok', `Found a team setup in ${t.path}.`, { path: t.path, source: t.source, fields: Object.keys(t.doc?.fields || {}).length }] },
  { id: 'wsl', label: 'Windows and WSL', run: (p) => (p.wsl ? p.wsl() : null), read: (r) =>
    r ? ['warn', sideLine(r), { worcaIn: r.worcaIn, projects: r.projects }] : ['ok', 'Worca and your projects are on the same side.'] },
]);

export async function detectSetup({ probes = defaultProbes(), budgetMs = DETECT_BUDGET_MS, now = Date.now, platform = process.platform } = {}) {
  const t0 = now();
  const checks = await Promise.all(DETECT_CHECKS.map(async ({ id, label, run, read, budgetFactor = 1 }) => {
    let timer;
    try {
      const raw = await Promise.race([Promise.resolve().then(() => run(probes)),
        new Promise((r) => { timer = setTimeout(() => r(TIMEOUT), budgetMs * budgetFactor); timer.unref?.(); })]);
      if (raw === TIMEOUT) return row(id, label, 'warn', "Couldn't check this in time.", null, true);
      const [state, line, facts] = read(raw ?? null);
      return row(id, label, state, line, facts);
    } catch {
      return row(id, label, 'warn', "Couldn't check this.");
    } finally { clearTimeout(timer); }
  }));
  let vault = null;
  try { vault = probes.vault ? await probes.vault() : null; } catch { vault = null; }
  return { checks, ms: now() - t0, platform, ...(vault ? { vault } : {}) };
}
