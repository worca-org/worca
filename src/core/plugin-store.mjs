import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, readdirSync, readFileSync, readlinkSync,
  mkdirSync, rmSync, symlinkSync, renameSync, unlinkSync,
} from 'node:fs';
import { join, resolve, isAbsolute, basename } from 'node:path';
import { WORCA_PLUGIN_APIS, WORCA_ASK_FORMS_API } from './plugin-api.mjs';
import { atomicTmpName } from './fs-atomic.mjs';
import { pathInside } from './fs-scope.mjs';
import { regularFileUnder } from './regular-file.mjs';
import {
  normalizeManifest, validatePluginDir, apiSatisfies, dataContractIssues, apiMismatch, negotiatedApi,
  mcpBlockIgnored, MCP_NEEDS_API_5,
} from './plugin-manifest.mjs';
import {
  pluginsRoot, pluginDir, pluginCurrentDir, pluginDataDir, pluginsLockToChange, readPluginsLock, writePluginsLock,
  DIR_NAME_RE,
} from './plugins-lock.mjs';
import { addPluginRepo, fetchCandidate, exportVersion, repoCacheDir, removeSnapshotRoot } from './plugin-repo.mjs';
import {
  importPluginWorkflows, readPluginWorkflows, removePluginWorkflows,
  referencedPluginAgents, referencedPluginScripts, pluginWorkflowPins,
} from './plugin-workflows.mjs';
import { loadAgentRegistry } from './agent-registry.mjs';
import { loadScriptRegistry } from './script-registry.mjs';
import { normalizeCases } from '../shared/graph/script-cases.mjs';
import { normalizeAskBlock, validateFormDef } from '../shared/forms/form-def.mjs';
import { fileAccepts } from '../shared/forms/answer.mjs';
import { normalizeScriptMeta, resolvePlatformValue } from '../shared/graph/script-meta.mjs';
import { pluginModelSecretStatus } from './plugin-models.mjs';
import { pluginSetupState, pluginHasSettings } from './plugin-setup-state.mjs';
import { pluginLatest } from './plugin-latest.mjs';
import { referencedPluginModels } from './config.mjs';
import { clearBindingsForPlugin } from './source-bindings.mjs';
import { assignPluginBases, checkMcpStoreWritable, removePluginServers, applyMcpUpdate, mcpServerDelta, removePluginSkills } from './mcp/plugin-lifecycle.mjs';
import { parseFrontmatter } from './frontmatter.mjs';
import { agentIdentity } from './agent-user.mjs';
import { gitAvailable } from './git-available.mjs';
import { withNoGitPath } from './nogit-stub.mjs';
import { runNpm } from './npm-command.mjs';
import { onExit } from './on-exit.mjs';
import { killTree, trackChild } from './graph/script-runner.mjs';

export const PLUGIN_EXEC_LIMITS = Object.freeze({ stepMs: 120_000, setupMs: 600_000 });

const GIT_VALUE_OPTIONS = new Set(['--git-dir', '-c', '-C']);

export function pluginStepName(cmd, args) {
  const shellForm = /^npm (\S+)/.exec(String(cmd));
  if (shellForm && !args) return `npm ${shellForm[1]}`;
  const base = basename(String(cmd)).replace(/\.(exe|cmd)$/i, '');
  const list = Array.isArray(args) ? args : [];
  if (base === 'git') {
    for (let i = 0; i < list.length; i++) {
      if (GIT_VALUE_OPTIONS.has(list[i])) { i++; continue; }
      if (!String(list[i]).startsWith('-')) return `git ${list[i]}`;
    }
    return 'git';
  }
  if (base === 'npm' || base === 'uv') return list[0] ? `${base} ${list[0]}` : base;
  if (/npm-cli\.js$/i.test(String(list[0] ?? ''))) return list[1] ? `npm ${list[1]}` : 'npm';
  return base;
}

export function stepLimitText(ms) {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    const n = ms / 60_000;
    return `${n} minute${n === 1 ? '' : 's'}`;
  }
  const n = Math.max(1, Math.round(ms / 1000));
  return `${n} second${n === 1 ? '' : 's'}`;
}

const KILL_WAIT_MS = 2000;
const GIT_TERM_GRACE_MS = 1_000;

const liveGitChildren = new Set();
const stillRunning = (child) => child.exitCode === null && child.signalCode === null;
onExit(() => {
  for (const child of liveGitChildren) if (stillRunning(child)) child.kill('SIGTERM');
});

