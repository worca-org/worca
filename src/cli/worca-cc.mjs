#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join, basename } from 'node:path';
import process from 'node:process';

import { preflightNode } from '../core/preflight-node.mjs';
import { preflightDeps } from '../core/preflight-deps.mjs';
import { resolveRunEngine } from '../core/settings-cascade.mjs';
import {
  addProject,
  listProjects,
  normalizeProjectPath,
  getProjectByPath,
} from '../core/projects.mjs';
import { projectKey } from '../core/store.mjs';
import { fmtUsd } from '../shared/format.mjs';
import { effectiveDebugSpawn, migrateCorporateProxyFlag, migrateSecretVaultFlag, readinessIgnore, tightenSettingsFileMode, warnSettingsProblem } from '../core/settings.mjs';
import { flagArgs } from './args.mjs';
import { COMMANDS } from './commands.mjs';
import { argsWith, attachAndDrive, budgetRefusalDetail, drainTeamPushes, flushed } from './shared.mjs';
import { sealEgressSecret, egressSecretEnvForUiServerOnly } from '../core/egress-sidecar-client.mjs';
import {
  DEFAULT_UI_HOST, DEFAULT_UI_PORT, probeUi, stopUi, readUiInstance, uiUrl, waitForUiState,
} from '../core/ui-instance.mjs';
import { useEnvProxy, reinstallEnvProxy, proxyNotice } from '../core/env-proxy.mjs';
import { startLiveEgress, egressNotice } from '../core/egress-policy.mjs';
import { gitState, GIT_MISSING } from '../core/git-available.mjs';
import { workModeOfRow } from '../core/project-kind.mjs';
import { superviseUi } from '../core/ui-supervisor.mjs';
import { SUPERVISOR_ENV, DRY_RUN_ENV, runNpmInstall, readUpdateRecord, writeUpdateRecord } from '../core/ui-update.mjs';
import { envOptIn } from '../core/model-env.mjs';

process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  process.stderr.write(`${w?.stack || w?.message || w}\n`);
});

const PKG_VERSION = createRequire(import.meta.url)('../../package.json').version;
const VERSION_FLAGS = new Set(['-v', '-V', '--version']);
if (process.argv[2] === 'version' || process.argv.slice(2).some((a) => VERSION_FLAGS.has(a))) {
  process.stdout.write(`worca ${PKG_VERSION}\n`);
  process.exit(0);
}
preflightNode();
if (process.argv[2] !== 'help' && !process.argv.slice(2).some((a) => a === '-h' || a === '--help')) {
  preflightDeps();
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..');

function fail(msg) {
  process.stderr.write(`worca: ${msg}\n`);
  process.exit(2);
}

const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  gray: '\x1b[90m',
};
const useColor = process.stdout.isTTY;
function c(name, s) {
  if (!useColor) return s;
  return `${COLORS[name] || ''}${s}${COLORS.reset}`;
}

function out(s) {
  process.stdout.write(s + '\n');
}

const UI_HELP = `worca ui: the web UI server

Usage:
  worca ui [start] [--port <n>] [--open] [--mock]   Start the UI (default http://127.0.0.1:${DEFAULT_UI_PORT})
  worca ui stop [--port <n>]                        Stop the running UI gracefully
  worca ui restart [--port <n>] [--open] [--mock]   Stop it if running, then start it again
  worca ui status [--port <n>]                      Report whether it is running (exit 0 = running, 1 = not)
  worca ui help                                     Show this help

Options:
  --port <n>   Port to bind (start) or to look at (stop/restart/status).
               Default: the PORT env var, then ${DEFAULT_UI_PORT}. stop/restart/status
               also read the port of the last started UI (<worca home>/ui.json).
  --open       Open the UI in your browser once it is up
  --mock       Start in offline mock mode (same as WORCA_MOCK=1)

\`worca --ui\` is an alias of \`worca ui start\`.
`;

function resolveUiPort(a, { preferInstanceFile = false } = {}) {
  if (a.port !== undefined) {
    const n = Number(a.port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`--port must be an integer between 1 and 65535, got: ${a.port}`);
    return { port: n, host: process.env.WORCA_HOST || DEFAULT_UI_HOST };
  }
  if (preferInstanceFile) {
    const inst = readUiInstance();
    if (inst) return { port: inst.port, host: inst.host || process.env.WORCA_HOST || DEFAULT_UI_HOST };
  }
  const env = Number(process.env.PORT);
  const port = Number.isInteger(env) && env > 0 ? env : DEFAULT_UI_PORT;
  return { port, host: process.env.WORCA_HOST || DEFAULT_UI_HOST };
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    p.on('error', () => {});
    p.unref();
  } catch {}
}

