#!/usr/bin/env node
// src/cli/worca-cc.mjs
//
// CLI entry point. Checks the Node version and the installed packages, answers -v/-V/--version (also the bare word
// `version`), gets the process ready for the command (the settings, the secret vault, the outbound proxy, git) and runs
// it. commands.mjs lists the commands and what each one needs. The small ones and `worca ui` (--ui is an alias of
// `ui start`; see cmdUi) are here, the others have a file each; a line with no subcommand is a run (bare-run.mjs).
//
// ESM, no external dependencies.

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
import { sealEgressSecret, egressSecretChildEnv } from '../core/egress-sidecar-client.mjs';
import {
  DEFAULT_UI_HOST, DEFAULT_UI_PORT, probeUi, stopUi, readUiInstance, uiUrl, waitForUiState,
} from '../core/ui-instance.mjs';
import { useEnvProxy, reinstallEnvProxy, proxyNotice } from '../core/env-proxy.mjs';
import { startLiveEgress, egressNotice } from '../core/egress-policy.mjs';
import { gitState, GIT_MISSING } from '../core/git-available.mjs';
import { workModeOfRow } from '../core/project-kind.mjs';
// Why: npm replaces these files in an update: a later import() would load the new version's code.
import { superviseUi } from '../core/ui-supervisor.mjs';
import { SUPERVISOR_ENV, DRY_RUN_ENV, runNpmInstall, readUpdateRecord, writeUpdateRecord } from '../core/ui-update.mjs';
import { envOptIn } from '../core/model-env.mjs';

// ── node:sqlite runtime guard + warning filter ──────────────────────────────────
// Drop ONLY the one-time ExperimentalWarning emitted by node:sqlite (the module is
// stable enough for our use but still flagged experimental). Everything else (deprec-
// ations, etc.) is re-printed unchanged. Belt-and-suspenders with the npm scripts'
// --disable-warning=ExperimentalWarning (the primary suppressor): this filter is the
// direct-bin fallback. We removeAllListeners('warning') FIRST so Node's default
// printer no longer fires (a bare listener would NOT suppress the warning and would
// double-print every OTHER warning), then attach our single filtering listener.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  process.stderr.write(`${w?.stack || w?.message || w}\n`);
});
// ── --version ──────────────────────────────────────────────────────────────────
// Answered BEFORE the Node preflight and before any flag validation: "which worca is
// this?" is the first question asked when something else is broken, so it must work
// on an unsupported Node and alongside an otherwise-bad command line. The bare word
// `version` is only honoured in the subcommand slot (like `help`); the flags anywhere.
// Output is the GNU/gh/go form, `<prog> <semver>`, on stdout, exit 0.
const PKG_VERSION = createRequire(import.meta.url)('../../package.json').version;
const VERSION_FLAGS = new Set(['-v', '-V', '--version']);
if (process.argv[2] === 'version' || process.argv.slice(2).some((a) => VERSION_FLAGS.has(a))) {
  process.stdout.write(`worca ${PKG_VERSION}\n`);
  process.exit(0);
}
// Fail fast on an unsupported Node / missing node:sqlite BEFORE any DB is opened.
preflightNode();
// Why: Checked before any command: `ui restart` would stop a working UI and then fail to start it.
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

// ── terminal rendering ───────────────────────────────────────────────────────────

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

// ── subcommands ──────────────────────────────────────────────────────────────────

// ── web UI lifecycle ─────────────────────────────────────────────────────────────
//
// The UI is a singleton over the machine-wide store, so `worca ui` never blindly
// binds: it probes the port first (src/core/ui-instance.mjs). A Worca UI already
// answering there is the EXPECTED state — print where it is and how to restart
// it, exit 0. Only a port held by some other program is an error (exit 1).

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

/** Bind/probe port for a `worca ui` verb: --port > (instance file) > PORT env > default. */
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

/** Best-effort `open`/`start`/`xdg-open`; never throws, never keeps the CLI alive. */
function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    // Why: With no opener installed (a server without xdg-open) the spawn error would crash `worca ui`.
    p.on('error', () => {});
    p.unref();
  } catch { /* no browser opener on this box — the URL is printed anyway */ }
}

