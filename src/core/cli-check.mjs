import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { noticeLine } from '../shared/cli-finding.mjs';
import { engineLabel } from '../shared/engine-switch.mjs';
import { isMockEnv } from './model-env.mjs';
import { detectDeployment } from './deployment.mjs';
import { isSharedInstall } from './update-eligibility.mjs';
import { resolveCliCommand } from './cli-resolve.mjs';
import { probeTargetForModel, probeReachable } from './upstream-probe.mjs';
import { CLI_COMMANDS } from '../shared/cli-finding.mjs';
import { composeSpawnEnv } from './engines/spawn.mjs';
import { killTree } from './graph/script-runner.mjs';
import { redactAskText } from './ask/redact.mjs';
import { runEngineSetting, askEngineSetting } from './settings.mjs';
import { modelUses } from './model-uses.mjs';
import { CLAUDE_CLI, COPILOT_CLI, CODEX_CLI, OPENCODE_CLI, GEMINI_CLI, QWEN_CLI, GOOSE_CLI, CURSOR_CLI } from './engines/cli-specs.mjs';

const SPECS = { claude: CLAUDE_CLI, copilot: COPILOT_CLI, codex: CODEX_CLI, opencode: OPENCODE_CLI, gemini: GEMINI_CLI, qwen: QWEN_CLI, goose: GOOSE_CLI, cursor: CURSOR_CLI };
const VARIABLES = { claude: ['WORCA_CLAUDE_BIN', 'ORCH_CLAUDE_BIN'], gemini: ['WORCA_AGY_BIN', 'WORCA_GEMINI_BIN'] };
const DETAIL_MAX = 200;

const found = new Map();
const flights = new Map();
let boot = null;

export function cliChecksApply({ env = process.env, remoteMode = false } = {}) {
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
  if (engine === 'claude' && String(env?.ANTHROPIC_BASE_URL ?? '').trim()) names.push('ANTHROPIC_BASE_URL');
  return names;
}

const hasPathPart = (bin) => bin.startsWith('~') || bin.includes('/') || bin.includes('\\');

export function findingFromSpawnError(engine, err, { env = process.env, cwd } = {}) {
  const code = String(err?.code || '');
  if (code === 'ENOENT') {
    if (cwd && !existsSync(cwd)) return null;
    const { bin, variable } = cliTarget(engine, env);
    if (!variable) return { engine, state: 'missing', reason: 'not-found' };
    return { engine, state: 'cli', reason: hasPathPart(bin) ? 'var-no-file' : 'var-not-on-path', variable, fix: 'restart' };
  }
  if (code === 'EACCES' || code === 'EISDIR' || code === 'EINVAL') return { engine, state: 'cli', reason: 'not-executable' };
  return null;
}

const PATH_TOKEN = /(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|(?<![\w:/.@-])[\\/])(?:[\w.~@-]+[\\/])+([\w.@-]*)/g;

export function withoutConfiguredPaths(text, env = process.env) {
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
  return out.replace(PATH_TOKEN, (_m, name) => name || '').replace(/\s+/g, ' ').trim();
}

const plainDetail = (text, env) => {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return withoutConfiguredPaths(redactAskText(line), env).slice(0, DETAIL_MAX);
};

export async function startTest(engine, { env, timeoutMs = 8000, spawnImpl = spawn, platform = process.platform } = {}) {
  const target = cliTarget(engine, env ?? process.env);
  const spec = SPECS[engine] ?? undefined;
  const runEnv = env ?? composeSpawnEnv({}).env;
  const { file, args } = resolveCliCommand(target.bin, ['--version'], spec, platform === process.platform ? {} : { platform });
  return new Promise((resolve) => {
    let child;
    let out = '';
    let errText = '';
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => { killTree(child); done(null); }, timeoutMs);
    try {
      child = spawnImpl(file, args, { env: runEnv, detached: platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) { done(findingFromSpawnError(engine, err, { env: runEnv })); return; }
    child.stdout?.on('data', (d) => { if (out.length < 4000) out += d; });
    child.stderr?.on('data', (d) => { if (errText.length < 4000) errText += d; });
    child.on('error', (err) => done(findingFromSpawnError(engine, err, { env: runEnv })));
    child.on('close', (code) => {
      if (code === 127 && /env: '?node'?: No such file/.test(errText)) {
        done({ engine, state: 'cli', reason: 'node-missing', fix: 'restart' });
      } else if (code === 0) {
        if (engine === 'claude' && !/Claude Code/i.test(`${out}\n${errText}`)) {
          done(target.variable
            ? { engine, state: 'cli', reason: 'var-wrong-program', variable: target.variable, fix: 'restart' }
            : { engine, state: 'cli', reason: 'wrong-program', fix: 'restart' });
        } else done(null);
      } else done({ engine, state: 'cli', reason: 'other', detail: plainDetail(errText || out, env ?? process.env) });
    });
  });
}

export function checkCli(engine, { force = false, env, ...rest } = {}) {
  if (flights.has(engine)) return flights.get(engine);
  if (!force && found.has(engine)) return Promise.resolve(found.get(engine));
  const p = startTest(engine, { env, ...rest }).then((f) => { found.set(engine, f); return f; }).finally(() => flights.delete(engine));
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

export const cliFinding = (engine) => found.get(engine) ?? null;
export const cliFindings = () => [...found].filter(([, f]) => f).map(([engine, finding]) => ({ engine, finding }));
export const setCliFinding = (engine, finding) => { if (finding === undefined) found.delete(engine); else found.set(engine, finding); };
export const inFlightCheck = () => boot;
export const startBootCheck = (env) => { boot = checkClisInUse({ env }).finally(() => { boot = null; }); return boot; };