async function uiStart(a) {
  const { port, host } = resolveUiPort(a);
  const url = uiUrl({ host, port });
  const probe = await probeUi({ host, port });
  if (probe.state === 'worca') {
    out(`Worca UI is already running at ${c('bold', url)}`);
    out('');
    out(`  Open it:       ${url}`);
    out(`  Restart it:    ${c('bold', 'worca ui restart')}`);
    out(`  Another port:  ${c('bold', `worca ui --port ${port + 1}`)}`);
    if (a.open) openBrowser(url);
    return 0;
  }
  if (probe.state === 'busy') {
    process.stderr.write(`worca: port ${port} is in use by another program, so the Worca UI cannot start.\n\n`
      + `  Pick a free port:  worca ui --port ${port + 1}   (or set PORT)\n`);
    return 1;
  }
  const inst = readUiInstance();
  if (inst && inst.port !== port) {
    const other = await probeUi({ host: inst.host, port: inst.port });
    if (other.state === 'worca') out(c('gray', `Note: another Worca UI is running at ${uiUrl({ host: inst.host, port: inst.port })}`));
  }

  const server = join(REPO_ROOT, 'ui', 'server.mjs');
  out(c('cyan', `Starting Worca UI on ${url}`));
  if (effectiveDebugSpawn().enabled) out(c('gray', `  node ${server}`));
  const env = { ...process.env, PORT: String(port), [SUPERVISOR_ENV]: String(process.pid) };
  Object.assign(env, egressSecretEnvForUiServerOnly());
  if (a.mock) env.WORCA_MOCK = '1';
  let child = null;
  const ac = new AbortController();
  const forward = (sig) => () => { ac.abort(); if (child) { try { child.kill(sig); } catch {} } };
  const handlers = { SIGTERM: forward('SIGTERM'), SIGINT: forward('SIGINT'), SIGHUP: forward('SIGHUP') };
  for (const [sig, fn] of Object.entries(handlers)) process.on(sig, fn);
  const unhook = () => { for (const [sig, fn] of Object.entries(handlers)) process.off(sig, fn); };
  let opened = false;
  const startServer = () => new Promise((res) => {
    let settled = false;
    const done = (code) => { if (!settled) { settled = true; child = null; res(code); } };
    child = spawn(process.execPath, [server], { stdio: 'inherit', env });
    if (a.open && !opened) {
      opened = true;
      waitForUiState({ host, port, states: ['worca'], timeoutMs: 20000 })
        .then((r) => { if (r) openBrowser(url); })
        .catch(() => {});
    }
    child.on('exit', (code, signal) => done(code ?? (signal === 'SIGTERM' ? 143 : signal === 'SIGINT' ? 130 : 0)));
    child.on('error', (err) => { process.stderr.write(`Failed to launch UI: ${err.message}\n`); done(1); });
  });
  try {
    return await superviseUi({
      startServer,
      install: (v, o) => runNpmInstall(v, o),
      readRecord: () => readUpdateRecord(),
      writeRecord: (r) => writeUpdateRecord(r),
      log: (s) => out(s),
      signal: ac.signal,
      dryRun: envOptIn(DRY_RUN_ENV),
    });
  } finally { unhook(); }
}

async function uiStop(a, { quiet = false } = {}) {
  const { port, host } = resolveUiPort(a, { preferInstanceFile: true });
  const r = await stopUi({ host, port });
  switch (r.status) {
    case 'stopped':
      out(`Stopped Worca UI on port ${port}${r.pid ? ` (pid ${r.pid})` : ''}.`);
      return 0;
    case 'not-running':
      if (!quiet) out(`Worca UI is not running on port ${port}.`);
      return 0;
    case 'busy':
      process.stderr.write(`worca: port ${port} is in use by another program, not a Worca UI; nothing to stop.\n`);
      return 1;
    case 'timeout':
      process.stderr.write(`worca: the Worca UI on port ${port}${r.pid ? ` (pid ${r.pid})` : ''} did not exit in time.\n`);
      return 1;
    default:
      process.stderr.write(`worca: could not stop the Worca UI on port ${port}: ${r.reason || r.status}\n`);
      return 1;
  }
}

async function uiStatus(a) {
  const { port, host } = resolveUiPort(a, { preferInstanceFile: true });
  const probe = await probeUi({ host, port });
  if (probe.state === 'worca') {
    const info = probe.info || {};
    const detail = [info.pid ? `pid ${info.pid}` : null, info.version ? `v${info.version}` : null].filter(Boolean).join(', ');
    out(`Worca UI is running at ${c('bold', uiUrl({ host, port }))}${detail ? ` (${detail})` : ''}`);
    return 0;
  }
  if (probe.state === 'busy') {
    out(`Worca UI is not running on port ${port} (the port is in use by another program).`);
    return 1;
  }
  out(`Worca UI is not running on port ${port}.`);
  return 1;
}

async function cmdUi(argv) {
  const verbs = new Set(['start', 'stop', 'restart', 'status']);
  let verb = 'start';
  let rest = argv;
  if (argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(UI_HELP);
    return 0;
  }
  if (argv[0] && !argv[0].startsWith('-')) {
    if (!verbs.has(argv[0])) fail(`unknown ui command "${argv[0]}"; expected one of: start, stop, restart, status (see: worca ui help)`);
    verb = argv[0];
    rest = argv.slice(1);
  }
  const a = argsWith(fail)(rest, ['--port'], ['--open', '--mock']);
  if (a._.length) fail(`unexpected argument: ${a._[0]} (see: worca ui help)`);
  if (verb === 'stop') return uiStop(a);
  if (verb === 'status') return uiStatus(a);
  if (verb === 'restart') {
    const { port } = resolveUiPort(a, { preferInstanceFile: true });
    a.port = String(port);
    const code = await uiStop(a, { quiet: true });
    if (code !== 0) return code;
    return uiStart(a);
  }
  return uiStart(a);
}