/** Spawn ui/server.mjs on `port` and inherit its stdio; on an update exit, install and start it again (superviseUi). Resolves with its exit code. */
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
  // A UI started earlier on some OTHER port is worth a note, not a refusal.
  const inst = readUiInstance();
  if (inst && inst.port !== port) {
    const other = await probeUi({ host: inst.host, port: inst.port });
    if (other.state === 'worca') out(c('gray', `Note: another Worca UI is running at ${uiUrl({ host: inst.host, port: inst.port })}`));
  }

  const server = join(REPO_ROOT, 'ui', 'server.mjs');
  out(c('cyan', `Starting Worca UI on ${url}`));
  if (effectiveDebugSpawn().enabled) out(c('gray', `  node ${server}`));
  const env = { ...process.env, PORT: String(port), [SUPERVISOR_ENV]: String(process.pid) };   // the server checks it against its ppid
  // main() sealed the egress sidecar's secret out of process.env; the server needs it for the sidecar API and seals it again.
  Object.assign(env, egressSecretChildEnv());
  if (a.mock) env.WORCA_MOCK = '1';
  let child = null;
  const ac = new AbortController();
  // Hand a stop to the server and wait for it (B2). In a container this process is what tini
  // signals (tini -> entrypoint -> `worca ui`), and without a handler Node exited at once on
  // SIGTERM: the server never saw the stop, so it neither paused its runs nor shut down cleanly.
  // Forwarding is safe twice over: a terminal's Ctrl+C already reaches the server too, and the
  // server's shutdown runs once. During an install there is no child: the signal aborts npm
  // instead, and the loop ends.
  // Why: During an update there is no server to signal: only this abort ends the npm install and the loop.
  const forward = (sig) => () => { ac.abort(); if (child) { try { child.kill(sig); } catch { /* already gone */ } } };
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

/** Stop the UI on the resolved port. Idempotent: "not running" exits 0. */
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

/** `worca ui [start|stop|restart|status|help] [--port <n>] [--open] [--mock]` */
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
    // Pin the port stop resolved (possibly from the instance file) so start reuses it.
    const { port } = resolveUiPort(a, { preferInstanceFile: true });
    a.port = String(port);
    const code = await uiStop(a, { quiet: true });
    if (code !== 0) return code;
    return uiStart(a);
  }
  return uiStart(a);
}

// ── project registry subcommands ──────────────────────────────────────────────

/** Parse a tiny argv slice for the `add` subcommand. Supports --path/--path=<dir> and
 *  --clone <url> [--branch <b>] [--name <folder>]. */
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

/** After `worca add`: one line when origin already has a worca-memory branch (team memory E10). It only says so —
 *  the switch stays off — and never fails the add (detectTeamMemory never throws; bounded at 10 s). */
async function teamMemoryHint(dir) {
  try {
    const { detectTeamMemory } = await import('../core/memory-team.mjs');
    if (await detectTeamMemory(dir) !== true) return;
    const here = resolve(process.cwd()) === resolve(dir);
    out(`team memory is available for this repo: \`worca memory team on${here ? '' : ` --project ${JSON.stringify(dir)}`}\``);
  } catch { /* a hint never blocks `worca add` */ }
}

/** `worca add --clone`: the same path as the UI's Clone from URL (src/core/clone-project.mjs). */
async function cmdAddClone(clone, positionalName) {
  const { cloneProject } = await import('../core/clone-project.mjs');
  const { getProjectsRoot } = await import('../core/settings.mjs');
  try {
    out(`Cloning ${clone.url} …`);
    const { project } = await cloneProject({ url: clone.url, branch: clone.branch, name: clone.name || positionalName || null },
      { projectsRoot: getProjectsRoot(), listProjects, addProject });
    out(`Added project "${project.name}" -> ${project.path}`);
    const { projectAddedWork } = await import('../core/project-added.mjs');   // the app's post-add work; it never throws
    await projectAddedWork(project.path, { vcs: getProjectByPath(project.path)?.vcs });
    await teamMemoryHint(project.path);
    return 0;
  } catch (err) {
    process.stderr.write(`worca: ${err?.message || err}${err?.code ? ` (${err.code})` : ''}\n`);
    return 1;
  }
}

