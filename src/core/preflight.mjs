import { spawn, spawnSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { constants as FS, existsSync, statSync, accessSync } from 'node:fs';
import { SYNC_GIT_LIMIT, gitAvailable } from './git-available.mjs';
import { writeFileAtomicSync } from './fs-atomic.mjs';
import { inRealFolderSync } from './real-folder.mjs';
import { guardedGitEnvSync } from './git-guard.mjs';
import { withNoGitPath } from './nogit-stub.mjs';
import { cmpVersions } from './preflight-node.mjs';
import { isNativeExe, resolveCliBin, GENERIC_CLI, explainUnspawnableCli, _testing as resolverTesting } from './cli-resolve.mjs';
import { findOnPath } from './actions/builtins.mjs';
import { CLAUDE_CLI, NPM_CLAUDE_EXE_SEGMENTS } from './engines/cli-specs.mjs';
import { isMockEnv } from './model-env.mjs';

const _probeChildren = new Set();
export function _stopToolProbes() { for (const child of _probeChildren) { try { child.kill('SIGKILL'); } catch {} } }

function execSafe(cmd, args, { timeout = 4000 } = {}) {
  return new Promise((resolveP) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: withNoGitPath(process.env) });
    } catch {
      resolveP(null);
      return;
    }
    _probeChildren.add(child);
    let out = '';
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      _probeChildren.delete(child);
      resolveP(val);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      done(null);
    }, timeout);

    child.stdout?.on('data', (d) => {
      out += d.toString();
    });
    // Why: An unread stderr pipe fills up: the child then blocks until the timeout and its answer is lost.
    child.stderr?.on('data', () => {});
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 ? out.trim() : null));
  });
}

function isExecutableFile(p) {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, FS.X_OK);
    return true;
  } catch {
    return false;
  }
}

function graphCliCommand(name, probe = {}) {
  try {
    const env = probe.env ?? process.env;
    const platform = probe.platform ?? process.platform;
    if (platform === 'win32') {
      const r = resolveCliBin(name, GENERIC_CLI, {
        platform,
        pathEnv: env.PATH ?? env.Path ?? '',
        ...(probe.exists && { exists: probe.exists }),
        ...(probe.readFile && { readFile: probe.readFile }),
        ...(probe.isNativeExe && { isNativeExe: probe.isNativeExe }),
      });
      if (r.source !== 'as-is') return { file: r.bin, prefixArgs: r.prefixArgs };
      const hit = findOnPath(name, { env, platform, ...(probe.exists && { exists: probe.exists }) });
      return hit && /\.(exe|com)$/i.test(hit) ? { file: hit, prefixArgs: [] } : null;
    }
    const hit = findOnPath(name, { env, platform, exists: probe.exists ?? isExecutableFile });
    return hit ? { file: hit, prefixArgs: [] } : null;
  } catch {
    return null;
  }
}

async function whichOk(name, probe = {}) {
  return graphCliCommand(name, probe) !== null;
}