function parseAddArgs(argv) {
  const positionals = [];
  let pathArg = null;
  const clone = { url: null, branch: null, name: null };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq !== -1) {
      inline = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    if (a === '--path') {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined) fail('Flag --path requires a value.');
      pathArg = v;
    } else if (a === '--clone' || a === '--branch' || a === '--name') {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined) fail(`Flag ${a} requires a value.`);
      clone[a === '--clone' ? 'url' : a.slice(2)] = v;
    } else if (a.startsWith('-')) {
      fail(`Unknown flag: ${a}`);
    } else {
      positionals.push(a);
    }
  }
  if ((clone.branch || clone.name) && !clone.url) fail('--branch and --name go with --clone.');
  if (clone.url && pathArg) fail('--clone and --path cannot be combined: the clone goes into the projects folder.');
  return { name: positionals[0], path: pathArg, clone: clone.url ? clone : null };
}

async function teamMemoryHint(dir) {
  try {
    const { detectTeamMemory } = await import('../core/memory-team.mjs');
    if (await detectTeamMemory(dir) !== true) return;
    const here = resolve(process.cwd()) === resolve(dir);
    out(`team memory is available for this repo: \`worca memory team on${here ? '' : ` --project ${JSON.stringify(dir)}`}\``);
  } catch {}
}

async function cmdAddClone(clone, positionalName) {
  const { cloneProject } = await import('../core/clone-project.mjs');
  const { getProjectsRoot } = await import('../core/settings.mjs');
  try {
    out(`Cloning ${clone.url} …`);
    const { project } = await cloneProject({ url: clone.url, branch: clone.branch, name: clone.name || positionalName || null },
      { projectsRoot: getProjectsRoot(), listProjects, addProject });
    out(`Added project "${project.name}" -> ${project.path}`);
    const { projectAddedWork } = await import('../core/project-added.mjs');
    await projectAddedWork(project.path, { vcs: getProjectByPath(project.path)?.vcs });
    await teamMemoryHint(project.path);
    await readinessAfterAdd(project.path);
    return 0;
  } catch (err) {
    process.stderr.write(`worca: ${err?.message || err}${err?.code ? ` (${err.code})` : ''}\n`);
    return 1;
  }
}

async function cmdAdd(argv) {
  const { name: rawName, path: rawPath, clone } = parseAddArgs(argv);
  if (clone) return cmdAddClone(clone, rawName);
  const target = normalizeProjectPath(rawPath) || resolve(process.cwd());
  const typedName = rawName && rawName.trim();
  const name = typedName || basename(target);
  try {
    await addProject({ name, path: target });
    out(`Added project "${name}" -> ${target}`);
    const { projectAddedWork } = await import('../core/project-added.mjs');
    await projectAddedWork(target, { vcs: getProjectByPath(target)?.vcs });
    await teamMemoryHint(target);
    await readinessAfterAdd(target);
    return 0;
  } catch (err) {
    const nameTaken = !typedName && /already exists$/.test(err?.message || '')
      && !(await listProjects()).some((p) => p.key === projectKey(target));
    const again = nameTaken ? `; pick another name: \`worca add <name>${rawPath ? ` --path ${JSON.stringify(target)}` : ''}\`` : '';
    process.stderr.write(`worca: ${err?.message || err}${again}\n`);
    return 1;
  }
}

async function readinessReportOf({ dir, key, vcs = null, engines = [] }) {
  const { evaluateReadiness } = await import('../core/repo-readiness/evaluate.mjs');
  const { buildReport } = await import('../core/repo-readiness/report.mjs');
  const { usedEngines } = await import('../core/repo-readiness/used.mjs');
  const { usageInputs } = await import('../core/repo-readiness/cache.mjs');
  const { effectiveWorkMode } = await import('../core/project-kind.mjs');
  const { gitState } = await import('../core/git-available.mjs');
  const folder = vcs !== null && effectiveWorkMode(vcs, (await gitState()).available) === 'folder';
  const base = await evaluateReadiness({ dir, projectKey: key, ignore: readinessIgnore({ projectDir: dir, projectKey: key }), timeoutMs: 8000, folder });
  const engineNames = Object.keys(base.engines);
  const unknownEngine = engines.find((e) => !engineNames.includes(e));
  if (unknownEngine) throw new Error(`unknown engine "${unknownEngine}" (known: ${engineNames.join(', ')})`);
  const usage = engines.length
    ? Object.fromEntries(engineNames.map((n) => [n, { used: engines.includes(n), setting: 'used', detected: false, reasons: [{ kind: 'setting', text: '--engine' }] }]))
    : usedEngines({
      engines: engineNames, files: base.files,
      ...usageInputs({ projectKey: key, projectDir: dir, runEngine: resolveRunEngine({ projectDir: dir, projectKey: key }).engine || 'claude' }),
    });
  const report = buildReport(base, usage);
  return { report, judged: engineNames.filter((n) => report.engines[n].used) };
}