async function cmdAdd(argv) {
  const { name: rawName, path: rawPath, clone } = parseAddArgs(argv);
  if (clone) return cmdAddClone(clone, rawName);
  // Always route through normalizeProjectPath so display, storage, and
  // basename() all see exactly the same string addProject will persist.
  const target = normalizeProjectPath(rawPath) || resolve(process.cwd());
  const typedName = rawName && rawName.trim();
  const name = typedName || basename(target);
  try {
    await addProject({ name, path: target });
    out(`Added project "${name}" -> ${target}`);
    // What the app runs after an add (team metrics and policy discovery for a Git project, its readiness), awaited:
    // CLI-only machines have no hourly loop, and a teammate's team branches must be seen without the UI server.
    // It never throws, so nothing here blocks `worca add`.
    const { projectAddedWork } = await import('../core/project-added.mjs');
    await projectAddedWork(target, { vcs: getProjectByPath(target)?.vcs });
    await teamMemoryHint(target);
    return 0;
  } catch (err) {
    // Another project has the folder's own name: whoever typed no name is told how to give one. Not when this path is
    // registered (its key is; the same folder typed in another spelling can be added): no name helps there.
    const nameTaken = !typedName && /already exists$/.test(err?.message || '')
      && !(await listProjects()).some((p) => p.key === projectKey(target));
    const again = nameTaken ? `; pick another name: \`worca add <name>${rawPath ? ` --path ${JSON.stringify(target)}` : ''}\`` : '';
    process.stderr.write(`worca: ${err?.message || err}${again}\n`);
    return 1;
  }
}

/**
 * `worca readiness` — evaluate how ready a repo is for agent runs on the tools it uses (the run engine, run
 * history, tool files, the project's readiness.tools; or each --engine given). Prints what was judged, the result
 * and one line per failing check with its fix (or the final report with --json). Exit 0 ready/partial,
 * 2 not-ready (or any failing blocker), 1 error or unknown. WORCA_READINESS=0 turns the feature off unless --force.
 */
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

  const { evaluateReadiness, readinessEnabled } = await import('../core/repo-readiness/evaluate.mjs');
  if (!opts.force && !readinessEnabled()) {
    out('Agent readiness checks are disabled (WORCA_READINESS=0). Use --force to run them anyway.');
    return 0;
  }
  const { buildReport, summaryOf } = await import('../core/repo-readiness/report.mjs');
  const { usedEngines } = await import('../core/repo-readiness/used.mjs');
  const { usageInputs } = await import('../core/repo-readiness/cache.mjs');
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
    // A path (or the cwd) of a registered project is that project, so a Folder project keeps folder mode.
    dir = resolve(opts.project || process.cwd());
    const byPath = getProjectByPath(dir);
    if (byPath) ({ path: dir, name, key, vcs } = byPath);
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return err(`project not found: ${opts.project || dir} (not a registered project or an existing directory)`);
  name = name || basename(dir);
  key = key || projectKey(dir);

  let base;
  try {
    // A registered Folder project runs on a copy of the folder: no git runs in it (an unregistered folder keeps git mode).
    const { effectiveWorkMode } = await import('../core/project-kind.mjs');
    const { gitState } = await import('../core/git-available.mjs');
    const folder = vcs !== null && effectiveWorkMode(vcs, (await gitState()).available) === 'folder';
    base = await evaluateReadiness({ dir, projectKey: key, ignore: readinessIgnore({ projectDir: dir, projectKey: key }), timeoutMs: 8000, folder });
  } catch (e) {
    return err(e?.message || String(e));
  }

  const engineNames = Object.keys(base.engines);
  const unknownEngine = opts.engines.find((e) => !engineNames.includes(e));
  if (unknownEngine) return err(`unknown engine "${unknownEngine}" (known: ${engineNames.join(', ')})`);
  const usage = opts.engines.length
    ? Object.fromEntries(engineNames.map((n) => [n, { used: opts.engines.includes(n), setting: 'used', detected: false, reasons: [{ kind: 'setting', text: '--engine' }] }]))
    : usedEngines({
      engines: engineNames, files: base.files,
      ...usageInputs({ projectKey: key, projectDir: dir, runEngine: resolveRunEngine({ projectDir: dir, projectKey: key }).engine || 'claude' }),
    });
  const report = buildReport(base, usage);
  const judged = engineNames.filter((n) => report.engines[n].used);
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
  // The app's rule (src/core/project-remove.mjs): refused while a run of the project is going or parked (a paused run
  // whose project is gone can never be resumed), and its schedules go with it. A folder Worca made is removed in the
  // app, whose confirm names the folder it deletes.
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