async function pathExists(p) {
  try {
    await access(p, FS.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function pipxMentions(needle, probe = {}) {
  const out = await (probe.exec ?? execSafe)('pipx', ['list']);
  return !!out && out.toLowerCase().includes(needle.toLowerCase());
}

async function pipShows(pkg, probe = {}) {
  for (const pip of ['pip', 'pip3']) {
    const out = await (probe.exec ?? execSafe)(pip, ['show', pkg]);
    if (out && out.toLowerCase().includes('name:')) return true;
  }
  return false;
}

const PROBE_TTL_MS = 60_000;
const _cliProbes = new Map();
export function _resetToolProbeCache() { _cliProbes.clear(); }
function cliProbes(now = Date.now(), probe = {}) {
  const env = probe.env ?? process.env;
  const key = env.PATH ?? env.Path ?? '';
  const hit = _cliProbes.get(key);
  if (hit && now - hit.at < PROBE_TTL_MS) return hit.value;
  const value = (async () => {
    const [graphify, crg] = await Promise.all([
      (async () => (await whichOk('graphify', probe)) || (await pipxMentions('graphify', probe)) || (await pipShows('graphify', probe)) || (await pipShows('graphifyy', probe)))(),
      (async () => (await Promise.all([whichOk('code-review-graph', probe), pipxMentions('code-review-graph', probe), pipShows('code-review-graph', probe)])).some(Boolean))(),
    ]);
    return { graphify, crg };
  })().catch(() => ({ graphify: false, crg: false }));
  _cliProbes.set(key, { at: now, value });
  return value;
}

async function detectGraphify(projectDir, probe = {}) {
  if ((await cliProbes(Date.now(), probe)).graphify) return { found: true, kind: 'cli' };
  if (await pathExists(join(homedir(), '.claude', 'skills', 'graphify', 'SKILL.md'))) {
    return { found: true, kind: 'skill' };
  }
  if (await pathExists(join(projectDir, 'graphify-out'))) {
    return { found: true, kind: 'output-cached' };
  }
  return { found: false, kind: null };
}

async function detectCodeReviewGraph(projectDir, probe = {}) {
  const checks = await Promise.all([
    cliProbes(Date.now(), probe).then((p) => p.crg),
    pathExists(join(projectDir, 'code-review-graph')),
    pathExists(join(homedir(), 'code-review-graph')),
  ]);
  return checks.some(Boolean);
}

export function buildInstruction(tool, kind) {
  if (tool === 'graphify') {
    if (kind === 'skill') {
      return (
        'A code knowledge-graph SKILL named "graphify" is available. It is a ' +
        'Claude Code skill, NOT a shell command — do NOT try to run it via Bash. ' +
        'BEFORE analyzing or planning, invoke it via the `Skill` tool, e.g. ' +
        '`Skill(skill: "graphify", args: "<your question about the code>")`. ' +
        'Use its output to ground your work in real codebase structure rather ' +
        'than assumptions. A cached graph may already exist at ' +
        'graphify-out/ — consult it if present.'
      );
    }
    if (kind === 'output-cached') {
      return (
        'A graphify knowledge graph has ALREADY been built for this project at ' +
        'graphify-out/. No graphify binary or Skill was detected, so ' +
        'do NOT try to invoke or rebuild it — just READ the cached output. BEFORE ' +
        'analyzing or planning, read graphify-out/GRAPH_REPORT.md for the overview, ' +
        'then open graphify-out/graph.json to trace specific symbols and their ' +
        'edges, so your understanding is grounded in real structure rather than ' +
        'assumptions.'
      );
    }
    return (
      'A code knowledge-graph CLI named "graphify" is available on PATH, and a ' +
      'graph has ALREADY been built at graphify-out/ (do NOT rebuild). ' +
      'BEFORE analyzing or planning, ground yourself in the real codebase: first ' +
      'read graphify-out/GRAPH_REPORT.md for the overview, then query the graph ' +
      'via Bash. Query ONE concept at a time — a single symbol or term, NOT a ' +
      'natural-language phrase (phrases match almost nothing and return noise). ' +
      'Useful commands:\n' +
      '  graphify query "<concept>"    # BFS neighborhood of one term, e.g. "effort"\n' +
      '  graphify explain "<symbol>"   # one node plus its direct connections\n' +
      '  graphify path "<A>" "<B>"     # how two symbols are connected\n' +
      'Run several single-concept queries rather than one long one. Use ' +
      'Glob/Grep/Read only for what the graph cannot answer.'
    );
  }
  if (tool === 'code-review-graph') {
    return (
      'A code-analysis CLI named "code-review-graph" is available in this ' +
      'environment. Run it via Bash to build a graph of the codebase and inform ' +
      'your analysis, planning, and review with its output rather than relying ' +
      'on assumptions about code structure.'
    );
  }
  return '';
}

export function worktreeGraphInstruction() {
  return (
    'A code knowledge-graph CLI named "graphify" is available, and a graph of this ' +
    'worktree, built at the start of this run, is at graphify-out/ (relative to your ' +
    'working directory). It does not show changes made since; run ' +
    '`graphify update .` first if you need them. ' +
    'It is an AST-only structural graph (symbols, files, and their ' +
    'structural relationships) with NO semantic/inferred edges. BEFORE analyzing ' +
    'or planning, ground yourself in the real code: first read ' +
    'graphify-out/GRAPH_REPORT.md for the overview, then query the graph via Bash. ' +
    'Query ONE concept at a time — a single symbol or term, NOT a natural-language ' +
    'phrase (phrases match almost nothing and return noise). Useful commands:\n' +
    '  graphify query "<concept>"    # BFS neighborhood of one term\n' +
    '  graphify explain "<symbol>"   # one node plus its direct connections\n' +
    '  graphify path "<A>" "<B>"     # how two symbols are connected\n' +
    'Run several single-concept queries. Use Glob/Grep/Read for anything the ' +
    'graph cannot answer.'
  );
}

export function runGraphifyUpdate({ dir, cwd, timeoutMs = 120000, signal, probe } = {}) {
  try {
    if (!existsSync(dir)) throw new Error('no dir');
    const tracked = gitAvailable() ? spawnSync('git', ['ls-files', '--', 'graphify-out'], { ...SYNC_GIT_LIMIT, cwd: dir, encoding: 'utf8', env: guardedGitEnvSync(dir) }) : null;
    if (tracked && tracked.status === null) return Promise.resolve({ ok: false, code: -1, timedOut: false, stderr: 'git gave no answer, so worca cannot tell whether the repository keeps its graphify-out/' });
    if (!(tracked && tracked.status === 0 && tracked.stdout.trim())) {
      inRealFolderSync(dir, join(dir, 'graphify-out'), (at) => writeFileAtomicSync(at('.gitignore'), '*\n'));
    }
  } catch {}
  const cmd = graphCliCommand('graphify', probe ?? {});
  if (!cmd) return Promise.resolve({ ok: false, code: -1, timedOut: false, stderr: 'graphify was not found on PATH' });
  return new Promise((resolveP) => {
    let child;
    try {
      child = (probe?.spawn ?? spawn)(cmd.file, [...cmd.prefixArgs, 'update', dir], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolveP({ ok: false, code: -1, timedOut: false, stderr: err.message });
      return;
    }
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolveP(val);
    };
    const kill = () => {
      try {
        child.kill('SIGKILL');
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
      done({ ok: false, code: -1, timedOut: true, stderr: 'graphify update timed out' });
    }, timeoutMs);
    // Why: Resolve on 'close', not on the abort: the caller then deletes the folder graphify still writes in.
    const onAbort = () => kill();
    if (signal?.aborted) kill(); else signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => done({ ok: false, code: -1, timedOut, stderr: stderr || err.message }));
    child.on('close', (code) => done({ ok: code === 0, code: code ?? -1, timedOut, stderr }));
  });
}

export async function detectTools(projectDir, probe = {}) {
  const dir = projectDir || process.cwd();
  let graphifyInfo = { found: false, kind: null };
  let codeReviewGraph = false;
  try {
    [graphifyInfo, codeReviewGraph] = await Promise.all([
      detectGraphify(dir, probe),
      detectCodeReviewGraph(dir, probe),
    ]);
  } catch {
    graphifyInfo = { found: false, kind: null };
    codeReviewGraph = false;
  }
  const tool = graphifyInfo.found ? 'graphify' : codeReviewGraph ? 'code-review-graph' : null;
  const kind = tool === 'graphify' ? graphifyInfo.kind : tool === 'code-review-graph' ? 'cli' : null;
  return {
    graphify: graphifyInfo.found,
    codeReviewGraph,
    tool,
    kind,
    instruction: buildInstruction(tool, kind),
  };
}

export async function detectToolsPerProject(projectDirs) {
  const dirs = Array.isArray(projectDirs) ? projectDirs : [];
  const infos = await Promise.all(dirs.map((dir) => detectTools(dir)));
  const map = new Map();
  dirs.forEach((dir, i) => map.set(dir, infos[i]));
  return map;
}

export { NPM_CLAUDE_EXE_SEGMENTS, isNativeExe };

export const _testing = {
  set(o) { resolverTesting.set(o); },
  reset() { resolverTesting.reset(); },
};

export function resolveClaudeBin(bin = 'claude', opts = {}) {
  const { bin: out, source, note } = resolveCliBin(bin, CLAUDE_CLI, opts);
  return { bin: out, source, note };
}

export function explainUnspawnableClaude(bin = 'claude', o = {}) {
  return explainUnspawnableCli(bin || 'claude', CLAUDE_CLI, o);
}

export const CLAUDE_THINKING_DISPLAY_MIN = '2.1.142';

export const CLAUDE_SUBAGENT_PROMPT_FILE_MIN = '2.1.281';

export async function probeClaudeCapabilities(bin = 'claude') {
  const name = bin && String(bin).trim() ? String(bin).trim() : 'claude';
  const exe = resolveClaudeBin(name).bin;
  const help = await execSafe(exe, ['--help'], { timeout: 8000 });
  const raw = await execSafe(exe, ['--version'], { timeout: 8000 });
  const version = raw ? (/(\d+\.\d+\.\d+)/.exec(raw)?.[1] ?? raw.split(/\s+/)[0] ?? null) : null;
  return { mcpConfig: !!help && help.includes('--mcp-config'), pluginDir: !!help && help.includes('--plugin-dir'), version,
    forwardSubagentText: !!help && help.includes('--forward-subagent-text'),
    agentsFile: !!version && cmpVersions(version, '2.1.281') >= 0,
    // Why: claude --help does not list this flag and an older one refuses it, so only the version can tell.
    thinkingDisplay: !!version && cmpVersions(version, CLAUDE_THINKING_DISPLAY_MIN) >= 0,
    subagentPromptFile: !!version && cmpVersions(version, CLAUDE_SUBAGENT_PROMPT_FILE_MIN) >= 0 };
}

export const CLAUDE_AUTH_ENV_KEYS = Object.freeze([
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN',
]);
export const CLAUDE_AUTH_ENV_FLAGS = Object.freeze([
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
]);

const flagOn = (v) => !!v && v !== '0' && String(v).toLowerCase() !== 'false';

export function claudeAuthFromEnv(env = process.env) {
  for (const k of CLAUDE_AUTH_ENV_KEYS) if (typeof env[k] === 'string' && env[k].trim()) return k;
  for (const k of CLAUDE_AUTH_ENV_FLAGS) if (flagOn(env[k])) return k;
  return null;
}

export function parseClaudeAuthStatus(text) {
  const s = String(text || '').trim();
  if (!s) return 'unknown';
  const json = /\{[\s\S]*\}/.exec(s);
  if (json) {
    try {
      const o = JSON.parse(json[0]);
      if (o && typeof o.loggedIn === 'boolean') return o.loggedIn ? 'signed-in' : 'signed-out';
    } catch {}
  }
  if (/\bnot (logged|signed) in\b|\blogged out\b|\bsigned out\b/i.test(s)) return 'signed-out';
  if (/\b(logged|signed) in\b/i.test(s)) return 'signed-in';
  return 'unknown';
}

export function parseClaudeAuthConfigDir(text) {
  const json = /\{[\s\S]*\}/.exec(String(text || ''));
  if (!json) return null;
  try {
    const dir = JSON.parse(json[0])?.configDirectory;
    return typeof dir === 'string' && dir.trim() ? dir.trim() : null;
  } catch { return null; }
}

function execAnyExit(cmd, args, { timeout = 8000 } = {}) {
  return new Promise((resolveP) => {
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: withNoGitPath(process.env) }); }
    catch { resolveP(null); return; }
    let out = '';
    let settled = false;
    const done = (val) => { if (settled) return; settled = true; clearTimeout(timer); resolveP(val); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} done(null); }, timeout);
    child.stdout?.on('data', (d) => { out += d.toString(); });
    child.stderr?.on('data', (d) => { out += d.toString(); });
    child.on('error', () => done(null));
    child.on('close', (code) => done({ code, out }));
  });
}

