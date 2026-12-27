import { spawn } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { noticeLine, sideLine } from '../shared/cli-finding.mjs';
import { engineLabel } from '../shared/engine-switch.mjs';
import { isMockEnv } from './model-env.mjs';
import { detectDeployment } from './deployment.mjs';
import { remoteModeOf } from './remote-access.mjs';
import { isSharedInstall } from './update-eligibility.mjs';
import { resolveCliCommand, cliReady } from './cli-resolve.mjs';
import { READINESS_TTL_MS, resetEngineReadiness } from './engines/ready-cache.mjs';
import { sideContext, folderSide } from './wsl-side.mjs';
import { probeTargetForModel, probeReachable, isDefaultAnthropicBase } from './upstream-probe.mjs';
import { CLI_COMMANDS } from '../shared/cli-finding.mjs';
import { composeSpawnEnv } from './engines/spawn.mjs';
import { killTree, trackChild } from './graph/script-runner.mjs';
import { redactAskText } from './ask/redact.mjs';
import { runEngineSetting, askEngineSetting } from './settings.mjs';
import { modelUses } from './model-uses.mjs';
import { CLAUDE_CLI, COPILOT_CLI, CODEX_CLI, OPENCODE_CLI, GEMINI_CLI, QWEN_CLI, GOOSE_CLI, CURSOR_CLI } from './engines/cli-specs.mjs';

const SPECS = { claude: CLAUDE_CLI, copilot: COPILOT_CLI, codex: CODEX_CLI, opencode: OPENCODE_CLI, gemini: GEMINI_CLI, qwen: QWEN_CLI, goose: GOOSE_CLI, cursor: CURSOR_CLI };
const VARIABLES = { claude: ['WORCA_CLAUDE_BIN', 'ORCH_CLAUDE_BIN'], gemini: ['WORCA_AGY_BIN', 'WORCA_GEMINI_BIN'] };
const DETAIL_MAX = 200;

const found = new Map();
const flights = new Map();

export function cliChecksApply({ env = process.env, remoteMode = remoteModeOf(env) } = {}) {
  return !isMockEnv(env) && !isSharedInstall({ deployment: detectDeployment(env, { remoteMode }), env });
}

const setVariables = (engine, env) => (VARIABLES[engine] || [SPECS[engine]?.envVar].filter(Boolean)).filter((v) => String(env?.[v] ?? '').trim());

export function cliTarget(engine, env = process.env) {
  const variable = setVariables(engine, env)[0] || null;
  const bin = variable ? String(env[variable]).trim() : (CLI_COMMANDS[engine] || engine);
  return { bin, variable, command: CLI_COMMANDS[engine] || engine };
}

export function usesOf(engine, env = process.env) {
  const names = setVariables(engine, env).slice(0, 1);
  if (engine === 'claude' && String(env?.ANTHROPIC_BASE_URL ?? '').trim() && !isDefaultAnthropicBase(env.ANTHROPIC_BASE_URL)) names.push('ANTHROPIC_BASE_URL');
  return names;
}

const hasPathPart = (bin) => bin.startsWith('~') || bin.includes('/') || bin.includes('\\');

const enterable = (cwd) => {
  try { return statSync(cwd).isDirectory() && (accessSync(cwd, constants.X_OK), true); } catch { return false; }
};

const firstLine = (file) => {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, 256, 0);
    return buf.subarray(0, n).toString('utf8').split('\n')[0].replace(/\r$/, '');
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
};

const interpreterOf = (line) => {
  const words = line.slice(2).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const first = basename(words[0].replace(/\\/g, '/'));
  if (first !== 'env') return first;
  const next = words.slice(1).find((w) => !w.startsWith('-'));
  return next ? basename(next.replace(/\\/g, '/')) : null;
};

const startedFile = (engine, err, env) => {
  const { bin } = cliTarget(engine, env);
  const named = typeof err?.path === 'string' && hasPathPart(err.path) ? err.path : null;
  if (named) return existsSync(named) ? named : null;
  if (hasPathPart(bin)) return existsSync(bin) ? bin : null;
  try { const r = cliReady(bin, SPECS[engine], { pathEnv: env?.PATH }); return r?.ready ? r.bin : null; } catch { return null; }
};