/**
 * `worca doctor` — reconcile crashed runs, then sweep `<worcaHome>/runs/*`
 * (§8.12), then sweep the LEGACY `<projectDir>/.worca-cc/worktrees/*` base of every
 * registered project (§6 Phase 7). This is what keeps a CLI-only user (who never
 * boots ui/server.mjs) from accumulating crashed-run roots — and leftovers from the
 * flip to detached run roots — forever. Prints keep/remove/quarantine dispositions
 * and always exits 0 — it is a report, not a gate.
 *
 * Ordering is PINNED (same as the server's bootMaintenance): reconcile FIRST so every
 * stale `running` row is already `interrupted` (a status BOTH sweeps' keep-set
 * protects), then the run-root sweep, then the legacy one.
 */
async function cmdDoctor() {
  const { reconcileStaleRunning } = await import('../core/runs/run-ownership.mjs');
  const { runRootSweepLookups, legacySweepLookups } = await import('../core/runs/run-lookup.mjs');
  const { sweepRunRoots, sweepLegacyWorktreesAll } = await import('../core/worktree.mjs');
  const { worcaHome } = await import('../core/projects.mjs');
  const { runRootMode } = await import('../core/settings.mjs');
  try {
    const { reconciled } = reconcileStaleRunning({ liveIds: [] }); // CLI owns no live runs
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
    // Plan 08, C7: the ladder's step, run here too (a database stamped past 116 by another checkout never ran it), then
    // the staged files of the features it closed. One transaction: a failure leaves nothing half closed. The folders go
    // only after the COMMIT: a rolled-back step must not lose them.
    const { getDb } = await import('../core/db.mjs');
    const { closeOldShaperWork, removeClosedFeatureFiles, oldShaperClosedText } = await import('../core/migrations/old-shaper.mjs');
    const db = getDb();
    let rec = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      rec = closeOldShaperWork(db);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* the throw below is the report */ }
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
    // The injected callbacks THROW on a DB failure instead of reporting "no row"
    // (runs/run-lookup.mjs#runRootSweepLookups); the sweep records each throw in `failed`
    // and leaves that run root untouched, so a broken sqlite file can never be read
    // as "every run was deleted, reclaim them all".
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
  // P4: BEFORE the legacy return 0 — that block short-circuits the whole function
  // whenever the effective mode is not `detached` (the default), so an ask-worktree
  // sweep appended after it would never run for most users.
  try {
    const { sweepAskWorktrees } = await import('../core/ask/worktrees.mjs');
    const res = await sweepAskWorktrees({ log: (level, msg) => out(level === 'warn' ? c('yellow', msg) : msg) });
    out(`ask worktrees: removed ${res.removedDirs} orphan dir(s), dropped ${res.prunedRows} stale row(s), skipped ${res.failed}`);
  } catch (err) {
    process.stderr.write(`worca doctor: ask-worktree sweep failed: ${err?.message || err}\n`);
  }
  // node-pty powers only the web UI's terminal pane (and Ask Worca's commands in it).
  // Report-only: the server fixes the exec bit itself on the first terminal open
  // (pty.mjs#ensureSpawnHelper); doctor never chmods, it prints the exact fix.
  // BEFORE the legacy block for the same reason as the ask-worktree sweep above.
  try {
    const { spawnHelperStatus, spawnHelperDoctorLine } = await import('../core/terminal/pty.mjs');
    let ptyDir = null;
    try { ptyDir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json')); } catch { /* optional dependency not installed */ }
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
  // The secret vault's OS key store: no vault or store module while the vault is not in use (the setting off and no
  // vault file left). Read-only, and a warning never changes the exit code.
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
    // A TOTAL no-op while the effective mode is `legacy`: those paths hold every live
    // and every paused run, so sweeping them would make the documented §10 rollback
    // self-destroying. The mode is read ONCE here, so the legacy default costs not
    // even a DB read.
    const mode = runRootMode();
    if (mode !== 'detached') {
      out(`legacy worktrees: skipped (run-root mode is "${mode}"; that base holds every live and paused run)`);
      return 0;
    }
    const projects = await listProjects();
    // legacySweepLookups THROWS on a DB failure instead of reporting "no row", so a
    // broken sqlite file skips the whole sweep (caught below) rather than reading
    // every worktree of every project as row-less.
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

/** `worca flags` — list / turn on / turn off / reset the feature flags (docs/feature-flags.md).
 *  Thin over src/core/flags.mjs (the same setter as PATCH /api/flags; open tabs pick the change up on
 *  their next load or reconnect). Exit codes: 0 ok, 2 usage, unknown key or WORCA_FLAGS-locked (fail()). */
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

/** `worca resume <pipelineId>` — continue a paused pipeline from its resume point. */
async function cmdResume(argv) {
  // An unknown flag is ignored, and so is a switch with a value (`--ignore-cost-cap=false` must not lift the cap). A flag
  // given without its value keeps its key, so the two model checks below can refuse it.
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
  // --model: every remaining step runs on it (a usage limit spent on the provider the steps were on).
  const model = (a.model ?? '').trim();
  const effort = (a.effort ?? '').trim();
  if ('model' in a && !model) { process.stderr.write('worca resume: --model needs a model id\n'); return 1; }
  // #1450 --confirm-model: "Continue on <model>" for a run paused waiting to confirm a premium model (POST /api/resume confirmModel).
  const confirmModel = (a['confirm-model'] ?? '').trim();
  if ('confirm-model' in a && !confirmModel) { process.stderr.write('worca resume: --confirm-model needs a model id\n'); return 1; }
  if (mock) process.env.WORCA_MOCK = '1';

  const { readPipelineForResume, reconcileStaleRunning } = await import('../core/runs/run-ownership.mjs');
  try {
    const { reconciled } = reconcileStaleRunning({ liveIds: [] }); // CLI owns no live runs
    if (reconciled) process.stdout.write(`reaped ${reconciled} interrupted pipeline(s)\n`);
  } catch { /* best-effort: resume still works if the sweep fails */ }
  const saved = readPipelineForResume(id);
  if (!saved) {
    process.stderr.write(`pipeline ${id} not found\n`);
    return 1;
  }
  if (workModeOfRow(saved.row) === 'git' && !(await gitState()).available) { process.stderr.write(`worca: ${GIT_MISSING.message}\n`); return 1; }
  // Workflow tests 3a (final review round 2): as the server, never resume a try (its key names the person's project).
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
  // The v1 sweep runs AFTER this run's own guards: sweeping FIRST would NULL the
  // point under test, so the caller would read "has no resume point" instead of
  // the honest retirement message above.
  try {
    const { sweepV1Runs } = await import('../core/db.mjs');
    const swept = sweepV1Runs();
    if (swept.length) out(`retired ${swept.length} run(s) paused on the v1 engine`);
  } catch { /* best-effort: resume still works if the sweep fails */ }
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
  // --ignore-cost-cap lifts this check; the override itself is written below, once every
  // refusal has passed and just before the run starts.
  const spentSoFar = Number(saved.row.total_cost_usd || 0);
  if (budget.pipelineLimitUsd != null && spentSoFar >= budget.pipelineLimitUsd
      && !ignoreCap && !readCostCapOverride(id)) {
    process.stderr.write(`worca: pipeline cost limit reached: ${fmtUsd(spentSoFar, { round: 'fixed' })} spent `
      + `>= ${fmtUsd(budget.pipelineLimitUsd, { round: 'fixed' })} cap. Resume anyway: worca resume ${id} --ignore-cost-cap\n`);
    return 1;
  }

  // Where the run resumes: the server's rule (src/core/run-resume.mjs), so what the app refuses (a workspace run whose
  // workspace or a member is gone) is refused here too. The cwd fallback is the CLI's own: the default run flow needs
  // no registration, so the `worca resume <id>` hint it prints must work for bare-cwd runs too.
  const { ResumeError, resumeTargetDirs } = await import('../core/run-resume.mjs');
  let projectDir; let workspace;
  try {
    ({ projectDir, workspace } = await resumeTargetDirs(saved, { cwdFallback: true, cwd: process.cwd() }));
  } catch (err) {
    if (!(err instanceof ResumeError)) throw err;
    process.stderr.write(`worca resume: ${err.body.error || err.message}\n`);
    return 1;
  }

  // Team policy gates (design §7, §12): soft. --past-team-cap records the choice (once per
  // window for the total cap, per run for the pipeline cap); under --yes the harness warns instead.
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
  // Cheap refusals the server also answers before it commits a resume: the run stays paused
  // and nothing is armed. (resume() checks them all again.)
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
    // Another resume or a stop took the row first: nothing ran, so refuse in one plain line.
    process.stderr.write(err.rowStatus === 'running'
      ? `worca resume: ${id} is already being resumed (it is running)\n`
      : `worca resume: ${id} is no longer resumable (it is ${err.rowStatus})\n`);
    return 1;
  }
  await drainTeamPushes();
  return code;
}

// ── main ──────────────────────────────────────────────────────────────────────────

/** The commands that live in this file; every other one is loaded by its row in commands.mjs. */
const HERE = { add: cmdAdd, list: cmdList, remove: cmdRemove, resume: cmdResume, doctor: cmdDoctor, flags: cmdFlags, ui: cmdUi, readiness: cmdReadiness };

async function main() {
  const argv = process.argv.slice(2);
  const name = COMMANDS.has(argv[0]) ? argv[0] : '';   // '' is the bare run
  const rest = name ? argv.slice(1) : argv;
  const command = COMMANDS.get(name);
  const run = async () => (HERE[name] || await command.load())(rest, { out, c, fail });
  // Why: The sidecar reads its secret from the environment: sealed below first, its API would stay off.
  if (command.standalone) return run();
  // Why: Before anything is spawned: every child, an agent too, would inherit the sidecar's secret.
  sealEgressSecret();
  tightenSettingsFileMode();   // settings.json holds provider keys: owner-only (0600) on POSIX, never fatal
  warnSettingsProblem();
  // The graduated flags become settings, once, before anything reads them (the proxy, the secret migration).
  await migrateCorporateProxyFlag();
  await migrateSecretVaultFlag();
  const startsVault = command.primesVault;
  if (startsVault) {
    // The vault key's load and the one-time move of file-stored secrets (local install only), under one deadline;
    // never rejects.
    const { startSecretVault, vaultFilePresent } = await import('../core/secrets/flag.mjs');
    const { detectDeployment } = await import('../core/deployment.mjs');
    const { isRemoteMode, readRemoteAccessConfig } = await import('../core/remote-access.mjs');
    const started = await startSecretVault({ reason: 'cli', deployment: detectDeployment(process.env, { remoteMode: isRemoteMode(readRemoteAccessConfig(process.env)) }) });
    if (started.state !== 'off' || vaultFilePresent()) {
      // D12: the pending message about moved secrets, on stderr only (scripts reading stdout see no change), until acknowledged.
      const { readNotice } = await import('../core/secrets/notice.mjs');
      const notice = readNotice();
      if (notice) {
        const { noticeLines } = await import('../shared/secrets-notice.mjs');
        process.stderr.write(noticeLines(notice, { surface: 'cli' }).join('\n') + '\n');
      }
    }
  }
  // A hosting platform's outbound network policy (src/core/egress-policy.mjs). A command (a pipeline
  // started by hand in the container) runs its own policy proxy, or reuses the one a parent worca put
  // in the environment. commands.mjs says which commands go without, and why.
  // The settings watcher keeps a long run live: a saved networkProxy change swaps its upstream (AC-2.6).
  let fetchProxy = null;
  if (command.egress) {
    try {
      const egress = await startLiveEgress({ unref: true, vaultSettled: startsVault, log: (l) => process.stderr.write(`worca: egress: ${l}\n`),
        // D8: a proxy turned on at runtime: this process's own fetch follows the new HTTPS_PROXY.
        onEnvChange: () => { fetchProxy = reinstallEnvProxy(fetchProxy); } });
      const egressLine = egressNotice(egress.current());
      // Printed once per process, and only by commands that start the proxy (not `ui`, not `proxy`).
      if (egressLine && (egressLine.level === 'warn' || egressLine.text.startsWith('Corporate proxy:'))) process.stderr.write(`worca: ${egressLine.text}\n`);
    } catch (err) {
      process.stderr.write(`worca: outbound network policy: the policy proxy could not start (${err && err.message ? err.message : err})\n`);
      return 78;
    }
  }
  // Outbound calls (pipelines, `worca broker`) honor HTTP(S)_PROXY / NO_PROXY (src/core/env-proxy.mjs).
  // Only problems are printed: stdout belongs to the subcommand (some emit JSON).
  fetchProxy = useEnvProxy();
  const proxyLine = proxyNotice(fetchProxy);
  if (proxyLine?.level === 'warn') process.stderr.write(`worca: ${proxyLine.text}\n`);
  const uiFlag = argv.includes('--ui');
  if (command.git && !uiFlag) await gitState();
  // `worca --ui [...]` is the historical spelling of `worca ui start [...]`; hand the
  // remaining tokens to the ui parser so --port/--open/--mock work with either.
  if (!name && uiFlag) return cmdUi(argv.filter((t) => t !== '--ui'));
  return command.flush ? flushed(run()) : run();
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((err) => {
    process.stderr.write(`worca: fatal: ${err?.code === 'JSON_UNREADABLE' ? err.message : err?.stack || err?.message || err}\n`);
    process.exit(1);
  });