async function readinessAfterAdd(dir) {
  try {
    const { readinessEnabled } = await import('../core/repo-readiness/evaluate.mjs');
    if (!readinessEnabled()) return;
    const { engineLabel } = await import('../shared/engine-switch.mjs');
    const { listWorkflows } = await import('../core/workflows.mjs');
    const { projectHasCode } = await import('../core/repo-readiness/has-code.mjs');
    const reg = getProjectByPath(dir);
    const key = reg ? reg.key : projectKey(dir);
    const { report, judged } = await readinessReportOf({ dir, key, vcs: reg ? reg.vcs : null });
    const word = { ready: 'Agent-ready', partial: 'Partly ready', 'not-ready': 'Not agent-ready' }[report.level];
    if (!word) return;
    out(`Readiness: ${word} (${judged.length ? judged.map(engineLabel).join(', ') : 'no tool'}).`);
    if (!projectHasCode(dir)) return;
    const ids = new Set((await listWorkflows()).map((w) => w.id));
    const { shellQuote } = await import('../core/actions/launcher.mjs');
    const proj = /^[\w@%+=:,./-]+$/.test(dir) ? dir : shellQuote(dir);
    if (ids.has('wfp_ai-readiness_check')) out(`  Evaluate: worca --project ${proj} --workflow wfp_ai-readiness_check --prompt check`);
    if (ids.has('wfp_ai-readiness_setup')) out(`  Set up:   worca --project ${proj} --workflow wfp_ai-readiness_setup --prompt "set up"`);
  } catch {}
}