const shebangFinding = (engine, err, env) => {
  const file = startedFile(engine, err, env);
  if (!file) return null;
  const line = firstLine(file);
  if (line === null) return null;
  if (!line.startsWith('#!')) return { engine, state: 'cli', reason: 'other' };
  const program = interpreterOf(line);
  if (program === 'node' || program === 'node.exe') return { engine, state: 'cli', reason: 'node-missing', fix: 'restart' };
  return { engine, state: 'cli', reason: 'other', detail: 'the program its first line names is missing' };
};

export function findingFromSpawnError(engine, err, { env = process.env, cwd } = {}) {
  const code = String(err?.code || '');
  if ((code === 'ENOENT' || code === 'EACCES') && cwd && !enterable(cwd)) return null;
  if (code === 'ENOENT') {
    const sheBang = shebangFinding(engine, err, env);
    if (sheBang) return sheBang;
    const { bin, variable } = cliTarget(engine, env);
    if (!variable) return { engine, state: 'missing', reason: 'not-found' };
    return { engine, state: 'cli', reason: hasPathPart(bin) ? 'var-no-file' : 'var-not-on-path', variable, fix: 'restart' };
  }
  if (code === 'EACCES' || code === 'EISDIR' || code === 'EINVAL' || code === 'ENOEXEC') return { engine, state: 'cli', reason: 'not-executable' };
  if (code && !(cwd && !enterable(cwd))) return { engine, state: 'cli', reason: 'other' };
  return null;
}