export const CLAUDE_SIGNED_OUT_CODE = 'claude-signed-out';
export const CLAUDE_SIGNED_OUT_MESSAGE = "Claude Code isn't signed in. Run `claude` in a terminal and type /login, then try again.";

export function isClaudeSignedOutError(message) {
  return /\bnot logged in\b|please run \/login/i.test(String(message || ''));
}

export const CLAUDE_AUTH_TTL_MS = 60_000;
const _authCache = new Map();

export function clearClaudeAuthCache() { _authCache.clear(); }

export async function probeClaudeAuth({
  bin = 'claude', env = process.env, mock, force = false, now = Date.now, run = execAnyExit,
} = {}) {
  const isMock = mock ?? isMockEnv(env);
  if (isMock) return { state: 'unknown', source: 'mock', detail: null };
  if (typeof env.WORCA_BROKER_URL === 'string' && env.WORCA_BROKER_URL.trim()) return { state: 'signed-in', source: 'broker', detail: 'broker' };
  const envKey = claudeAuthFromEnv(env);
  if (envKey) return { state: 'signed-in', source: 'env', detail: envKey };
  const name = bin && String(bin).trim() ? String(bin).trim() : 'claude';
  const exe = resolveClaudeBin(name).bin;
  const hit = _authCache.get(exe);
  if (!force && hit && now() - hit.at < CLAUDE_AUTH_TTL_MS) return hit.promise;
  const promise = Promise.resolve()
    .then(() => run(exe, ['auth', 'status']))
    .then((r) => ({ state: r ? parseClaudeAuthStatus(r.out) : 'unknown', source: 'cli', detail: null, configDirectory: r ? parseClaudeAuthConfigDir(r.out) : null }))
    .catch(() => ({ state: 'unknown', source: 'cli', detail: null, configDirectory: null }));
  _authCache.set(exe, { at: now(), promise });
  return promise;
}