async function cmdReadiness(argv) {
  const err = (msg) => { process.stderr.write(`worca readiness: ${msg}\n`); return 1; };
  const noValue = (flag) => `${flag} needs a value`;
  const unknown = (word) => `unknown option "${word}". Usage: worca readiness [--project <key|path>] [--engine <name>]... [--json] [--force]`;
  let bad = null;
  const { _: words, project, engine: engines = [], json, force } = flagArgs(argv, { value: ['--project'], repeat: ['--engine'], bool: ['--json', '--force'], strict: true },
    ({ kind, flag, word }) => { bad ??= kind === 'missing' ? noValue(flag) : unknown(word); });
  bad ??= words.length ? unknown(words[0]) : project === '' ? noValue('--project') : engines.includes('') ? noValue('--engine') : null;
  if (bad) return err(bad);
  const opts = { project, engines, json, force };

  const { readinessEnabled } = await import('../core/repo-readiness/evaluate.mjs');
  if (!opts.force && !readinessEnabled()) {
    out('Agent readiness checks are disabled (WORCA_READINESS=0). Use --force to run them anyway.');
    return 0;
  }
  const { summaryOf } = await import('../core/repo-readiness/report.mjs');
  const { engineLabel } = await import('../shared/engine-switch.mjs');

  let dir = process.cwd();
  let name = null;
  let key = null;
  let vcs = null;
  const found = opts.project
    ? (await listProjects()).find((p) => p.key === opts.project || p.name.toLowerCase() === opts.project.toLowerCase())
    : null;
  if (found) ({ path: dir, name, key, vcs } = found);
  else {
    dir = resolve(opts.project || process.cwd());
    const byPath = getProjectByPath(dir);
    if (byPath) ({ path: dir, name, key, vcs } = byPath);
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return err(`project not found: ${opts.project || dir} (not a registered project or an existing directory)`);
  name = name || basename(dir);
  key = key || projectKey(dir);

  let r;
  try {
    r = await readinessReportOf({ dir, key, vcs, engines: opts.engines });
  } catch (e) {
    return err(e?.message || String(e));
  }
  const { report, judged } = r;
  const inScope = (row) => row.scope === 'repository' || judged.includes(row.engine);
  const failing = report.checks.filter((r) => r.status === 'fail' && inScope(r));
  const code = report.level === 'not-ready' || failing.some((r) => r.severity === 'blocker') ? 2 : report.level === 'unknown' ? 1 : 0;

  if (opts.json) {
    out(JSON.stringify(report, null, 2));
    return code;
  }

  const s = summaryOf(report);
  const why = (n) => (opts.engines.length || !report.engines[n].reasons[0] ? '' : ` (${report.engines[n].reasons[0].text})`);
  const LEVEL = { ready: 'Ready', partial: 'Partly ready', 'not-ready': 'Not ready', unknown: 'Unknown' };
  const fixes = [s.mustFix && `${s.mustFix} must fix`, s.shouldFix && `${s.shouldFix} should fix`].filter(Boolean).join(', ');
  out(`Project: ${name} (${dir})`);
  out(`Judged: ${judged.length ? judged.map((n) => `${engineLabel(n)}${why(n)}`).join(', ') : 'no tool'}`);
  out(`Result: ${LEVEL[report.level] || report.level}.${fixes ? ` ${fixes}.` : ''} ${s.passed} of ${s.applicable} checks pass.`);
  const line = (r) => `  ${r.id}${r.engine ? ` (${engineLabel(r.engine)})` : ''}: ${r.fix}${r.detail ? ` [${r.detail}]` : ''}`;
  for (const [title, severity] of [['Blocker failures:', 'blocker'], ['Warnings:', 'warn']]) {
    const rows = failing.filter((r) => r.severity === severity);
    if (rows.length) out(`\n${title}\n${rows.map(line).join('\n')}`);
  }
  return code;
}

async function cmdList() {
  const items = await listProjects();
  if (items.length === 0) {
    out('No projects registered. Use `worca add` to register one.');
    return 0;
  }
  for (const p of items) {
    const tail = p.exists ? '' : `\t${c('gray', '[missing]')}`;
    out(`${p.name}\t${p.path}${tail}`);
  }
  return 0;
}

async function cmdRemove(argv) {
  const name = (argv[0] || '').trim();
  if (!name) fail('Usage: worca remove <name>');
  const { removeProjectChecked } = await import('../core/project-remove.mjs');
  let removed;
  try {
    removed = await removeProjectChecked(name);
  } catch (err) {
    if (err?.code === 'PROJECT_BUSY') { process.stderr.write(`worca: ${err.message}\n`); return 1; }
    if (err?.code === 'DELETE_FOLDER_REQUIRED') {
      process.stderr.write(`worca: Worca made the folder of "${err.row.name}" (${err.row.path}), and removing the project deletes it with every `
        + 'file in it. Remove it in the app (Projects), which asks you to confirm.\n');
      return 1;
    }
    throw err;
  }
  if (!removed.row) {
    out(`No project named "${name}"`);
    return 1;
  }
  out(`Removed project "${name}"`);
  if (removed.cancelled) out(`Its schedules and scheduled runs were cancelled (${removed.cancelled}).`);
  return 0;
}

async function cmdDoctor() {
  const { reconcileStaleRunning } = await import('../core/runs/run-ownership.mjs');
  const { runRootSweepLookups, legacySweepLookups } = await import('../core/runs/run-lookup.mjs');
  const { sweepRunRoots, sweepLegacyWorktreesAll } = await import('../core/worktree.mjs');
  const { worcaHome } = await import('../core/projects.mjs');
  const { runRootMode } = await import('../core/settings.mjs');
  try {
    const { reconciled } = reconcileStaleRunning({ liveIds: [] });
    out(`reconciled ${reconciled} stale running record(s) -> interrupted`);
  } catch (err) {
    process.stderr.write(`worca doctor: reconcile failed: ${err?.message || err}\n`);
  }
  try {
    const { sweepV1Runs } = await import('../core/db.mjs');
    const swept = sweepV1Runs();
    if (swept.length) out(`retired ${swept.length} run(s) paused on the v1 engine`);
  } catch (err) {
    process.stderr.write(`worca doctor: v1-run sweep failed: ${err?.message || err}\n`);
  }
  try {
    const { getDb } = await import('../core/db.mjs');
    const { closeOldShaperWork, removeClosedFeatureFiles, oldShaperClosedText } = await import('../core/migrations/old-shaper.mjs');
    const db = getDb();
    let rec = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      rec = closeOldShaperWork(db);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }
    // Why: Only after the COMMIT: a rollback brings the rows back, but not the deleted folders.
    const removed = removeClosedFeatureFiles(db);
    const pieces = rec ? rec.features.length + rec.runs.length + rec.tickets.length + rec.schedules.length : 0;
    out(!rec ? 'old Shaper work: none' : pieces ? `closed ${pieces} piece(s) of old Shaper work` : oldShaperClosedText(rec));
    if (removed) out(`removed ${removed} folder(s) of staged files`);
  } catch (err) {
    process.stderr.write(`worca doctor: old Shaper check failed: ${err?.message || err}\n`);
  }
  try {
    const res = await sweepRunRoots({
      worcaHome: worcaHome(),
      ...runRootSweepLookups(),
      log: (level, msg) => out(level === 'warn' ? c('yellow', msg) : msg),
    });
    out(`run roots: kept ${res.keep.length}, removed ${res.removed.length}, `
      + `quarantined ${res.quarantined.length}, skipped ${res.failed.length}`);
    for (const w of res.warnings) out(c('yellow', `  ! ${w}`));
    if (res.failed.length) {
      out(c('yellow', `${res.failed.length} run root(s) could not be classified and were left untouched.`));
    }
  } catch (err) {
    process.stderr.write(`worca doctor: run-root sweep failed: ${err?.message || err}\n`);
  }
  try {
    const { sweepAskWorktrees } = await import('../core/ask/worktrees.mjs');
    const res = await sweepAskWorktrees({ log: (level, msg) => out(level === 'warn' ? c('yellow', msg) : msg) });
    out(`ask worktrees: removed ${res.removedDirs} orphan dir(s), dropped ${res.prunedRows} stale row(s), skipped ${res.failed}`);
  } catch (err) {
    process.stderr.write(`worca doctor: ask-worktree sweep failed: ${err?.message || err}\n`);
  }
  try {
    const { spawnHelperStatus, spawnHelperDoctorLine } = await import('../core/terminal/pty.mjs');
    let ptyDir = null;
    try { ptyDir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json')); } catch {}
    if (!ptyDir) out('node-pty: not installed (the web UI terminal uses plain pipes; docs/terminal.md)');
    else {
      const line = spawnHelperDoctorLine(spawnHelperStatus(ptyDir));
      out(/NOT executable/.test(line) ? c('yellow', line) : line);
    }
  } catch (err) {
    process.stderr.write(`worca doctor: spawn-helper check failed: ${err?.message || err}\n`);
  }
  try {
    const { pickShell, shellDoctorLine } = await import('../core/terminal/shell.mjs');
    const line = shellDoctorLine(pickShell());
    out(/no command blocks/.test(line) ? c('yellow', line) : line);
  } catch (err) {
    process.stderr.write(`worca doctor: terminal shell check failed: ${err?.message || err}\n`);
  }
  try {
    const { secretVaultEnabled, vaultInUse } = await import('../core/secrets/flag.mjs');
    const { vaultUnavailableHere, DOCTOR_CONTAINER_LINE } = await import('../core/secrets/place.mjs');
    if (vaultUnavailableHere()) out(DOCTOR_CONTAINER_LINE);
    else if (!vaultInUse()) out('secrets: config files (the secret vault is off)');
    else {
      const { secretsStatus, doctorLine, VAULT_OFF_LINE } = await import('../core/secrets/status.mjs');
      const st = await secretsStatus();
      const { text, warn } = doctorLine(st);
      out(warn ? c('yellow', text) : text);
      if (!secretVaultEnabled() && st.vault !== 'none') out(VAULT_OFF_LINE);
    }
  } catch {
    process.stderr.write('worca doctor: secrets check failed\n');
  }
  try {
    const mode = runRootMode();
    if (mode !== 'detached') {
      out(`legacy worktrees: skipped (run-root mode is "${mode}"; that base holds every live and paused run)`);
      return 0;
    }
    const projects = await listProjects();
    const res = await sweepLegacyWorktreesAll(projects.map((p) => p.path), {
      mode,
      ...legacySweepLookups(),
      log: (level, msg) => out(level === 'warn' ? c('yellow', msg) : msg),
    });
    out(`legacy worktrees: kept ${res.keep.length}, removed ${res.removed.length}, `
      + `quarantined ${res.quarantined.length}, skipped ${res.failed.length} `
      + `across ${res.projects} project(s)`);
    for (const w of res.warnings) out(c('yellow', `  ! ${w}`));
    if (res.failed.length) {
      out(c('yellow', `${res.failed.length} legacy worktree(s) could not be classified and were left untouched.`));
    }
  } catch (err) {
    process.stderr.write(`worca doctor: legacy worktree sweep failed: ${err?.message || err}\n`);
  }
  return 0;
}

async function cmdFlags(argv) {
  const { listFlags, setFlags } = await import('../core/flags.mjs');
  const [verb = 'list', key, ...extra] = argv;
  const show = () => {
    for (const f of listFlags()) out(`${f.key}\t${f.on ? 'on' : 'off'}\t${f.stage}\t${f.locked ? 'locked by WORCA_FLAGS' : f.source}`);
  };
  const usage = 'Usage: worca flags [list] | on <key> | off <key> | reset [<key>]';
  if (extra.length) fail(usage);
  if (verb === 'list') { if (key) fail(usage); show(); return 0; }
  let patch = null;
  if ((verb === 'on' || verb === 'off') && key) patch = { [key]: verb === 'on' };
  else if (verb === 'reset') patch = key ? { [key]: null } : Object.fromEntries(listFlags().filter((f) => !f.locked).map((f) => [f.key, null]));
  if (!patch) fail(usage);
  try { await setFlags(patch); } catch (err) { fail(err && err.message ? err.message : String(err)); }
  show();
  return 0;
}

async function cmdResume(argv) {
  const a = flagArgs(argv, {
    value: ['--reason', '--engine', '--model', '--effort', '--confirm-model'],
    bool: ['--mock', '--yes', '--non-interactive', '--ignore-cost-cap', '--past-team-cap', '--allow-unguarded-engine'],
  }, () => {});
  const id = (a._[0] || '').trim();
  if (!id) {
    process.stderr.write('usage: worca resume <pipelineId> [--mock] [--yes] [--engine <name>] [--model <id> [--effort <e>]] [--confirm-model <id>] [--allow-unguarded-engine] [--ignore-cost-cap] [--past-team-cap [--reason "<why>"]]\n');
    return 1;
  }
  const mock = !!a.mock;
  const auto = !!(a.yes || a['non-interactive']);
  const ignoreCap = !!a['ignore-cost-cap'];
  const pastTeamCap = !!a['past-team-cap'];
  const policyReason = a.reason ?? null;
  const engine = a.engine ?? null;
  const allowUnguardedEngine = !!a['allow-unguarded-engine'];

  const model = (a.model ?? '').trim();
  const effort = (a.effort ?? '').trim();
  if ('model' in a && !model) { process.stderr.write('worca resume: --model needs a model id\n'); return 1; }
  const confirmModel = (a['confirm-model'] ?? '').trim();
  if ('confirm-model' in a && !confirmModel) { process.stderr.write('worca resume: --confirm-model needs a model id\n'); return 1; }
  if (mock) process.env.WORCA_MOCK = '1';

  const { readPipelineForResume, reconcileStaleRunning } = await import('../core/runs/run-ownership.mjs');
  try {
    const { reconciled } = reconcileStaleRunning({ liveIds: [] });
    if (reconciled) process.stdout.write(`reaped ${reconciled} interrupted pipeline(s)\n`);
  } catch {}
  const saved = readPipelineForResume(id);
  if (!saved) {
    process.stderr.write(`pipeline ${id} not found\n`);
    return 1;
  }
  if (workModeOfRow(saved.row) === 'git' && !(await gitState()).available) { process.stderr.write(`worca: ${GIT_MISSING.message}\n`); return 1; }
  if (saved.row.is_test) {
    process.stderr.write(`pipeline ${id}: a test try cannot be resumed: finish the rest from its test\n`);
    return 1;
  }
  if (saved.row.status !== 'paused' && saved.row.status !== 'interrupted') {
    process.stderr.write(`pipeline ${id} is "${saved.row.status}", not resumable (paused/interrupted only)\n`);
    return 1;
  }
  if (!saved.resumePoint) {
    process.stderr.write(`pipeline ${id} has no resume point\n`);
    return 1;
  }
  if (saved.resumePoint.version !== 2) {
    const { V1_RUN_RETIRED } = await import('../core/db.mjs');
    process.stderr.write(`worca resume: ${V1_RUN_RETIRED}\n`);
    return 2;
  }
  try {
    const { sweepV1Runs } = await import('../core/db.mjs');
    const swept = sweepV1Runs();
    if (swept.length) out(`retired ${swept.length} run(s) paused on the v1 engine`);
  } catch {}
  if (saved.row.archived_at) {
    process.stderr.write('worca resume: pipeline is archived\n');
    return 1;
  }
  if (confirmModel) {
    const { checkConfirmModel } = await import('../core/model-guard.mjs');
    const refusal = checkConfirmModel(saved.resumePoint, { confirmModel, ...(model ? { model } : {}) });
    if (refusal) { process.stderr.write(`worca resume: ${refusal.body.error}\n`); return 1; }
  }
  if (model) {
    const { catalogHasModel, modelRunsOn, enginesOfModel } = await import('../core/config.mjs');
    const target = engine || saved.resumePoint?.claude?.engine || 'claude';
    if (!catalogHasModel(model)) { process.stderr.write(`worca resume: unknown model "${model}"; add it to the catalog first\n`); return 1; }
    if (modelRunsOn(model, target) === false) {
      process.stderr.write(`worca resume: model "${model}" runs on ${(enginesOfModel(model) || []).join(' or ')}, not on ${target}\n`);
      return 1;
    }
  }
  const { setCostCapOverride, readCostCapOverride } = await import('../core/cost-budget.mjs');
  const { checkBudget, checkTeamTotal } = await import('../core/run-start-checks.mjs');
  const { budget, blocked } = checkBudget();
  if (blocked) {
    process.stderr.write(`worca: total cost limit reached: ${budgetRefusalDetail(budget)}. `
      + 'Raise it: worca config set totalCostLimitUsd <usd>\n');
    return 1;
  }

  const spentSoFar = Number(saved.row.total_cost_usd || 0);
  if (budget.pipelineLimitUsd != null && spentSoFar >= budget.pipelineLimitUsd
      && !ignoreCap && !readCostCapOverride(id)) {
    process.stderr.write(`worca: pipeline cost limit reached: ${fmtUsd(spentSoFar, { round: 'fixed' })} spent `
      + `>= ${fmtUsd(budget.pipelineLimitUsd, { round: 'fixed' })} cap. Resume anyway: worca resume ${id} --ignore-cost-cap\n`);
    return 1;
  }

  const { ResumeError, resumeTargetDirs } = await import('../core/run-resume.mjs');
  let projectDir; let workspace;
  try {
    ({ projectDir, workspace } = await resumeTargetDirs(saved, { cwdFallback: true, cwd: process.cwd() }));
  } catch (err) {
    if (!(err instanceof ResumeError)) throw err;
    process.stderr.write(`worca resume: ${err.body.error || err.message}\n`);
    return 1;
  }

  {
    const { checkTeamPipelineGate } = await import('../core/policy/gate.mjs');
    const { teamRunDiscover } = await import('../core/git-free/team-repo.mjs');
    const target = workspace ? { workspaceId: workspace.id } : { projectDir };
    const totalGate = await checkTeamTotal(target, { pastTeamCap, reason: policyReason, unattended: auto, discover: teamRunDiscover(workModeOfRow(saved.row), projectDir) });
    if (totalGate.blocked) {
      process.stderr.write(`worca: ${totalGate.error}. ${totalGate.code === 'reason_required' ? 'Add --reason "<why>".' : `Continue: worca resume ${id} --past-team-cap [--reason "<why>"]`}\n`);
      return 1;
    }
    const pipeGate = checkTeamPipelineGate(totalGate.caps, { pipelineId: id, spentSoFar, pastTeamCap, reason: policyReason, unattended: auto });
    if (pipeGate.blocked) {
      process.stderr.write(`worca: ${pipeGate.error}. ${pipeGate.code === 'reason_required' ? 'Add --reason "<why>".' : `Continue: worca resume ${id} --past-team-cap [--reason "<why>"]`}\n`);
      return 1;
    }
  }

  const { createOrchestratorFor } = await import('../core/engine-select.mjs');
  const orch = await createOrchestratorFor({
    projectDir,
    ...(workspace ? { workspace } : {}),
    claude: { mock, ...(engine ? { engine } : {}), ...(allowUnguardedEngine ? { allowUnguardedEngine: true } : {}), ...(model ? { model, ...(effort ? { effort } : {}), modelForAll: true } : {}) },
    auto,
    resume: saved,
    ...(confirmModel ? { confirmModel } : {}),
  });
  const branch = saved.row.branch ? JSON.parse(saved.row.branch) : null;
  if (branch?.worktreeDir && !existsSync(branch.worktreeDir)) {
    process.stderr.write(`worca resume: worktree missing: ${branch.worktreeDir}\n`);
    return 1;
  }
  if (branch?.workMode === 'folder' && branch.copyDir && !existsSync(branch.copyDir)) {
    process.stderr.write(`worca resume: copy missing: ${branch.copyDir}\n`);
    return 1;
  }
  const engineRefusal = await orch.engineResumeRefusal();
  if (engineRefusal) { process.stderr.write(`worca resume: ${engineRefusal.error}\n`); return 1; }
  const execRefusal = orch.execEnvStartRefusal();
  if (execRefusal) { process.stderr.write(`worca resume: ${execRefusal}\n`); return 1; }
  if (ignoreCap) setCostCapOverride(id);
  let code;
  try {
    code = await attachAndDrive(orch, { auto }, () => orch.resume(), { out, c, fail });
  } catch (err) {
    if (err?.code !== 'RESUME_CLAIM_LOST') throw err;
    process.stderr.write(err.rowStatus === 'running'
      ? `worca resume: ${id} is already being resumed (it is running)\n`
      : `worca resume: ${id} is no longer resumable (it is ${err.rowStatus})\n`);
    return 1;
  }
  await drainTeamPushes();
  return code;
}

const HERE = { add: cmdAdd, list: cmdList, remove: cmdRemove, resume: cmdResume, doctor: cmdDoctor, flags: cmdFlags, ui: cmdUi, readiness: cmdReadiness };

async function main() {
  const argv = process.argv.slice(2);
  const name = COMMANDS.has(argv[0]) ? argv[0] : '';
  const rest = name ? argv.slice(1) : argv;
  const command = COMMANDS.get(name);
  const run = async () => (HERE[name] || await command.load())(rest, { out, c, fail });
  if (command.standalone) return run();
  sealEgressSecret();
  tightenSettingsFileMode();
  warnSettingsProblem();
  await migrateCorporateProxyFlag();
  await migrateSecretVaultFlag();
  const startsVault = command.primesVault;
  if (startsVault) {
    const { startSecretVault, vaultFilePresent } = await import('../core/secrets/flag.mjs');
    const { detectDeployment } = await import('../core/deployment.mjs');
    const { isRemoteMode, readRemoteAccessConfig } = await import('../core/remote-access.mjs');
    const started = await startSecretVault({ reason: 'cli', deployment: detectDeployment(process.env, { remoteMode: isRemoteMode(readRemoteAccessConfig(process.env)) }) });
    if (started.state !== 'off' || vaultFilePresent()) {
      const { readNotice } = await import('../core/secrets/notice.mjs');
      const notice = readNotice();
      if (notice) {
        const { noticeLines } = await import('../shared/secrets-notice.mjs');
        process.stderr.write(noticeLines(notice, { surface: 'cli' }).join('\n') + '\n');
      }
    }
  }
  let fetchProxy = null;
  if (command.egress) {
    try {
      const egress = await startLiveEgress({ unref: true, vaultSettled: startsVault, log: (l) => process.stderr.write(`worca: egress: ${l}\n`),
        onEnvChange: () => { fetchProxy = reinstallEnvProxy(fetchProxy); } });
      const egressLine = egressNotice(egress.current());
      if (egressLine && (egressLine.level === 'warn' || egressLine.text.startsWith('Corporate proxy:'))) process.stderr.write(`worca: ${egressLine.text}\n`);
    } catch (err) {
      process.stderr.write(`worca: outbound network policy: the policy proxy could not start (${err && err.message ? err.message : err})\n`);
      return 78;
    }
  }
  fetchProxy = useEnvProxy();
  const proxyLine = proxyNotice(fetchProxy);
  if (proxyLine?.level === 'warn') process.stderr.write(`worca: ${proxyLine.text}\n`);
  const uiFlag = argv.includes('--ui');
  if (command.git && !uiFlag) await gitState();
  if (!name && uiFlag) return cmdUi(argv.filter((t) => t !== '--ui'));
  return command.flushBeforeExit ? flushed(run()) : run();
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((err) => {
    process.stderr.write(`worca: fatal: ${err?.code === 'JSON_UNREADABLE' ? err.message : err?.stack || err?.message || err}\n`);
    process.exit(1);
  });