const PATH_TOKEN = /(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|(?<![\w:/.@-])[\\/])(?:[\w.~@-]+[\\/])+([\w.@-]*)/g;
const PATH_TOKEN_WHOLE = /(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|(?<![\w:/.@-])[\\/])(?:[^\\/:'"\n]+[\\/])*[^\s\\/:'"]*(?: [A-Z][^\s\\/:'"]*)*/g;
const RELATIVE_PATH_TOKEN = /(?<![\w:/\\.@-])(?:[^\s\\/:'"]+[\\/])+[^\s\\/:'"]*/g;
const URL_TOKEN = /[a-z][\w+.-]*:\/\/\S+/gi;
const IPV6_TOKEN = /\[[0-9a-f:.]*:[0-9a-f:.]*\](?::\d+)?|(?<![\w:])(?=[0-9a-f:]*[0-9a-f])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?::\d+)?(?![\w:])/gi;
const HOST_PORT_TOKEN = /\b(?:localhost|(?:[a-z0-9-]+\.)+[a-z]{2,}):\d+\b/gi;
const IPV4_TOKEN = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;
const QUOTED_PATH = /(['"`])(?=[^'"`\n]*[\\/])[^'"`\n]*\1/g;

export function withCommandNames(text, env = process.env) {
  if (text == null) return null;
  const values = [];
  for (const engine of Object.keys(SPECS)) {
    for (const variable of setVariables(engine, env)) {
      const value = String(env[variable]).trim();
      if (/[\\/]/.test(value)) values.push({ value, command: CLI_COMMANDS[engine] || engine });
    }
  }
  let out = String(text);
  for (const { value, command } of values.sort((a, b) => b.value.length - a.value.length)) out = out.split(value).join(command);
  return out;
}

export function withoutConfiguredPaths(text, env = process.env, { dropPaths = false } = {}) {
  if (text == null) return null;
  let out = withCommandNames(text, env);
  out = dropPaths ? out.replace(PATH_TOKEN_WHOLE, '').replace(RELATIVE_PATH_TOKEN, '') : out.replace(PATH_TOKEN, (_m, name) => name || '');
  return out.replace(/\s+/g, ' ').trim();
}

const plainDetail = (text, env) => {
  let out = redactAskText(String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '');
  const base = String(env?.ANTHROPIC_BASE_URL ?? '').trim();
  if (base) {
    out = out.split(base).join('');
    try {
      const u = new URL(base);
      for (const h of [u.host, u.hostname]) if (h) out = out.split(h).join('');
    } catch {}
  }
  out = out.replace(URL_TOKEN, '').replace(IPV6_TOKEN, '').replace(HOST_PORT_TOKEN, '').replace(IPV4_TOKEN, '').replace(QUOTED_PATH, '');
  out = withoutConfiguredPaths(out, env, { dropPaths: true })
    .replace(/^[\s:;,.\-(\[]+|[\s:;,\-(\[]+$/g, '')
    .slice(0, DETAIL_MAX);
  return /[A-Za-z]{3,}/.test(out) ? out : null;
};

const isAbsolute = (p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');

function locateCli(bin, spec, { platform, env }) {
  if (hasPathPart(bin)) return bin;
  const r = cliReady(bin, spec, { platform, pathEnv: env?.PATH ?? '' });
  return r?.ready && r.bin && isAbsolute(r.bin) ? r.bin : null;
}

const KEEP_REASONS = new Set(['var-no-file', 'var-not-on-path', 'var-wrong-program']);

function isWslLink(path, ctx, lstat) {
  if (folderSide(path, ctx) !== 'wsl') return false;
  try { lstat(path); return true; } catch (err) { return err?.code === 'EISDIR'; }
}

async function reclassify(engine, finding, { env, platform, side, locate, exists, lstat, target, spec }) {
  const missingFile = finding?.reason === 'var-no-file';
  if (finding?.state !== 'cli' || (KEEP_REASONS.has(finding.reason) && !missingFile)) return finding;
  try {
    const ctx = await side({ platform, env });
    if (!ctx) return finding;
    if (missingFile) return isWslLink(target.bin, ctx, lstat) ? { engine, state: 'cli', reason: 'other-side', worcaIn: ctx.worcaIn } : finding;
    const where = locate(target.bin, spec, { platform, env });
    return where && folderSide(where, ctx) && exists(where) ? { engine, state: 'cli', reason: 'other-side', worcaIn: ctx.worcaIn } : finding;
  } catch { return finding; }
}

export async function startTest(engine, { side = sideContext, locate = locateCli, exists = existsSync, lstat = lstatSync, ...options } = {}) {
  const finding = await runStartTest(engine, options);
  if (finding?.state !== 'cli') return finding;
  const env = options.env ?? composeSpawnEnv({}).env;
  return reclassify(engine, finding, {
    env, platform: options.platform ?? process.platform, side, locate, exists, lstat, target: cliTarget(engine, options.env ?? process.env), spec: SPECS[engine] ?? undefined,
  });
}

async function runStartTest(engine, { env, timeoutMs = 8000, spawnImpl = spawn, platform = process.platform } = {}) {
  const target = cliTarget(engine, env ?? process.env);
  const spec = SPECS[engine] ?? undefined;
  const runEnv = env ?? composeSpawnEnv({}).env;
  const { file, args } = resolveCliCommand(target.bin, ['--version'], spec, platform === process.platform ? {} : { platform });
  return new Promise((resolve) => {
    let child;
    let out = '';
    let errText = '';
    let settled = false;
    let release = () => {};
    const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); release(); resolve(v); };
    const timer = setTimeout(() => { killTree(child); done(null); }, timeoutMs);
    try {
      child = spawnImpl(file, args, { env: runEnv, detached: platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) { done(findingFromSpawnError(engine, err, { env: runEnv })); return; }
    release = trackChild(child, platform);
    child.stdout?.on('data', (d) => { if (out.length < 4000) out += d; });
    child.stderr?.on('data', (d) => { if (errText.length < 4000) errText += d; });
    child.on('error', (err) => done(findingFromSpawnError(engine, err, { env: runEnv })));
    child.on('close', (code) => {
      if (code === 127 && /env: ['\u2018]?node['\u2019]?: No such file/.test(errText)) {
        done({ engine, state: 'cli', reason: 'node-missing', fix: 'restart' });
      } else if (code === 0) {
        if (engine === 'claude' && !/Claude Code/i.test(`${out}\n${errText}`)) {
          done(target.variable
            ? { engine, state: 'cli', reason: 'var-wrong-program', variable: target.variable, fix: 'restart' }
            : { engine, state: 'cli', reason: 'wrong-program', fix: 'restart' });
        } else done(null);
      } else {
        const detail = plainDetail(errText || out, env ?? process.env);
        done({ engine, state: 'cli', reason: 'other', ...(detail ? { detail } : {}) });
      }
    });
  });
}

export function checkCli(engine, { force = false, env, now = Date.now(), ...rest } = {}) {
  const hit = found.get(engine);
  if (flights.has(engine)) return !force && hit ? Promise.resolve(hit.finding) : flights.get(engine);
  if (!force && hit) {
    if (now - hit.at >= READINESS_TTL_MS) {
      const bg = startTest(engine, { env, ...rest }).then((f) => {
        if (JSON.stringify(f) !== JSON.stringify(hit.finding)) resetEngineReadiness();
        setCliFinding(engine, f, now);
        return f;
      }).catch(() => hit.finding).finally(() => flights.delete(engine));
      flights.set(engine, bg);
    }
    return Promise.resolve(hit.finding);
  }
  const p = startTest(engine, { env, ...rest }).then((f) => { setCliFinding(engine, f, now); return f; }).finally(() => flights.delete(engine));
  flights.set(engine, p);
  return p;
}

export function addressFinding(target) {
  if (!target || target.via !== 'ambient') return null;
  return { engine: 'claude', state: 'network', reason: 'address', variable: target.variable || 'ANTHROPIC_BASE_URL', ...(target.file ? { file: target.file } : {}) };
}

export async function checkAddress(model, { target = probeTargetForModel, probe = probeReachable } = {}) {
  try {
    const t = target(model);
    if (!t || t.via !== 'ambient') return null;
    return (await probe(t.origin)) ? null : addressFinding(t);
  } catch { return null; }
}

export function enginesInUse() {
  const names = new Set([runEngineSetting() || 'claude', askEngineSetting() || 'claude']);
  try { for (const uses of Object.values(modelUses())) for (const u of uses || []) if (u?.engine) names.add(u.engine); } catch {}
  return [...names].filter((n) => SPECS[n]);
}

export async function checkClisInUse({ env } = {}) {
  const engines = enginesInUse();
  const settled = await Promise.allSettled(engines.map((engine) => checkCli(engine, { env, force: true })));
  return engines.map((engine, i) => ({ engine, finding: settled[i].status === 'fulfilled' ? settled[i].value : null }));
}

export function cliWarnings(results) {
  return (results || [])
    .filter((r) => r?.finding && (r.finding.state === 'cli' || r.finding.state === 'missing'))
    .map((r) => noticeLine(r.finding, { label: engineLabel(r.engine), command: cliTarget(r.engine).command, surface: 'terminal' }));
}

export async function localSideContext({ env = process.env, remoteMode = remoteModeOf(env), context = sideContext } = {}) {
  if (!cliChecksApply({ env, remoteMode })) return null;
  return context({ env });
}

export async function otherSideProjects({ env = process.env, remoteMode = remoteModeOf(env), list, context } = {}) {
  try {
    const ctx = await localSideContext({ env, remoteMode, ...(context ? { context } : {}) });
    if (!ctx) return null;
    const projects = list ? await list() : await (await import('./projects.mjs')).listProjects();
    const names = (projects || []).filter((p) => folderSide(p.path, ctx)).map((p) => p.name);
    return names.length ? { worcaIn: ctx.worcaIn, projects: names } : null;
  } catch { return null; }
}

export const sideWarnings = (found) => { const line = sideLine(found); return line ? [line] : []; };
export const bootWarnings = ({ rows, side }) => [...cliWarnings(rows), ...sideWarnings(side)];

export const cliFinding = (engine) => found.get(engine)?.finding ?? null;
export const cliFindings = () => [...found].filter(([, e]) => e.finding).map(([engine, e]) => ({ engine, finding: e.finding }));
export const setCliFinding = (engine, finding, at = Date.now()) => { if (finding === undefined) found.delete(engine); else found.set(engine, { finding, at }); };
export const startBootCheck = (env) => checkClisInUse({ env });

