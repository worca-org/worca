import { spawn, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { basename, delimiter, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockEnabled, buildSpawnEnv } from '../claude-runner.mjs';
import { pathInside } from '../fs-scope.mjs';
import { scrubbedEnv } from '../plugin-shim.mjs';
import { normalizeReview } from '../protocol.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { abortError } from '../async-util.mjs';
import { inRealFolder } from '../real-folder.mjs';
import { readRegularText } from '../regular-file.mjs';
import { readVerdict, missingVerdictWarning } from './exec-io.mjs';
import { AWAIT_PORT, PARAMS_PORT } from '../../shared/graph/constants.mjs';
import { DEFAULT_EXIT_CODES, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, SCRIPT_RUNTIMES, pythonMissingSentence, overlayWiredParams } from '../../shared/graph/script-meta.mjs';
import { probePython } from './python-probe.mjs';
import { stripHostCredentials } from '../host-credentials.mjs';
import { withoutProxyLogin } from '../env-proxy.mjs';
import { agentSpawn, killAgentGroupSync } from '../agent-user.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { currentOwner } from '../billing.mjs';
import { gitAvailable } from '../git-available.mjs';
import { readinessForRun, workspaceMapForRun, cardAOf } from '../repo-readiness/run-view.mjs';
import { readStepQuestions } from '../runs/run-record.mjs';
import { projectKey as storeProjectKey } from '../store.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { readinessIgnore } from '../settings.mjs';
import { withNoGitPath } from '../nogit-stub.mjs';
import { onExit } from '../on-exit.mjs';
import { withTryGuardEnv } from '../workflow-tests/try-guard-env.mjs';
import { redactHead, redactLastLines } from '../ask/redact.mjs';

const CHILD_PATH = fileURLToPath(new URL('./script-child.mjs', import.meta.url));
const PY_HARNESS_PATH = fileURLToPath(new URL('./worca_script.py', import.meta.url));
// Why: A Windows console defaults to cp1252, which corrupts the result frame.
const PY_ENV = Object.freeze({ PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' });
const AWAIT_ID = AWAIT_PORT.id;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const BUILTIN_SCRIPT_PACKAGES = Object.freeze(['yaml', 'smol-toml', 'gsap',
  'htmlparser2', 'domelementtype', 'domhandler', 'domutils', 'dom-serializer', 'entities']);
function packageDir(name) {
  const p = fileURLToPath(import.meta.resolve(name));
  const marker = `${sep}node_modules${sep}${name}${sep}`;
  return p.slice(0, p.lastIndexOf(marker) + marker.length - 1);
}
export function scriptUploadRoots(file) {
  const builtin = join(REPO_ROOT, 'scripts');
  if (pathInside(builtin, file, { strict: true })) {
    return [builtin, join(REPO_ROOT, 'src'), join(REPO_ROOT, 'ui', 'public', 'c4'), join(REPO_ROOT, 'ui', 'public', 'fonts'),
      join(REPO_ROOT, 'assets', 'promo-kit'), ...BUILTIN_SCRIPT_PACKAGES.map(packageDir)];
  }
  const i = file.lastIndexOf(`${sep}current${sep}scripts${sep}`);
  if (i >= 0) return [file.slice(0, i + `${sep}current`.length)];
  return [dirname(file)];
}
const STRIPPED_ENV = new Set(['WORCA_HOME', 'WORCA_RUN_ROOT', 'WORCA_HOST_PID']);
export const CAPTURE_HEAD = 256 * 1024;
export const CAPTURE_TAIL = 768 * 1024;
export const MAX_LINE = 64 * 1024;
export const STREAM_MAX = 4 * 1024 * 1024;
export const FRAME_MAX = 8 * 1024 * 1024;
const SUMMARY_MAX = 2048;
const VALUE_INLINE_MAX = 64 * 1024;
const TAIL_LINES = 20;

function scriptError(message, extra = {}) {
  return Object.assign(new Error(message), { errorClass: null, ...extra });
}
const lastLines = (text, n) => redactLastLines(String(text || '').trimEnd(), n).join('\n');
const secs = (ms) => (Math.round((ms || 0) / 100) / 10).toFixed(1);
const upperSnake = (id) => String(id).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

// Why: Execution ids hold colons, which a Windows file name cannot, so the name is built from the parts.
export function envelopeAuditPath(ctx) {
  const slice = ctx.slice?.id ? `-${ctx.slice.id}` : '';
  return join(ctx.pipelineDir, 'scripts', `${ctx.node.id}-c${ctx.ordinal ?? 1}${slice}.envelope.json`);
}

export function workspaceEnvelope(ws) {
  if (!ws || typeof ws !== 'object' || !Array.isArray(ws.projects)) return null;
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const members = ws.projects
    .filter((p) => p && str(p.projectKey))
    .map((p) => ({ key: p.projectKey, name: str(p.projectName) || p.projectKey, dir: str(p.worktreeDir), projectDir: str(p.projectDir),
      ...(p.workMode === 'folder' ? { workMode: 'folder' } : {}) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const overrides = ws.overrides && typeof ws.overrides === 'object' ? ws.overrides : null;
  return { id: str(ws.workspaceId), name: str(ws.workspaceName), members, ...(overrides ? { overrides } : {}) };
}

export function buildEnvelope(ctx) {
  const { node, ordinal = 1 } = ctx;
  const ports = ctx.ports || {};
  const bindings = ctx.bindings || {};
  const outputs = ctx.outputs || {};
  const script = ctx.script || {};
  const fresh = new Set(Array.isArray(ctx.trigger?.freshPorts) ? ctx.trigger.freshPorts : Object.keys(bindings));
  const inputs = {};
  for (const p of ports.inputs || []) {
    if (!p || p.id === AWAIT_ID || p.synthetic) continue;
    if (script.paramsPort && p.id === PARAMS_PORT.id) continue;
    const token = bindings[p.id];
    if (!token) continue;
    inputs[p.id] = { type: p.type, path: p.type === 'void' ? null : (token.path ?? null), fresh: fresh.has(p.id) };
  }
  const outs = {};
  for (const p of ports.outputs || []) {
    if (!p) continue;
    outs[p.id] = { type: p.type, path: p.type === 'void' ? null : (outputs[p.id]?.path ?? null) };
  }
  const repos = ctx.workspace && Array.isArray(ctx.repos) && ctx.repos.length
    ? ctx.repos.map((r) => ({ key: r.projectKey, dir: r.dir, ...(r.checkpointRef ? { checkpointRef: r.checkpointRef } : {}),
      ...(r.workMode === 'folder' ? { workMode: 'folder', changesPatch: r.changesPatch ?? null } : {}) }))
    : null;
  return {
    apiVersion: 1,
    node: { id: node.id, key: node.key, displayName: script.meta?.displayName || node.key },
    execution: { id: ctx.executionId, ordinal },
    inputs,
    outputs: outs,
    verdictPath: ctx.verdict?.path ?? null,
    params: script.params || {},
    ...(script.meta?.readiness === true ? { readiness: ctx.readiness ?? null } : {}),
    wiredParams: Array.isArray(ctx.wiredParams) ? ctx.wiredParams : [],
    ctx: {
      cwd: ctx.projectDir,
      pipelineDir: ctx.pipelineDir,
      projectDir: ctx.runCtx?.projectDir ?? ctx.projectDir,
      runRoot: ctx.runRoot ?? null,
      repos,
      workspace: workspaceEnvelope(ctx.workspace),
      checkpointRef: ctx.checkpointRef ?? null,
      ...(ctx.workMode && ctx.workMode !== 'git' ? { workMode: ctx.workMode } : {}),
      baseName: ctx.runCtx?.baseName ?? null,
      runId: ctx.pipelineId ?? null,
      platform: ctx.execEnv?.remote ? 'linux' : process.platform,
      execEnv: ctx.execEnv?.remote ? ctx.execEnv.kind : null,
      mock: Boolean(mockEnabled(ctx.claudeOpts)),
      bench: Boolean(ctx.bench),
      writesOutputs: true,
      ...(ctx.claudeOpts?.confineReads === true ? { confineReads: true } : {}),
      ...(ctx.testConnectors === 'pretend' || ctx.testConnectors === 'real'
        ? { test: { connectors: ctx.testConnectors, ...(ctx.tryGuard ? { guard: ctx.tryGuard } : {}) } }
        : ctx.bench && ctx.tryGuard ? { test: { guard: ctx.tryGuard } } : {}),
    },
  };
}

async function readinessViewFor(ctx) {
  let cardA = { by: null };
  try { if (ctx.pipelineId) cardA = cardAOf(readStepQuestions(ctx.pipelineId)); } catch {}
  const projectDir = ctx.runCtx?.projectDir ?? ctx.projectDir;
  const excludesOf = (key) => {
    const map = ctx.commitExcludes;
    if (!map || typeof map !== 'object') return undefined;
    const list = Object.hasOwn(map, key) ? map[key] : (Object.keys(map).length === 1 ? Object.values(map)[0] : undefined);
    return Array.isArray(list) ? list : undefined;
  };
  const one = async ({ dir, key, dirOfProject, folder }) => {
    const pdir = dirOfProject || projectDir;
    const runEngine = resolveRunEngine({ projectDir: pdir, projectKey: key }).engine || 'claude';
    return readinessForRun({ dir, projectKey: key, projectDir: pdir, runEngine, folder, exclude: excludesOf(key),
      ignore: readinessIgnore({ projectDir: pdir, projectKey: key }) });
  };
  const memberDirs = new Map((workspaceEnvelope(ctx.workspace)?.members || []).map((m) => [m.key, m.projectDir]));
  try {
    const noGit = (m) => m === 'folder' || m === 'none';
    if (ctx.workspace && Array.isArray(ctx.repos) && ctx.repos.length) {
      const members = {};
      for (const r of ctx.repos) {
        if (!r?.projectKey || !r.dir) continue;
        members[r.projectKey] = await one({ dir: r.dir, key: r.projectKey, dirOfProject: memberDirs.get(r.projectKey) || r.projectDir, folder: noGit(r.workMode) });
      }
      let workspaceMap = null;
      try { workspaceMap = await workspaceMapForRun(workspaceEnvelope(ctx.workspace)?.id, { pipelineDir: ctx.pipelineDir }); } catch {}
      return { members, workspaceMap, cardA };
    }
    return { ...(await one({ dir: ctx.projectDir, key: storeProjectKey(projectDir), folder: noGit(ctx.workMode) })), cardA };
  } catch (err) {
    return { engines: [], labels: {}, sources: {}, limits: null, judged: [], report: null, cardA, error: String(err?.message || err) };
  }
}

export function envForShell(envelope, baseEnv = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(baseEnv || {})) if (!STRIPPED_ENV.has(k) && v !== undefined) env[k] = v;
  for (const [id, p] of Object.entries(envelope.inputs || {})) env[`WORCA_IN_${upperSnake(id)}`] = p.path || '';
  for (const [id, p] of Object.entries(envelope.outputs || {})) if (p.path) env[`WORCA_OUT_${upperSnake(id)}`] = p.path;
  if (envelope.verdictPath) env.WORCA_VERDICT = envelope.verdictPath;
  for (const [id, v] of Object.entries(envelope.params || {})) {
    env[`WORCA_PARAM_${upperSnake(id)}`] = typeof v === 'boolean' ? String(v) : (v == null ? '' : String(v));
  }
  const c = envelope.ctx || {};
  env.WORCA_CWD = c.cwd || '';
  env.WORCA_PIPELINE_DIR = c.pipelineDir || '';
  env.WORCA_PROJECT_DIR = c.projectDir || '';
  env.WORCA_RUN_ROOT = c.runRoot || '';
  env.WORCA_CHECKPOINT_REF = c.checkpointRef || '';
  env.WORCA_CYCLE = String(envelope.execution?.ordinal ?? 1);
  env.WORCA_RUN_ID = c.runId || '';
  env.WORCA_PLATFORM = c.platform || process.platform;
  if (c.execEnv) env.WORCA_EXEC_ENV = c.execEnv; else delete env.WORCA_EXEC_ENV;
  env.WORCA_MOCK = c.mock ? '1' : '0';
  env.WORCA_GIT = gitAvailable() ? '1' : '0';
  if (c.workMode === 'none' && c.cwd) env.GIT_CEILING_DIRECTORIES = [dirname(c.cwd), env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(delimiter);
  if (c.bench) env.WORCA_BENCH = '1'; else delete env.WORCA_BENCH;
  if (c.confineReads === true) env.WORCA_CONFINE_READS = '1'; else delete env.WORCA_CONFINE_READS;
  if (c.writesOutputs === true) env.WORCA_WRITES_OUTPUTS = '1'; else delete env.WORCA_WRITES_OUTPUTS;
  if (c.test && (c.test.connectors === 'pretend' || c.test.connectors === 'real')) {
    env.WORCA_TEST = '1';
    env.WORCA_TEST_CONNECTORS = c.test.connectors;
  } else { delete env.WORCA_TEST; delete env.WORCA_TEST_CONNECTORS; }
  return c.test && c.test.guard ? withTryGuardEnv(env, c.test.guard) : env;
}

export function scriptBaseEnv(claudeOpts, platform = process.platform) {
  const scrubbed = buildSpawnEnv(claudeOpts?.envScrub, claudeOpts?.envAllowlist);
  return withNoGitPath(withoutProxyLogin(stripHostCredentials(scrubbed ? { ...scrubbedEnv(platform), ...scrubbed } : process.env)), { platform });
}

export function parseFrame(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, reason: 'no result frame' };
  let frame;
  try { frame = JSON.parse(raw); } catch { return { ok: false, reason: 'stdout is not JSON' }; }
  if (!frame || typeof frame !== 'object' || typeof frame.ok !== 'boolean') return { ok: false, reason: 'frame has no ok field' };
  return { ok: true, frame };
}

export function shellReport({ displayName, ordinal, command, exitCode, signal = null, timedOut = false, durationMs, platform, capture }) {
  const status = timedOut ? 'timed out' : signal ? `killed by ${signal}` : `Exit code: ${exitCode}`;
  const body = String(capture || '').replace(/\r\n/g, '\n');
  const fenced = body && !body.endsWith('\n') ? `${body}\n` : body;
  return `# ${displayName}: cycle ${ordinal}\n\nCommand: \`${command}\`\n${status} · ${secs(durationMs)} s · ${platform}\n\n\`\`\`text\n${fenced}\`\`\`\n`;
}

export function createCapture() {
  let head = '';
  let tail = '';
  let omitted = 0;
  return {
    push(chunk) {
      let rest = String(chunk);
      if (head.length < CAPTURE_HEAD) {
        const take = rest.slice(0, CAPTURE_HEAD - head.length);
        head += take;
        rest = rest.slice(take.length);
        if (!rest) return;
      }
      tail += rest;
      if (tail.length > CAPTURE_TAIL) {
        omitted += tail.length - CAPTURE_TAIL;
        tail = tail.slice(tail.length - CAPTURE_TAIL);
      }
    },
    text() {
      return omitted ? `${head}\n… ${omitted} bytes omitted …\n${tail}` : head + tail;
    },
  };
}

export async function materializeOutputs(ports, outputs, frame, key) {
  const tokens = {};
  for (const port of ports?.outputs || []) {
    if (!port) continue;
    if (port.type === 'void') { tokens[port.id] = {}; continue; }
    const path = outputs[port.id]?.path;
    if (!path) { tokens[port.id] = {}; continue; }
    if (!existsSync(path)) {
      const given = frame?.outputs?.[port.id];
      if (!given || given.value === undefined) throw scriptError(`script "${key}": output "${port.id}" was not written`);
      let text;
      if (port.type === 'json') text = JSON.stringify(given.value, null, 2) + '\n';
      else if (typeof given.value === 'string') text = given.value;
      else throw scriptError(`script "${key}": output "${port.id}" value must be a string for an md port`);
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(path, text);
    }
    const token = { path };
    if (port.type === 'json' && statSync(path).size <= VALUE_INLINE_MAX) {
      try { token.value = JSON.parse(await readRegularText(path)); } catch {}
    }
    tokens[port.id] = token;
  }
  return tokens;
}

export function killTree(child, platform = process.platform) {
  if (!child || typeof child.pid !== 'number') return;
  if (platform === 'win32') {
    // Why: After the root has exited Windows may reuse its pid: taskkill would hit another process.
    if (child.exitCode === null && child.signalCode === null) {
      try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
      try { child.kill('SIGKILL'); } catch {}
    }
    return;
  }
  const agent = agentOf.get(child);
  const alive = child.exitCode === null && child.signalCode === null;
  try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
  // Why: Our SIGKILL cannot reach the agent user's processes; after sudo exits its pid may be reused.
  if (agent && alive) killAgentGroupSync(child.pid, agent);
}

const agentOf = new WeakMap();

const KILL_GRACE_MS = 2000;

const live = new Map();
onExit(() => { for (const [child, platform] of live) killTree(child, platform); });

export function trackChild(child, platform = process.platform) {
  live.set(child, platform);
  return () => { live.delete(child); };
}

export function spawnScript({ file, args, cwd, env, stdin = null, timeoutMs, signal, onLine, stdoutMode, platform = process.platform, execEnv = null }) {
  const remote = execEnv?.remote ? execEnv : null;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    // Why: Scripts run code the agents wrote: as the server's own user it could read Worca's secrets.
    const agent = platform !== 'win32' && !remote ? agentIdentityFor(currentOwner()) : null;
    let spawnFile = file;
    let spawnArgs = args;
    let spawnEnv = env;
    if (agent) {
      try { ({ file: spawnFile, args: spawnArgs, env: spawnEnv } = agentSpawn(file, args, env || process.env, agent)); }
      catch (err) { reject(err); return; }
    }
    const child = remote
      ? remote.spawn(file, args, { cwd, env, stdin })
      : spawn(spawnFile, spawnArgs, {
        cwd,
        env: spawnEnv,
        detached: platform !== 'win32',
        windowsHide: true,
        // Why: Verbatim for cmd.exe only: it would break a node or python path that has a space.
        windowsVerbatimArguments: platform === 'win32' && stdoutMode === 'capture',
        stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    if (!remote) live.set(child, platform);
    if (agent) agentOf.set(child, agent);
    const capture = createCapture();
    const partial = { out: '', err: '' };
    let frameOut = '';
    let frameOverflow = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let streamed = 0;
    let streamCut = false;
    const line = (text) => {
      if (streamCut || !text.trim()) return;
      streamed += text.length;
      if (streamed > STREAM_MAX) {
        streamCut = true;
        onLine(`… live output cut after ${STREAM_MAX / (1024 * 1024)} MiB; the head and the tail are still captured`);
        return;
      }
      onLine(text);
    };
    const feed = (which, chunk) => {
      if (which === 'out' && stdoutMode === 'frame') {
        if (frameOut.length + chunk.length > FRAME_MAX) frameOverflow = true; else if (!frameOverflow) frameOut += chunk;
        return;
      }
      capture.push(chunk);
      const text = partial[which] + chunk;
      let start = 0;
      let i;
      while ((i = text.indexOf('\n', start)) >= 0) { line(text.slice(start, i).replace(/\r$/, '')); start = i + 1; }
      while (text.length - start > MAX_LINE) { line(text.slice(start, start + MAX_LINE)); start += MAX_LINE; }
      partial[which] = text.slice(start);
    };
    const flush = () => {
      for (const w of ['out', 'err']) { const rest = partial[w]; partial[w] = ''; line(rest.replace(/\r$/, '')); }
    };
    let grace = null;
    const killAndRelease = () => {
      if (remote) child.kill('SIGKILL'); else killTree(child, platform);
      if (grace) return;
      grace = setTimeout(() => { try { child.stdout?.destroy(); child.stderr?.destroy(); } catch {} }, KILL_GRACE_MS);
      grace.unref?.();
    };
    const timer = setTimeout(() => { timedOut = true; killAndRelease(); }, timeoutMs);
    const onAbort = () => { aborted = true; killAndRelease(); };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      live.delete(child);
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(v);
    };
    child.stdout?.setEncoding('utf8').on('data', (c) => feed('out', c));
    child.stderr?.setEncoding('utf8').on('data', (c) => feed('err', c));
    child.on('error', (err) => done(reject, err));
    child.on('close', (code, sig) => {
      flush();
      done(resolve, { exitCode: code, signal: sig, timedOut, aborted, stdout: frameOut, frameOverflow, capture: capture.text(), durationMs: Date.now() - started });
    });
    if (stdin != null && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    }
  });
}

async function runMock({ key, meta, ports, outputs, verdict, mock }) {
  const declared = new Map((ports.outputs || []).filter(Boolean).map((p) => [p.id, p]));
  for (const [id, spec] of Object.entries(mock.outputs || {})) {
    const port = declared.get(id);
    if (!port || port.type === 'void') throw scriptError(`script "${key}": mock names output "${id}", which is not a declared non-void output`);
    const path = outputs[id]?.path;
    if (!path) continue;
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, String(spec?.text ?? ''));
  }
  for (const port of declared.values()) {
    if (port.type === 'void') continue;
    const path = outputs[port.id]?.path;
    if (path && !existsSync(path)) throw scriptError(`script "${key}": mock leaves output "${port.id}" unwritten`);
  }
  let review = null;
  if (verdict?.path) {
    review = normalizeReview(mock.verdict || { issues: [] });
    await mkdir(dirname(verdict.path), { recursive: true });
    await writeFileAtomic(verdict.path, JSON.stringify(review, null, 2) + '\n');
  }
  const tokens = {};
  for (const port of declared.values()) { const path = outputs[port.id]?.path; tokens[port.id] = path ? { path } : {}; }
  return {
    summary: typeof mock.summary === 'string' && mock.summary ? mock.summary : `${meta.displayName || key} completed (mock).`,
    outputs: tokens, verdict: review,
  };
}

function shellCommand(script, meta, platform) {
  const cmdParam = (meta.params || []).find((p) => p.type === 'command');
  const fromParam = cmdParam ? script.params?.[cmdParam.id] : undefined;
  if (typeof fromParam === 'string' && fromParam.trim()) return fromParam;
  if (script.file) return platform === 'win32' ? `"${script.file}"` : `sh '${String(script.file).replace(/'/g, `'\\''`)}'`;
  return script.command || null;
}

export async function resolveWiredParams(ctx) {
  const script = ctx.script || {};
  const base = script.params || {};
  if (script.paramsPort !== true) return { params: base, wired: [] };
  const key = ctx.node?.key || script.meta?.key || ctx.node?.id;
  const refuse = (why) => scriptError(`script "${key}": wired params: ${why}`);
  const token = ctx.bindings?.[PARAMS_PORT.id];
  let value = token ? token.value : {};
  if (token && value == null) {
    if (!token.path) throw refuse('the wire carried no JSON');
    let text;
    try {
      if (statSync(token.path).size > VALUE_INLINE_MAX) throw refuse(`${token.path} is larger than ${VALUE_INLINE_MAX / 1024} KiB`);
      text = await readRegularText(token.path);
    } catch (err) {
      throw err?.errorClass === null ? err : refuse(`cannot read ${token.path}: ${err?.message || err}`);
    }
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (err) { throw refuse(`${token.path} is not valid JSON (${err?.message || err})`); }
  }
  const r = overlayWiredParams(script.meta || {}, base, value);
  if (r.errors.length) throw refuse(r.errors.join('; '));
  return { params: r.params, wired: r.wired };
}

export async function runScriptExecution(ctx) {
  const { node, ordinal = 1 } = ctx;
  let script = ctx.script || {};
  const meta = script.meta || {};
  const key = node?.key || meta.key || node?.id;
  const ports = ctx.ports || {};
  const outputs = ctx.outputs || {};
  const verdict = ctx.verdict || null;
  const emit = typeof ctx.onEvent === 'function' ? ctx.onEvent : () => {};
  const platform = process.platform;
  const warnings = [];
  const started = Date.now();
  const resultEvent = (extra) => emit({ type: 'result', costUsd: 0, raw: { type: 'result', script: true, ...extra } });

  const allocated = new Set(Object.values(outputs).map((o) => o?.path).filter(Boolean));
  if (verdict?.path) allocated.add(verdict.path);
  for (const path of allocated) await rm(path, { force: true });

  const mock = script.mock && typeof script.mock === 'object' ? script.mock : null;
  if (mockEnabled(ctx.claudeOpts) && mock) {
    const res = await runMock({ key, meta, ports, outputs, verdict, mock });
    resultEvent({ mock: true, exitCode: 0, durationMs: 0 });
    return { ...res, warnings, sessionId: null, runtime: meta.runtime, exitCode: 0, durationMs: Date.now() - started, envelopePath: null };
  }

  if (!SCRIPT_RUNTIMES.includes(meta.runtime)) throw scriptError(`script "${key}": unknown runtime ${JSON.stringify(meta.runtime)}`);
  let wiredParams;
  try {
    wiredParams = await resolveWiredParams(ctx);
  } catch (err) {
    if (!mockEnabled(ctx.claudeOpts) || err?.errorClass !== null) throw err;
    warnings.push(`${err.message}; ignored on a mock run; the card's own params apply`);
    wiredParams = { params: script.params || {}, wired: [] };
  }
  script = { ...script, params: wiredParams.params };
  ctx = { ...ctx, script, wiredParams: wiredParams.wired };
  if (meta.readiness === true) ctx = { ...ctx, readiness: await readinessViewFor(ctx) };
  const envelope = buildEnvelope(ctx);
  const envelopePath = envelopeAuditPath(ctx);
  await inRealFolder(ctx.pipelineDir, dirname(envelopePath), (dir) => writeFileAtomic(dir.at(basename(envelopePath)), JSON.stringify(envelope, null, 2) + '\n'));
  for (const p of Object.values(outputs)) if (p?.path) await mkdir(dirname(p.path), { recursive: true });
  if (verdict?.path) await mkdir(dirname(verdict.path), { recursive: true });
  const env = { ...envForShell(envelope, scriptBaseEnv(ctx.claudeOpts, platform)), ...(ctx.runCtx?.secretEnv || {}), WORCA_ENVELOPE: envelopePath };
  const remote = ctx.execEnv?.remote ? ctx.execEnv : null;
  if (remote && script.file) await remote.uploadTrees(scriptUploadRoots(script.file));
  // Why: Chrome's own sandbox needs kernel support the E2B user may lack: without this it does not start.
  const runEnv = remote ? { ...remote.envFor(env, { keep: Object.keys(ctx.runCtx?.secretEnv || {}) }), CHROME_NO_SANDBOX: '1' } : env;
  const timeoutMs = Number.isInteger(script.timeoutMs) && script.timeoutMs >= MIN_TIMEOUT_MS ? Math.min(script.timeoutMs, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const onLine = (line) => emit({ type: 'text', text: line });
  const tail = (run) => (run.capture ? `\n${lastLines(run.capture, TAIL_LINES)}` : '');
  const afterRun = (run) => {
    if (run.aborted || ctx.signal?.aborted) throw ctx.signal?.reason ?? abortError();
    if (run.timedOut) throw scriptError(`script "${key}" timed out after ${Math.round(timeoutMs / 1000)} s`);
  };
  const spawnOrThrow = async (o) => {
    try { return await spawnScript(o); } catch (err) { throw scriptError(`script "${key}": spawn failed: ${err?.message || err}`); }
  };

  const programFile = () => {
    const file = script.file;
    if (!file || !existsSync(file)) throw scriptError(`script "${key}": program file not found: ${file || '(none)'}`);
    return file;
  };
  const readFrame = (r, logHint) => {
    if (r.frameOverflow) throw scriptError(`script "${key}": stdout exceeded ${FRAME_MAX / (1024 * 1024)} MiB; stdout is reserved for the result frame; log through ${logHint}${tail(r)}`);
    const parsed = parseFrame(r.stdout);
    if (!parsed.ok) throw scriptError(`script "${key}": no result frame (exit ${r.exitCode ?? r.signal}): ${parsed.reason}${tail(r)}`);
    if (parsed.frame.ok !== true) throw scriptError(`script "${key}": ${parsed.frame.error?.message || 'failed'}`);
    return parsed.frame;
  };

  let run;
  let frame;
  if (meta.runtime === 'node') {
    run = await spawnOrThrow({ file: remote ? 'node' : process.execPath, args: [CHILD_PATH, programFile()], cwd: envelope.ctx.cwd, env: runEnv,
      stdin: JSON.stringify(envelope), timeoutMs, signal: ctx.signal, onLine, stdoutMode: 'frame', platform, execEnv: remote });
    afterRun(run);
    frame = readFrame(run, 'console.* or log()');
  } else if (meta.runtime === 'python') {
    const file = programFile();
    let spawnPy;
    if (remote) spawnPy = { file: 'python3', args: ['-u', PY_HARNESS_PATH, file], env: { ...runEnv, ...PY_ENV } };
    else {
      const probe = await probePython();
      if (!probe.ok) throw scriptError(pythonMissingSentence(key));
      const [exe, ...pre] = probe.command;
      spawnPy = { file: exe, args: [...pre, '-u', PY_HARNESS_PATH, file], env: { ...env, ...PY_ENV } };
    }
    run = await spawnOrThrow({ ...spawnPy, cwd: envelope.ctx.cwd, stdin: JSON.stringify(envelope), timeoutMs, signal: ctx.signal, onLine,
      stdoutMode: 'frame', platform, execEnv: remote });
    afterRun(run);
    frame = readFrame(run, 'print() or api.log()');
  } else {
    const command = shellCommand(script, meta, platform);
    if (!command) throw scriptError(`script "${key}": no command to run`);
    // Why: cmd.exe strips the outermost quotes: without this extra pair it strips the command's own.
    const [shell, args] = platform === 'win32'
      ? [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`]]
      : ['/bin/sh', ['-c', command]];
    run = await spawnOrThrow({ file: shell, args, cwd: envelope.ctx.cwd, env: runEnv, stdin: null, timeoutMs, signal: ctx.signal, onLine, stdoutMode: 'capture', platform, execEnv: remote });
    const displayName = meta.displayName || key;
    const report = shellReport({ displayName, ordinal, command, exitCode: run.exitCode, signal: run.signal, timedOut: run.timedOut, durationMs: run.durationMs, platform, capture: run.capture });
    const seen = new Set();
    for (const port of ports.outputs || []) {
      const path = outputs[port?.id]?.path;
      if (!path || port.type !== 'md' || seen.has(path) || existsSync(path)) continue;
      seen.add(path);
      await writeFileAtomic(path, report);
    }
    afterRun(run);
    const codes = meta.exitCodes || DEFAULT_EXIT_CODES;
    if (run.signal) throw scriptError(`script "${key}" was killed by ${run.signal}${tail(run)}`);
    const clean = codes.clean.includes(run.exitCode);
    if (!clean && !codes.blocking.includes(run.exitCode)) throw scriptError(`script "${key}" exited ${run.exitCode}${tail(run)}`);
    frame = { ok: true, outputs: {}, summary: `${displayName}: exit ${run.exitCode} in ${secs(run.durationMs)} s` };
    if (verdict?.path && !existsSync(verdict.path)) {
      frame.verdict = clean
        ? { issues: [], summary: `${displayName} exited ${run.exitCode}` }
        : { issues: [{ severity: 'major', title: `${displayName} failed (exit ${run.exitCode})`, detail: lastLines(run.capture, 40), location: '' }],
          summary: `${displayName} exited ${run.exitCode}` };
    }
  }

  const tokens = await materializeOutputs(ports, outputs, frame, key);
  let review = null;
  if (verdict?.path) {
    if (frame.verdict && typeof frame.verdict === 'object') {
      review = normalizeReview(frame.verdict);
      await writeFileAtomic(verdict.path, JSON.stringify(review, null, 2) + '\n');
    } else {
      review = await readVerdict(verdict.path);
      if (review.missing) warnings.push(missingVerdictWarning(ctx, verdict.path));
    }
  } else if (frame.verdict !== undefined) {
    warnings.push(`script "${key}" returned a verdict but declares none; ignored`);
  }
  const summary = typeof frame.summary === 'string' && frame.summary.trim()
    ? redactHead(frame.summary.trim(), SUMMARY_MAX)
    : `${meta.displayName || key} completed.`;
  for (const l of Array.isArray(frame.logs) ? frame.logs : []) emit({ type: 'text', text: `[${l?.level || 'info'}] ${String(l?.msg ?? '')}` });
  resultEvent({ exitCode: run.exitCode, durationMs: run.durationMs });
  return {
    summary, outputs: tokens, verdict: review, warnings, sessionId: null,
    runtime: meta.runtime, exitCode: run.exitCode, durationMs: run.durationMs, envelopePath,
  };
}