export function pluginExec({
  stepMs = PLUGIN_EXEC_LIMITS.stepMs, setupMs = PLUGIN_EXEC_LIMITS.setupMs, spawn: spawnChild = spawn,
} = {}) {
  return (cmd, args, opts = {}) => new Promise((resolvePromise, reject) => {
    const step = pluginStepName(cmd, args);
    const ms = step === 'npm ci' || step === 'uv sync' ? setupMs : stepMs;
    const isGit = step === 'git' || step.startsWith('git ');
    const env = isGit ? { ...(opts.env ?? process.env), GIT_TERMINAL_PROMPT: '0' } : opts.env;
    const ownGroup = !isGit && process.platform !== 'win32';
    const gentle = isGit && process.platform !== 'win32';
    let settled = false;
    let timer = null;
    let release = () => {};
    let unhook = () => {};
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      release();
      unhook();
      fn(value);
    };
    const { maxBuffer = 16 * 1024 * 1024, ...spawnOpts } = opts;
    let child;
    try {
      child = spawnChild(cmd, args ?? [], {
        ...spawnOpts, env, detached: ownGroup, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    const endStep = () => {
      if (!gentle) { killTree(child); return; }
      if (!stillRunning(child)) return;
      child.kill('SIGTERM');
      setTimeout(() => { if (stillRunning(child)) child.kill('SIGKILL'); }, GIT_TERM_GRACE_MS).unref();
    };
    child.on('error', (err) => finish(reject, err));
    let stdout = '';
    let stderr = '';
    let size = 0;
    const collect = (which) => (chunk) => {
      size += chunk.length;
      if (size > maxBuffer) {
        endStep();
        finish(reject, Object.assign(new Error('maxBuffer exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout, stderr }));
        return;
      }
      if (which === 'out') stdout += chunk; else stderr += chunk;
    };
    child.stdout?.setEncoding('utf8').on('data', collect('out'));
    child.stderr?.setEncoding('utf8').on('data', collect('err'));
    child.on('close', (code, signal) => {
      if (code === 0) { finish(resolvePromise, { stdout, stderr }); return; }
      const line = [cmd, ...(args ?? [])].join(' ');
      finish(reject, Object.assign(new Error(`Command failed: ${line}\n${stderr}`), {
        code, killed: signal !== null, signal, cmd: line, stdout, stderr,
      }));
    });
    if (gentle) {
      liveGitChildren.add(child);
      release = () => { liveGitChildren.delete(child); };
    } else {
      release = trackChild(child);
    }
    const hooks = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => {
      const onSignal = () => {
        unhook();
        endStep();
        // Why: ending the child's own group is not enough; without another handler the signal must still end this process.
        if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
      };
      process.once(sig, onSignal);
      return [sig, onSignal];
    });
    unhook = () => { for (const [sig, fn] of hooks) process.removeListener(sig, fn); };
    timer = setTimeout(() => {
      if (settled) return;
      const timedOut = () => Object.assign(
        new Error(`${step} did not finish within ${stepLimitText(ms)}.`),
        { code: 'STEP_TIMED_OUT', step, limitMs: ms, killed: true },
      );
      const settleTimedOut = () => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(reject, timedOut());
      };
      endStep();
      if (!gentle) { child.stdout?.destroy(); child.stderr?.destroy(); }
      if (!stillRunning(child)) { settleTimedOut(); return; }
      const wait = setTimeout(settleTimedOut, gentle ? GIT_TERM_GRACE_MS + KILL_WAIT_MS : KILL_WAIT_MS);
      child.once('exit', () => { clearTimeout(wait); settleTimedOut(); });
    }, ms);
  });
}

const defaultExec = pluginExec();

function stoppedAs(verb, name) {
  return (err) => {
    if (err?.code !== 'STEP_TIMED_OUT') throw err;
    throw Object.assign(new Error(`${verb} "${name}" stopped: ${err.message} Try again.`), {
      code: err.code, step: err.step, limitMs: err.limitMs,
    });
  };
}

const IS_WINDOWS = process.platform === 'win32';

function readManifestAt(dir) {
  try {
    const res = normalizeManifest(JSON.parse(readFileSync(join(dir, 'worca-cc-plugin.json'), 'utf8')), { dir });
    return res.ok ? res.manifest : null;
  } catch {
    return null;
  }
}

function readManifestAndNotes(dir, relDir) {
  try {
    const res = normalizeManifest(JSON.parse(readFileSync(join(dir, 'worca-cc-plugin.json'), 'utf8')), { dir: relDir });
    return res.ok ? { manifest: res.manifest, notes: res.warnings } : { manifest: null, notes: [] };
  } catch {
    return { manifest: null, notes: [] };
  }
}

const refText = (p) => `${p.prefix ?? ''}{${p.field}}${p.suffix ?? ''}`;
export function mcpInventoryRow(name, d) {
  if (d.type !== 'stdio') {
    return { name, type: d.type, url: (Array.isArray(d.url) ? d.url : [d.url]).map((p) => (typeof p === 'string' ? p : refText(p))).join('') };
  }
  const part = (p) => (typeof p !== 'string' ? refText(p) : p.startsWith('./') ? `<plugin-dir>/${p.slice(2)}` : p);
  return { name, type: 'stdio', command: [d.command, ...(d.args || [])].map(part).join(' ') };
}

function sha256File(file) {
  try { return createHash('sha256').update(readFileSync(file)).digest('hex'); } catch { return null; }
}

function insideDir(dir, rel) {
  return !isAbsolute(rel) && !/\\/.test(rel) && pathInside(dir, join(dir, rel), { strict: true });
}

export function buildInstallInventory(versionDir) {
  const readManifest = readManifestAt(versionDir);
  const manifest = readManifest
    ?? { taskSources: [], chatChannels: [], models: [], modelSecrets: [], mcpServers: {}, setup: { node: false, python: null } };
  const formsHonoured = readManifest !== null
    && Number(negotiatedApi(readManifest.engines?.worcaApi ?? '')) >= WORCA_ASK_FORMS_API;
  const agents = [];
  const aDir = join(versionDir, 'agents');
  if (existsSync(aDir)) {
    for (const f of readdirSync(aDir).filter((x) => x.endsWith('.meta.json')).sort()) {
      const key = f.slice(0, -'.meta.json'.length);
      let mdFile = `${key}.md`;
      let rawMeta = null;
      try {
        rawMeta = JSON.parse(readFileSync(join(aDir, f), 'utf8'));
        const af = rawMeta?.agentFile;
        if (typeof af === 'string' && af.trim() && insideDir(aDir, af.trim())) mdFile = af.trim();
      } catch {}
      let tools = [];
      try { tools = parseFrontmatter(readFileSync(join(aDir, mdFile), 'utf8'))?.tools ?? []; } catch {}
      const forms = [];
      const accepts = new Set();
      const declared = formsHonoured ? normalizeAskBlock(rawMeta?.ask).forms : {};
      for (const [id, def] of Object.entries(declared)) {
        if (!validateFormDef(def, { id }).ok) continue;
        forms.push(id);
        for (const a of fileAccepts(def.data)) accepts.add(a);
      }
      agents.push({ key, tools, forms: forms.sort(), fileTypes: [...accepts].sort() });
    }
  }
  const scripts = [];
  const scDir = join(versionDir, 'scripts');
  if (existsSync(scDir)) {
    for (const f of readdirSync(scDir).filter((x) => x.endsWith('.meta.json')).sort()) {
      const key = f.slice(0, -'.meta.json'.length);
      let raw = null;
      try { raw = JSON.parse(readFileSync(join(scDir, f), 'utf8')); } catch { raw = null; }
      const { meta } = normalizeScriptMeta(raw || {});
      let cases = 0;
      const casesFile = join(scDir, `${key}.tests.json`);
      if (meta && existsSync(casesFile)) {
        try { cases = normalizeCases(JSON.parse(readFileSync(casesFile, 'utf8')), meta, { shipped: true }).cases.length; }
        catch { cases = 0; }
      }
      scripts.push({
        key,
        runtime: meta?.runtime ?? (typeof raw?.runtime === 'string' ? raw.runtime : null),
        file: meta ? resolvePlatformValue(meta.file, process.platform) : null,
        command: meta ? resolvePlatformValue(meta.command, process.platform) : null,
        cases,
      });
    }
  }
  const taskSources = (manifest.taskSources || []).map((s) => ({
    id: s.id, displayName: s.displayName,
    secrets: (s.configSchema || []).filter((x) => x.secret).map((x) => x.key),
  }));
  const chatChannels = (manifest.chatChannels || []).map((c) => ({
    id: c.id, displayName: c.displayName, platform: c.platform, ingress: c.ingress,
    inbound: c.capabilities?.inbound !== false, outbound: c.capabilities?.outbound !== false,
    secrets: (c.configSchema || []).filter((x) => x.secret).map((x) => x.key),
  }));
  const models = (manifest.models || []).map((m) => {
    const bu = m.env?.ANTHROPIC_BASE_URL;
    return {
      id: m.id, label: m.label, efforts: m.efforts, engine: m.engine || 'claude',
      envKeys: Object.keys(m.env ?? {}),
      baseUrl: typeof bu === 'string' ? bu : bu ? `(from secret "${bu.secret}")` : null,
    };
  });
  const modelSecrets = (manifest.modelSecrets || []).map((f) => ({ key: f.key, label: f.label }));
  const mcpServers = Object.keys(manifest.mcpServers).sort().map((n) => mcpInventoryRow(n, manifest.mcpServers[n]));
  const projectFiles = (manifest.projectFiles || []).map((f) => ({ to: f.to, starter: f.starter === true }));
  const skills = [];
  const sDir = join(versionDir, 'skills');
  if (existsSync(sDir)) {
    for (const d of readdirSync(sDir, { withFileTypes: true })) {
      if (d.isDirectory() && existsSync(join(sDir, d.name, 'SKILL.md'))) skills.push(d.name);
    }
  }
  const workflows = [];
  const wDir = join(versionDir, 'workflows');
  if (existsSync(wDir)) {
    for (const f of readdirSync(wDir).filter((x) => x.endsWith('.json')).sort()) workflows.push(f.slice(0, -5));
  }
  let depCount = null;
  try {
    const lock = JSON.parse(readFileSync(join(versionDir, 'package-lock.json'), 'utf8'));
    depCount = Object.keys(lock.packages || {}).filter((k) => k !== '').length;
  } catch {}
  const setupCommands = [];
  if (manifest.setup?.node) setupCommands.push(`npm ci --prefix ${versionDir} --ignore-scripts --omit=dev`);
  if (manifest.setup?.python === 'pyproject') setupCommands.push(`uv sync --project ${versionDir}`);
  return { agents, scripts, taskSources, chatChannels, models, modelSecrets, mcpServers, projectFiles, skills: skills.sort(), workflows, depCount, setupCommands };
}

export function installedInventory(name) {
  const cur = pluginCurrentDir(name);
  const inv = buildInstallInventory(cur);
  inv.setupCommands = inv.setupCommands.map((c) => String(c).split(cur).join('<plugin-dir>'));
  return inv;
}

export function ignoredContributions(name, dir, opts = {}) {
  const out = [];
  let drops = opts.drops;
  let registry = opts.registry;
  if (!drops) {
    drops = [];
    try { registry = loadAgentRegistry(undefined, { onDrop: (d) => drops.push(d) }); }
    catch {}
  }
  for (const d of drops) {
    if (d.origin === `plugin:${name}`) out.push({ file: `agents/${d.file}`, reason: d.reason });
  }
  let scriptDrops = opts.scriptDrops;
  let scripts = opts.scripts;
  if (!scriptDrops) {
    scriptDrops = [];
    try { scripts = loadScriptRegistry({ onDrop: (d) => scriptDrops.push(d), agentKeys: Object.keys(registry || {}) }); }
    catch {}
  }
  for (const d of scriptDrops) {
    if (d.origin === `plugin:${name}`) out.push({ file: `scripts/${d.file}`, reason: d.reason });
  }
  const skips = opts.workflowSkips
    ?? (() => {
      try { return readPluginWorkflows(name, dir, { registry, scripts, quiet: true }).skipped; }
      catch { return []; }
    })();
  for (const s of skips) out.push({ file: `workflows/${s.file}`, reason: `invalid template (${s.errors.join('; ')})` });
  let raw = null;
  try { raw = JSON.parse(readFileSync(join(dir, 'worca-cc-plugin.json'), 'utf8')); } catch {}
  if (mcpBlockIgnored(raw)) out.push({ file: 'worca-cc-plugin.json', reason: MCP_NEEDS_API_5 });
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

const setupEnv = () => (gitAvailable() ? {} : { env: withNoGitPath(process.env) });

export async function runSetup(versionDir, manifest, { exec = defaultExec, npm } = {}) {
  const commands = [];
  if (manifest?.setup?.node) {
    if (!existsSync(join(versionDir, 'package-lock.json'))) {
      throw new Error(`setup.node declared but ${join(versionDir, 'package-lock.json')} is missing (npm ci requires a lockfile)`);
    }
    await runNpm(exec, ['ci', '--ignore-scripts', '--omit=dev'], { cwd: versionDir, ...setupEnv() }, npm);
    commands.push('npm ci');
  }
  if (manifest?.setup?.python === 'pyproject') {
    await exec('uv', ['sync'], { cwd: versionDir, ...setupEnv() });
    commands.push('uv sync');
  }
  return { commands };
}

async function shareVersionDir(name, versionDir, exec) {
  const id = agentIdentity();
  if (!id) return;
  const pdir = pluginDir(name);
  const versions = join(pdir, 'versions');
  await exec('chmod', ['0710', pdir]);
  await exec('chmod', ['g-w,g+rX', versions]);
  await exec('chmod', ['-R', 'g-w,g+rX', versionDir]);
  if (id.gid != null) {
    await exec('chgrp', [String(id.gid), pdir, versions]);
    await exec('chgrp', ['-R', String(id.gid), versionDir]);
  }
}

function dirChecks(dir, manifest) {
  const checks = [];
  const c = (id, ok, detail) => checks.push({ id, ok: !!ok, detail });
  c('manifest', !!manifest, manifest ? `plugin "${manifest.name}"` : 'worca-cc-plugin.json missing or invalid');
  if (manifest) {
    const range = manifest.engines?.worcaApi;
    c('api', apiSatisfies(range), range ? `requires "${range}", host APIs [${WORCA_PLUGIN_APIS.join(', ')}]` : 'no engines constraint');
    for (const s of manifest.taskSources || []) c(`module:${s.id}`, existsSync(join(dir, s.module)), s.module);
    for (const ch of manifest.chatChannels || []) c(`channel-module:${ch.id}`, existsSync(join(dir, ch.module)), ch.module);
    if (manifest.setup?.node) c('node-deps', existsSync(join(dir, 'node_modules')), 'node_modules present (setup.node)');
    if (manifest.setup?.python === 'pyproject') c('python-venv', existsSync(join(dir, '.venv')), '.venv present (setup.python)');
  }
  return checks;
}

function currentTarget(name) {
  try { return readlinkSync(pluginCurrentDir(name)); } catch { return null; }
}

// Why: On some Node versions rmSync throws on a link to a folder and leaves a dangling link in place.
const rmLink = (path) => {
  try { unlinkSync(path); return; } catch (err) {
    if (err.code === 'ENOENT') return;
  }
  rmSync(path, { recursive: true, force: true });
};

function swapCurrent(name, target) {
  const current = pluginCurrentDir(name);
  mkdirSync(pluginDir(name), { recursive: true });
  // Why: Windows: symlinks need admin rights, a junction an absolute target, and rename over one fails.
  if (IS_WINDOWS) {
    rmLink(current);
    symlinkSync(resolve(pluginDir(name), target), current, 'junction');
    return;
  }
  const tmp = atomicTmpName(current);
  symlinkSync(target, tmp);
  try { renameSync(tmp, current); } catch (err) { rmLink(tmp); throw err; }
}

function cleanupFailedVersion(name, versionDir, prevCurrent) {
  rmSync(versionDir, { recursive: true, force: true });
  if (prevCurrent) { try { swapCurrent(name, prevCurrent); } catch {} }
  else rmLink(pluginCurrentDir(name));
  for (const d of [join(pluginDir(name), 'versions'), pluginDir(name)]) {
    try { if (readdirSync(d).length === 0) rmSync(d, { recursive: true, force: true }); } catch {}
  }
}

function dropOwnVersion(name, versionDir) {
  const target = currentTarget(name);
  if (target && resolve(pluginDir(name), target) === versionDir) return;
  rmSync(versionDir, { recursive: true, force: true });
}

let opQueue = Promise.resolve();
function oneAtATime(task) {
  const run = opQueue.then(task);
  opQueue = run.catch(() => {});
  return run;
}

function refusalLines(problems, prefix = '  - ') {
  const errorsOnly = problems.filter((p) => p.level === 'error');
  return (errorsOnly.length ? errorsOnly : problems).map((p) => `${prefix}${p.message}`);
}

function validated(name, versionDir) {
  const v = validatePluginDir(versionDir);
  if (!v.ok) {
    throw new Error(`plugin "${name}" failed validation:\n${refusalLines(v.problems).join('\n')}`);
  }
  return v.manifest;
}

function precheck(versionDir, manifest) {
  const bad = dirChecks(versionDir, manifest).filter((x) => !x.ok);
  if (bad.length) {
    throw new Error(`doctor precheck failed: ${bad.map((x) => `${x.id} (${x.detail})`).join('; ')}`);
  }
}

export const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function installPlugin(args = {}, opts = {}) {
  return oneAtATime(() => installPluginNow(args, opts).catch(stoppedAs('Installing', args.name)));
}

async function installPluginNow({ repoUrl, subdir = '', name, sha, marketplace } = {}, { exec = defaultExec } = {}) {
  if (!name) throw new Error('installPlugin: name is required');
  const lock = pluginsLockToChange();
  if (lock[name]) throw new Error(`plugin "${name}" is already installed`);
  const ref = marketplace ? (await import('./marketplaces.mjs')).readMarketplaces().marketplaces[marketplace]?.ref ?? null : null;
  const added = await addPluginRepo(repoUrl, { exec, ref });
  const pin = sha || added.sha;
  const { versionDir, warnings } = await exportVersion(name, pin, { exec, repoUrl, subdir });
  const prevCurrent = currentTarget(name);
  let refused = false;
  try {
    const manifest = validated(name, versionDir);
    await runSetup(versionDir, manifest, { exec });
    await shareVersionDir(name, versionDir, exec);
    precheck(versionDir, manifest);
    const inventory = buildInstallInventory(versionDir);
    const fresh = pluginsLockToChange();
    if (fresh[name]) {
      refused = true;
      throw new Error(`plugin "${name}" is already installed`);
    }
    swapCurrent(name, join('versions', pin.slice(0, 7)));
    fresh[name] = {
      repo: repoUrl, subdir, pinnedSha: pin,
      version: manifest.version ?? pin.slice(0, 7),
      enabled: true, installedAt: new Date().toISOString(),
      lockfileHash: sha256File(join(versionDir, 'package-lock.json')),
      ...(marketplace ? { marketplace } : {}),
      ...(ref ? { ref } : {}),
    };
    writePluginsLock(fresh);
    let workflowSkips = null;
    try {
      const wf = await importPluginWorkflows(name, versionDir);
      workflowSkips = wf.skipped;
      for (const s of wf.skipped) {
        console.warn(`[plugin-store] ${name}: workflow ${s.file} not imported (${s.errors.join('; ')})`);
      }
    } catch (err) {
      console.warn(`[plugin-store] ${name}: workflow import failed (${err?.message || err}); plugin installed; re-import via update`);
    }
    await assignPluginBases(name, manifest.mcpServers);
    const ignored = ignoredContributions(name, versionDir, workflowSkips ? { workflowSkips } : {});
    return { ok: true, inventory, warnings, ignored };
  } catch (err) {
    if (refused) dropOwnVersion(name, versionDir);
    else cleanupFailedVersion(name, versionDir, prevCurrent);
    throw err;
  }
}

function stalePreview(name, expectSha, candidateSha) {
  return Object.assign(
    new Error(`plugin "${name}" moved on since the preview (${String(expectSha).slice(0, 7)} → ${candidateSha.slice(0, 7)}); review the update again`),
    { code: 'STALE_PREVIEW', candidateSha },
  );
}

export function updatePlugin(name, opts = {}) {
  return oneAtATime(() => updatePluginNow(name, opts).catch(stoppedAs('Updating', name)));
}

async function updatePluginNow(name, { exec = defaultExec, expectSha = null } = {}) {
  const lock = pluginsLockToChange();
  const entry = lock[name];
  if (!entry) throw new Error(`plugin "${name}" is not installed`);
  if (entry.linked) throw new Error(`plugin "${name}" is dev-linked; update the working dir instead`);
  const cand = await fetchCandidate(name, { exec });
  if (expectSha != null && cand.candidateSha !== expectSha) throw stalePreview(name, expectSha, cand.candidateSha);
  if (cand.candidateSha === entry.pinnedSha) return { ok: true, updated: false, ...cand };
  const { versionDir, warnings } = await exportVersion(name, cand.candidateSha, { exec });
  const prevCurrent = currentTarget(name);
  const mcpBefore = readManifestAt(pluginCurrentDir(name))?.mcpServers ?? {};
  const removedSkills = cand.manifestDelta?.removedSkills ?? [];
  let refused = false;
  try {
    const manifest = validated(name, versionDir);
    const mcpDelta = mcpServerDelta(mcpBefore, manifest.mcpServers);
    if (mcpDelta.removedMcpServers.length || mcpDelta.changedMcpServers.length || removedSkills.length) await checkMcpStoreWritable(name);
    await runSetup(versionDir, manifest, { exec });
    await shareVersionDir(name, versionDir, exec);
    precheck(versionDir, manifest);
    const inventory = buildInstallInventory(versionDir);
    const sha7 = cand.candidateSha.slice(0, 7);
    const fresh = pluginsLockToChange();
    const current = fresh[name];
    if (!current || current.linked) {
      refused = true;
      throw new Error(current
        ? `plugin "${name}" is dev-linked; update the working dir instead`
        : `plugin "${name}" is not installed`);
    }
    swapCurrent(name, join('versions', sha7));
    fresh[name] = {
      ...current, pinnedSha: cand.candidateSha,
      version: manifest.version ?? sha7,
      updatedAt: new Date().toISOString(),
      lockfileHash: sha256File(join(versionDir, 'package-lock.json')),
    };
    writePluginsLock(fresh);
    gcVersions(name, [sha7, current.pinnedSha.slice(0, 7)]);
    let workflowSkips = null;
    try {
      const wf = await importPluginWorkflows(name, versionDir);
      workflowSkips = wf.skipped;
      for (const s of wf.skipped) {
        console.warn(`[plugin-store] ${name}: workflow ${s.file} not imported (${s.errors.join('; ')})`);
      }
    } catch (err) {
      console.warn(`[plugin-store] ${name}: workflow import failed (${err?.message || err}); plugin updated; re-import via update`);
    }
    await applyMcpUpdate(name, mcpBefore, manifest.mcpServers, { removedSkills });
    const ignored = ignoredContributions(name, versionDir, workflowSkips ? { workflowSkips } : {});
    return { ok: true, updated: true, inventory, warnings, ignored, ...cand };
  } catch (err) {
    if (refused) dropOwnVersion(name, versionDir);
    else cleanupFailedVersion(name, versionDir, prevCurrent);
    throw err;
  }
}

function gcVersions(name, keep7) {
  const dir = join(pluginDir(name), 'versions');
  let entries;
  try { entries = readdirSync(dir); } catch { return; }
  for (const d of entries) if (!keep7.includes(d)) rmSync(join(dir, d), { recursive: true, force: true });
}

export function scriptsSummary(scripts) {
  const list = Array.isArray(scripts) ? scripts : [];
  if (!list.length) return '';
  const byRuntime = new Map();
  for (const s of list) {
    const r = s && s.runtime ? String(s.runtime) : 'unknown';
    byRuntime.set(r, (byRuntime.get(r) || 0) + 1);
  }
  const runtimes = [...byRuntime.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([r, n]) => `${r} ${n}`).join(', ');
  const cases = list.reduce((n, s) => n + (Number(s && s.cases) || 0), 0);
  const head = `${list.length} script${list.length === 1 ? '' : 's'} (${runtimes})`;
  return cases ? `${head} · ${cases} case${cases === 1 ? '' : 's'}` : head;
}

export const PYTHON_MISSING_NOTICE = 'python not found';

export async function pythonProbeOrNull() {
  try {
    const mod = await import('./graph/python-probe.mjs');
    return await mod.probePython({});
  } catch {
    return null;
  }
}

export async function pythonNoticeFor(scripts, { probe = pythonProbeOrNull } = {}) {
  if (!(Array.isArray(scripts) ? scripts : []).some((s) => s && s.runtime === 'python')) return null;
  const p = await probe();
  return p && p.ok === false ? PYTHON_MISSING_NOTICE : null;
}

function mergeReferences(agentRefs, scriptRefs) {
  const byId = new Map();
  for (const r of [...agentRefs, ...scriptRefs]) {
    const prev = byId.get(r.workflowId);
    if (prev) prev.keys = [...new Set([...prev.keys, ...r.keys])].sort();
    else byId.set(r.workflowId, { ...r, keys: [...r.keys] });
  }
  return [...byId.values()];
}

const REFERENCE_KINDS = ['workflow', 'model-selection', 'active-workflow', 'paused-run'];
const cmpCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function pluginReferences(name) {
  const refs = [];
  const workflowRows = (contributionKind) => (r) => {
    for (const key of r.keys) {
      refs.push({ kind: 'workflow', contributionKind, contribution: key, label: r.name, count: 1,
        href: `#workflows/${encodeURIComponent(r.workflowId)}` });
    }
  };
  referencedPluginAgents(name).forEach(workflowRows('agents'));
  referencedPluginScripts(name).forEach(workflowRows('scripts'));
  for (const m of referencedPluginModels(name)) {
    refs.push({ kind: 'model-selection', contributionKind: 'models', contribution: m.id, label: m.id,
      count: m.steps.length + m.nodes.length, href: '#models' });
  }
  for (const p of pluginWorkflowPins(name)) {
    refs.push(p.kind === 'active-workflow'
      ? { kind: p.kind, contributionKind: 'workflows', contribution: p.workflowName,
        label: p.projectName || p.projectKey, count: 1, href: '#new' }
      : { kind: p.kind, contributionKind: 'workflows', contribution: p.workflowName,
        label: p.pipelineTitle || p.pipelineId, count: 1,
        href: `#history/${encodeURIComponent(p.projectKey)}/${encodeURIComponent(p.pipelineId)}` });
  }
  return refs.sort((a, b) => REFERENCE_KINDS.indexOf(a.kind) - REFERENCE_KINDS.indexOf(b.kind)
    || cmpCodeUnits(a.label, b.label) || cmpCodeUnits(a.contribution, b.contribution));
}

export function uninstallPlugin(name, opts = {}) {
  return oneAtATime(() => uninstallPluginNow(name, opts));
}

async function uninstallPluginNow(name, { purge = false } = {}) {
  const lock = pluginsLockToChange();
  const entry = lock[name];
  if (!entry) throw new Error(`plugin "${name}" is not installed`);
  const agentRefs = referencedPluginAgents(name);
  const scriptRefs = referencedPluginScripts(name);
  if (agentRefs.length || scriptRefs.length) {
    const what = agentRefs.length && scriptRefs.length
      ? 'agents and scripts'
      : (agentRefs.length ? 'agents' : 'scripts');
    const refs = mergeReferences(agentRefs, scriptRefs);
    throw Object.assign(
      new Error(`plugin "${name}" ${what} are referenced by: ${refs.map((r) => r.name).join(', ')}; remove those references first`),
      { code: 'REFERENCED', references: refs },
    );
  }
  const modelRefs = referencedPluginModels(name);
  if (modelRefs.length) {
    const lines = modelRefs.map((r) =>
      `${r.id} (${r.nodes.length + r.steps.length} selection${r.nodes.length + r.steps.length === 1 ? '' : 's'})`);
    throw Object.assign(
      new Error(`plugin "${name}" models are still selected in pipeline configuration: ${lines.join(', ')}; clear those selections (or copy the model to your catalog) first`),
      { code: 'REFERENCED', references: modelRefs },
    );
  }
  await checkMcpStoreWritable(name);
  await removePluginWorkflows(name);
  await removePluginServers(name);
  await removePluginSkills(name);
  clearBindingsForPlugin(name);
  rmLink(pluginCurrentDir(name));
  rmSync(join(pluginDir(name), 'versions'), { recursive: true, force: true });
  const fresh = pluginsLockToChange();
  delete fresh[name];
  writePluginsLock(fresh);
  if (entry.repo && !Object.values(fresh).some((e) => e && e.repo === entry.repo)) {
    rmSync(repoCacheDir(entry.repo), { recursive: true, force: true });
    removeSnapshotRoot(entry.repo);
  }
  const dataDir = pluginDataDir(name);
  const dataKept = !purge && existsSync(dataDir);
  if (!dataKept) await removeDataWithSecrets(name, () => rmSync(pluginDir(name), { recursive: true, force: true }));
  return {
    ok: true, dataKept,
    note: dataKept ? `config/secrets/state kept at ${dataDir}; "worca plugin purge ${name}" removes them` : null,
  };
}

export function listOrphanPluginData() {
  const root = pluginsRoot();
  if (!existsSync(root)) return [];
  const lock = readPluginsLock();
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && DIR_NAME_RE.test(d.name) && !lock[d.name])
    .filter((d) => existsSync(join(root, d.name, 'data')))
    .map((d) => ({ name: d.name, dataDir: pluginDataDir(d.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function purgePluginData(name) {
  if (Object.hasOwn(pluginsLockToChange(), name)) {
    throw Object.assign(
      new Error(`plugin "${name}" is still installed; uninstall with purge instead`),
      { code: 'INSTALLED' },
    );
  }
  if (!DIR_NAME_RE.test(String(name ?? ''))) throw new Error(`plugin "${name}": nothing to purge`);
  const dir = pluginDir(name);
  if (!existsSync(dir)) throw new Error(`plugin "${name}": nothing to purge`);
  await removeDataWithSecrets(name, () => rmSync(dir, { recursive: true, force: true }));
  return { ok: true, name };
}

async function removeDataWithSecrets(name, rm) {
  const { vaultInUse } = await import('./secrets/flag.mjs');
  const refs = vaultInUse() ? (await import('./plugin-config.mjs')).pluginSecretRefs(name) : [];
  rm();
  if (!refs.length) return;
  const { releaseStoreRefs } = await import('./secrets/store-vault.mjs');
  await releaseStoreRefs('plugin', refs, { stillReferenced: () => false });
}

export function setPluginEnabled(name, enabled) {
  const lock = pluginsLockToChange();
  if (!lock[name]) throw new Error(`plugin "${name}" is not installed`);
  lock[name] = { ...lock[name], enabled: !!enabled };
  writePluginsLock(lock);
  return { ok: true, name, enabled: !!enabled };
}

export function listInstalledPlugins({ marketplaces = null } = {}) {
  const lock = readPluginsLock();
  const drops = [];
  let registry = null;
  try { registry = loadAgentRegistry(undefined, { onDrop: (d) => drops.push(d) }); }
  catch {}
  const scriptDrops = [];
  let scripts = null;
  try { scripts = loadScriptRegistry({ onDrop: (d) => scriptDrops.push(d), agentKeys: Object.keys(registry || {}) }); }
  catch { scripts = null; }
  return Object.keys(lock).sort().map((name) => {
    const e = lock[name] || {};
    const cur = pluginCurrentDir(name);
    const { manifest, notes } = existsSync(cur) ? readManifestAndNotes(cur, e.subdir || '.') : { manifest: null, notes: [] };
    const inv = manifest ? installedInventory(name) : null;
    const mismatch = manifest
      ? apiMismatch(manifest.engines?.worcaApi ?? '', dataContractIssues(cur))
      : null;
    return {
      name,
      version: e.version ?? null,
      pinnedSha: e.pinnedSha ?? null,
      repo: e.repo ?? null,
      subdir: e.subdir ?? '',
      marketplace: e.marketplace ?? null,
      enabled: e.enabled !== false,
      linked: e.linked === true,
      broken: !manifest,
      apiMismatch: mismatch,
      contributions: inv
        ? { agents: inv.agents.length, scripts: inv.scripts.length, taskSources: inv.taskSources.length, chatChannels: inv.chatChannels.length, models: inv.models.length, mcpServers: inv.mcpServers.length, skills: inv.skills.length, workflows: inv.workflows.length }
        : { agents: 0, scripts: 0, taskSources: 0, chatChannels: 0, models: 0, mcpServers: 0, skills: 0, workflows: 0 },
      scriptRuntimes: inv
        ? inv.scripts.reduce((m, s) => { const r = s.runtime || 'unknown'; m[r] = (m[r] || 0) + 1; return m; }, {})
        : {},
      ignored: manifest && e.enabled !== false ? ignoredContributions(name, cur, { registry, drops, scripts, scriptDrops }) : [],
      setup: manifest ? pluginSetupState(name, manifest) : { ok: true, missing: [], noProfiles: [] },
      hasSettings: manifest ? pluginHasSettings(manifest) : false,
      description: manifest?.description || null,
      ref: e.ref ?? null,
      notes,
      latest: pluginLatest(name, e, inv, marketplaces),
    };
  });
}

export async function doctorPlugin(name) {
  const checks = [];
  const c = (id, ok, detail) => checks.push({ id, ok: !!ok, detail });
  const entry = pluginsLockToChange()[name];
  c('installed', !!entry, entry ? 'lockfile entry present' : `no plugins.lock.json entry for "${name}"`);
  if (!entry) return { ok: false, checks };
  const cur = pluginCurrentDir(name);
  const resolves = existsSync(cur);
  c('current', resolves, resolves ? String(currentTarget(name) ?? cur) : 'current symlink missing or dangling');
  if (!resolves) return { ok: false, checks };
  const manifest = readManifestAt(cur);
  checks.push(...dirChecks(cur, manifest));
  if (manifest) {
    const mismatch = apiMismatch(manifest.engines?.worcaApi ?? '', dataContractIssues(cur));
    checks.push({ id: 'agents-api', ok: !mismatch,
      detail: mismatch ? mismatch.message : 'agents and pipeline templates are plugin API 3 (meta v2 + graph templates)' });
  }
  if (manifest && entry.enabled !== false) {
    const ignored = ignoredContributions(name, cur);
    c('contributions', ignored.length === 0,
      ignored.length
        ? `${ignored.length} ignored: ${ignored.map((i) => `${i.file}: ${i.reason}`).join('; ')}`
        : 'every shipped contribution loaded');
  }
  if (manifest?.setup?.node && !entry.linked) {
    const h = sha256File(join(cur, 'package-lock.json'));
    c('lock-hash', !entry.lockfileHash || h === entry.lockfileHash,
      entry.lockfileHash ? 'package-lock.json matches the hash stamped at install' : 'no hash stamped (older install)');
  }
  if (manifest?.setup?.python === 'pyproject') {
    let onPath = true;
    try { await defaultExec('uv', ['--version']); } catch { onPath = false; }
    c('uv', onPath, onPath ? 'uv on PATH' : 'uv not found on PATH (required by setup.python)');
  }
  if (manifest?.projectFiles?.length) {
    const missing = manifest.projectFiles.filter((f) => !regularFileUnder(cur, f.from)).map((f) => f.from);
    const names = manifest.projectFiles.map((f) => `${f.to}${f.starter ? ' (starter)' : ''}`).join(', ');
    c('project-files', missing.length === 0,
      missing.length ? `missing or not a regular file: ${missing.join(', ')}` : `can bring: ${names}; see: worca plugin files ${name}`);
  }
  if (entry.linked) c('linked', true, 'dev-linked plugin: pin/hash checks reduced');
  for (const s of pluginModelSecretStatus(name)) {
    c(`model-secret:${s.key}`, s.set,
      s.set ? `"${s.label}" set` : `model secret "${s.key}" is not set; configure it under Model secrets`);
  }
  if (manifest && (manifest.taskSources || []).length) {
    let shim = null;
    try { shim = await import('./plugin-shim.mjs'); } catch (err) { if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err; }
    if (shim) {
      const { listProfileIds } = await import('./plugin-config.mjs');
      for (const s of manifest.taskSources) {
        const profiles = s.multiProfile ? listProfileIds(name) : [];
        if (s.multiProfile && !profiles.length) {
          c(`config:${s.id}`, false, 'no profiles yet; create one on the Marketplace page (every run is rejected until then)');
          continue;
        }
        for (const profile of profiles.length ? profiles : [undefined]) {
          const id = profile ? `config:${s.id}@${profile}` : `config:${s.id}`;
          try {
            const r = await shim.callSource({ plugin: name, sourceId: s.id, op: 'validateConfig', profile });
            c(id, r?.ok !== false, r?.ok === false ? JSON.stringify(r.errors ?? r) : 'validateConfig ok');
          } catch (err) {
            c(id, false, String(err?.message || err));
          }
        }
      }
    }
  }
  return { ok: checks.every((x) => x.ok), checks };
}

export async function linkPlugin(name, absDir) {
  const dir = resolve(absDir);
  const v = validatePluginDir(dir);
  if (!v.ok) throw new Error(`cannot link: ${refusalLines(v.problems, '').join('; ')}`);
  if (v.manifest.name !== name) {
    throw new Error(`manifest name "${v.manifest.name}" does not match "${name}"`);
  }
  const lock = pluginsLockToChange();
  swapCurrent(name, dir);
  lock[name] = {
    repo: null, subdir: '', pinnedSha: null,
    version: v.manifest.version ?? 'dev', enabled: true,
    installedAt: new Date().toISOString(), linked: true,
  };
  writePluginsLock(lock);
  await assignPluginBases(name, v.manifest.mcpServers);
  let workflows = { imported: [], skipped: [] };
  try {
    workflows = await importPluginWorkflows(name, dir);
    for (const s of workflows.skipped) {
      console.warn(`[plugin-store] ${name}: workflow ${s.file} not imported (${s.errors.join('; ')})`);
    }
  } catch (err) {
    console.warn(`[plugin-store] ${name}: workflow import failed (${err?.message || err}); plugin linked; re-import with \`worca plugin reimport ${name}\``);
  }
  return { ok: true, name, dir, workflows };
}

export async function reimportPlugin(name) {
  if (!pluginsLockToChange()[name]) throw new Error(`plugin "${name}" is not installed`);
  const cur = pluginCurrentDir(name);
  if (!existsSync(cur)) throw new Error(`plugin "${name}": current symlink missing or dangling`);
  const workflows = await importPluginWorkflows(name, cur);
  for (const s of workflows.skipped) {
    console.warn(`[plugin-store] ${name}: workflow ${s.file} not imported (${s.errors.join('; ')})`);
  }
  return { ok: true, name, workflows, ignored: ignoredContributions(name, cur, { workflowSkips: workflows.skipped }) };
}
