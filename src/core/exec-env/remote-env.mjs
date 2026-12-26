import { createHash, randomBytes } from 'node:crypto';
import { writeFile, mkdir, rename, rm, stat, readdir, lstat } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { appendRegularFile, readRegularBytes, readRegularText, readRegularTextSync } from '../regular-file.mjs';
import { RemoteChild } from './remote-child.mjs';
import { shq, shellJoin, mkdirsScript } from './shell.mjs';
import { ExecEnvLostError, ExecEnvSyncError, LOST_HINT, EXEC_ENV_CODES } from './index.mjs';
import { SANDBOX_TIMEOUT_MS, HEARTBEAT_MS, SHELL_COMMAND_TIMEOUT_MS, sandboxEnv, sandboxMcpConfig, engineSandbox } from './policy.mjs';
import { ModelRelay, leakedSecret } from './model-relay.mjs';
import { withStreamTimeouts } from '../model-env.mjs';
import { MODEL_CREDENTIAL_ENV_KEYS } from '../broker-guard.mjs';
import { remoteModelRoute, engineModelRoute } from './relay-route.mjs';
import { createRouteMeter, relayUsageTotal } from './relay-usage.mjs';
import { DEFAULT_SECRET_PATHS, isSecretPath } from '../secret-paths.mjs';
import { redactHead, redactLastLines, redactTail } from '../ask/redact.mjs';
import { createSourceBundle, overlayFiles, overlaySecretLines, makeTarGz, walkFiles, applyPatch, patchAlreadyApplied, patchPaths, hostRunChanges, injectedPaths, reviewByName, runFileRefusal, cloneScript, treeScript,
  mergesScript, diffScript, leftOut, removeScript, SNAPSHOT_JS } from './git-transfer.mjs';

export const SCRIPT_SUPPORT_FILES = Object.freeze([
  fileURLToPath(new URL('../graph/script-child.mjs', import.meta.url)),
  fileURLToPath(new URL('../graph/worca_script.py', import.meta.url)),
]);
const RELAY_SCRIPT = fileURLToPath(new URL('./sandbox-relay.mjs', import.meta.url));
const RELAY_NAME = 'model-relay.mjs';
const DEFAULT_HOME = '/home/user';
const DEFAULT_WORK = '/tmp/worca-exec';
const SKIP_NAMES = new Set(['live-log.ndjson']);
const APPEND_ONLY = new Set(['directions.ndjson']);
const SKIP_PREFIX = 'e2b-unapplied-';
const TEMP_MARK = '.e2b-';
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_LABEL = '128 MiB';
const SYNC_BUDGET = Object.freeze({ syncFiles: 20_000, syncBytes: 2 * 1024 ** 3, runBytes: 8 * 1024 ** 3 });
const MAX_SHELL_OUTPUT = 64 * 1024 * 1024;
const mib = (n) => `${Math.round(n / 1024 ** 2)} MiB`;
const list = (ps) => `${ps.slice(0, 5).join(', ')}${ps.length > 5 ? ', and more' : ''}`;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sigOf = (st) => `${st.size}:${st.mtimeMs}`;
const RELAY_MAX_FAILS = 3;
const RELAY_RETRY_MS = 1000;
const RELAY_STICK_MS = 10_000;
const LEAK_KEYS = [...MODEL_CREDENTIAL_ENV_KEYS.filter((k) => k !== 'GOOGLE_APPLICATION_CREDENTIALS'), 'COPILOT_GITHUB_TOKEN', 'CURSOR_AUTH_TOKEN'];
const credentialValues = (env) => LEAK_KEYS.map((k) => env?.[k]).filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim());

export class RemoteExecEnv {
  constructor({ backend, client, environment = null, environmentBuild = null, worktreeDir, pipelineDir, storeRoots = [], mcpConfigPath = null,
    injected = [], refreshPaths = [], syncExcludes = [], supportFiles = SCRIPT_SUPPORT_FILES, metadata, scratchDir,
    log = () => {}, env = process.env, startedAt = Date.now(), onMaxWait = null, onPark = null, onReview = null, onPhase = null, syncBudget = null,
    mcpjsonProjectDir = null, homeDir = homedir(), rebuildHint = backend.rebuildHint ?? null, relayUpstreams = null,
    secretPaths = DEFAULT_SECRET_PATHS, network = null, maxShellOutput = MAX_SHELL_OUTPUT }) {
    Object.assign(this, { backend, client, environment, environmentBuild, worktreeDir, pipelineDir, storeRoots, mcpConfigPath, injected,
      refreshPaths, syncExcludes, supportFiles, metadata, scratchDir, log, env, startedAt, onMaxWait, onPark, onReview, onPhase,
      mcpjsonProjectDir, homeDir, rebuildHint, secretPaths, network });
    this.relayUpstreams = relayUpstreams;
    this.parkedUntil = null;
    this.kind = backend.name; this.label = backend.label; this.title = backend.title;
    this.work = backend.workDir || DEFAULT_WORK;
    this.home = backend.homeDir || DEFAULT_HOME;
    this.sandbox = null; this.sandboxId = null; this.prefix = '';
    this.syncedTree = null; this.baseHead = null; this.lost = null; this.syncFailure = null;
    this._treeFile = join(scratchDir, 'synced-tree');
    this.mcpEnvRefs = [];
    this.activeSpawns = 0;
    this._known = new Map();
    this._uploaded = new Map();
    this._storeOwn = new Set();
    this._inputs = new Set();
    this._dirs = new Set();
    this._trees = new Set();
    this._unseen = new Set();
    this._homeFiles = new Map();
    this._engineFiles = new Set();
    this._excluded = new Set();
    this._clis = new Map();
    this._chain = Promise.resolve();
    this._heartbeat = null; this._patchNo = 0; this._seq = 0;
    this._budget = { ...SYNC_BUDGET, ...(syncBudget || {}) }; this._pulledBytes = 0; this.maxShellOutput = maxShellOutput;
    this._waiting = 0; this._maxWaitMs = 0; this._parked = false; this._held = false; this._maxWaitTimer = null;
    this._tchain = Promise.resolve();
    this.relay = new ModelRelay({ log: (level, text) => this.log(level, text), onDrop: () => this._onRelayDrop() });
    this._relayChain = Promise.resolve(); this._relayFails = 0; this._relayAutoAt = 0; this._closing = false; this._relayRetryTimer = null;
    this._keylessLogged = new Set();
    this._meters = new Map();
    this._authCache = new Map();
    this._refused = new Set();
  }
  get remote() { return true; }
  get roots() { return [this.pipelineDir, ...this.storeRoots]; }
  sb(p) { return this.prefix + p; }
  _host(p) { return this.prefix && p.startsWith(this.prefix) ? p.slice(this.prefix.length) : p; }
  _serial(fn) { const run = this._chain.then(fn, fn); this._chain = run.catch(() => {}); return run; }
  _underRoots(abs) { return this.roots.some((r) => abs.startsWith(resolve(r) + sep)); }
  _inStore(abs) { return this.storeRoots.some((r) => abs.startsWith(resolve(r) + sep)); }
  _refuseLink(p) {
    if (this._refused.has(p)) return;
    this._refused.add(p);
    this.log('warn', `not uploading ${p} to the ${this.label}: it is a symbolic link, and worca does not send what it points at`);
  }
  async _refreshRoots() {
    const out = [];
    for (const rel of this.refreshPaths) {
      const abs = resolve(this.worktreeDir, rel);
      let st; try { st = await lstat(abs); } catch { continue; }
      if (st.isSymbolicLink()) this._refuseLink(abs); else if (st.isDirectory()) out.push(abs);
    }
    return out;
  }

  lostError() { return this.lost || new ExecEnvLostError(`The run's ${this.label} is gone. ${LOST_HINT}`); }
  fatalError() { return this.lost || this.syncFailure || null; }

  async _call(fn) {
    if (this.lost) throw this.lost;
    try { return await fn(); }
    catch (err) {
      const kind = this.client.classifyError(err);
      if (kind === 'gone' || (kind === 'unreachable' && await this._goneOnControlPlane())) {
        this.lost ||= new ExecEnvLostError(`The run's ${this.label} ${this.sandboxId} is gone (${err.message}). ${LOST_HINT}`, { cause: err });
        this._stopHeartbeat(); clearTimeout(this._maxWaitTimer);
        throw this.lost;
      }
      throw err;
    }
  }
  async _goneOnControlPlane() {
    if (!this.sandboxId) return true;
    try { await this.client.info(this.sandboxId); return false; }
    // Why: Only a "gone" answer counts: during a network loss here info() fails too, and
    // calling the sandbox lost ends the run with its unsynced work.
    catch (e) { return this.client.classifyError(e) === 'gone'; }
  }
  async _sh(cmd, { root = false, cwd } = {}) {
    return this._call(async () => {
      let n = 0; let over = false; let handle = null;
      const count = (d) => {
        n += String(d).length;
        if (n > this.maxShellOutput && !over) { over = true; handle?.kill().catch(() => {}); }
      };
      const tooMuch = () => this._failSync(`The ${this.label} printed more than ${mib(this.maxShellOutput)} for one of worca's commands, more than any of them prints.`);
      try {
        handle = await this.client.run(this.sandbox, cmd, { background: true, timeoutMs: SHELL_COMMAND_TIMEOUT_MS, onStdout: count, onStderr: count,
          ...(root ? { user: 'root' } : {}), ...(cwd ? { cwd } : {}) });
        if (over) await handle.kill().catch(() => {});
        const r = await handle.wait();
        if (over) throw tooMuch();
        return r.stdout;
      } catch (err) {
        if (over) throw tooMuch();
        if (typeof err?.exitCode === 'number') throw new Error(`sandbox command failed (exit ${err.exitCode}): ${redactTail(err.stderr, 1500)}`);
        throw err;
      }
    });
  }
  _failSync(message) {
    this.syncFailure ||= new ExecEnvSyncError(message, { code: EXEC_ENV_CODES.syncBudget });
    return this.syncFailure;
  }
  async _ensureDirs(hostDirs) {
    const want = [...new Set(hostDirs.map((d) => this.sb(d)))].filter((d) => !this._dirs.has(d));
    if (!want.length) return;
    await this._sh(mkdirsScript(want), { root: true });
    for (const d of want) this._dirs.add(d);
  }
  async _putHost(hostPath, buf) {
    await this._ensureDirs([dirname(hostPath)]);
    return this._call(() => this.client.writeFile(this.sandbox, this.sb(hostPath), buf));
  }
  async _get(sbPath, maxBytes) {
    const data = await this._call(() => this.client.readFile(this.sandbox, sbPath, { maxBytes }));
    if (data.length > maxBytes) throw Object.assign(new Error(`${sbPath} is larger than ${mib(maxBytes)}`), { code: 'E_TOO_LARGE' });
    return data;
  }
  async _putTree(cwd, files, name, { dereference = true } = {}) {
    const tar = join(this.scratchDir, `${name}.tgz`);
    await mkdir(this.scratchDir, { recursive: true });
    await makeTarGz({ cwd, files, outFile: tar, dereference });
    await this._putHost(`${this.work}/${name}.tgz`, await readRegularBytes(tar));
    await this._sh(`tar -xzf ${shq(this.sb(`${this.work}/${name}.tgz`))} -C ${shq(this.sb(cwd))}`);
  }

  async buildCodeGraph({ timeoutMs }) {
    const dir = shq(this.sb(this.worktreeDir));
    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    const script = [
      `cd ${dir} || exit 1`,
      // Why: Ignore the folder before the build: one cut short leaves graph files that a patch brings home.
      `git ls-files -- graphify-out | grep -q . || { mkdir -p graphify-out && printf '*\\n' > graphify-out/.gitignore; }`,
      `command -v graphify >/dev/null 2>&1 || { echo 'graphify is not installed in this template' >&2; exit 127; }`,
      `if command -v timeout >/dev/null 2>&1; then exec timeout ${secs} graphify update ${dir}; else exec graphify update ${dir}; fi`,
    ].join('\n');
    const t0 = Date.now();
    try {
      await this._call(() => this.client.run(this.sandbox, script, { timeoutMs: timeoutMs + 30_000 }));
      return { ok: true, ms: Date.now() - t0 };
    } catch (err) {
      if (this.lost) throw this.lost;
      const error = err?.exitCode === 124 ? `timed out after ${secs} s`
        : redactLastLines(String(err?.stderr || err?.message || err).trim(), 3).join(' | ');
      return { ok: false, ms: Date.now() - t0, error };
    }
  }

  _adopt(h) { this.sandbox = h.box; this.sandboxId = h.id; this.prefix = h.pathPrefix || ''; }
  async start() {
    if (!this.environment) throw new Error(`no ${this.backend.environmentNoun} to start the ${this.label} from`);
    this._adopt(await this._call(() => this.client.create({ environment: this.environment, tags: this.metadata, timeoutMs: SANDBOX_TIMEOUT_MS,
      ...(this.network ? { network: this.network } : {}), onLog: (line) => this.log('info', String(line)),
      onPhase: (phase) => this.onPhase?.(phase) })));
    this.log('info', `sandbox ${this.sandboxId} created from ${this.backend.environmentNoun} ${this.environment}`);
    await this._ensureDirs([this.work, dirname(this.worktreeDir), ...this.roots]);
    await this._cloneIn();
    await this._uploadSupport();
    await this._uploadDelta();
    this._known = new Map(Object.entries(await this._snapshot()));
    this._startHeartbeat();
    await this._startRelay({ upload: true });
  }

  get _relayPath() { return `${this.work}/${RELAY_NAME}`; }
  async _startRelay({ upload = false } = {}) {
    if (upload) await this._putHost(this._relayPath, await readRegularBytes(RELAY_SCRIPT, { follow: true }));
    try {
      await this._call(() => this.relay.start({ client: this.client, box: this.sandbox, scriptPath: this.sb(this._relayPath), port: this.relay.port ?? 0 }));
    } catch (err) {
      if (this.lost) throw this.lost;
      throw new Error(`The model relay in the ${this.label} did not start: ${err?.message || err}`, { cause: err });
    }
  }
  async _killStaleRelay() {
    // Why: On Linux `pkill -f` would also kill the shell that runs it: the [x] keeps the pattern from matching.
    const pat = shq(`${escapeRe(this.sb(this.work))}/[${RELAY_NAME[0]}]${escapeRe(RELAY_NAME.slice(1))}`);
    const out = (await this._sh([
      `pkill -f ${pat}; s=$?`,
      'if [ "$s" -gt 1 ]; then echo "pkill:$s"; exit 0; fi',
      `i=0; while pgrep -f ${pat} >/dev/null 2>&1; do i=$((i+1)); if [ "$i" -ge 20 ]; then echo running; exit 0; fi; sleep 0.1; done`,
    ].join('\n'))).trim();
    const code = /^pkill:(\d+)$/.exec(out)?.[1];
    if (code === '127') this.log('warn', `pkill is not available in the ${this.label}; a model relay left from before may still run and hold its port`);
    else if (code) this.log('warn', `pkill failed (exit ${code}) in the ${this.label}; a model relay left from before may still run and hold its port`);
    else if (out === 'running') this.log('warn', `the previous model relay is still running in the ${this.label} 2 s after pkill`);
  }
  // Why: One restart at a time: two at once would each kill the relay that the other just started.
  _relaySerial(fn) { const run = this._relayChain.then(fn, fn); this._relayChain = run.catch(() => {}); return run; }
  async _restartRelay() {
    if (this.relay.alive) return true;
    if (this._closing || this.lost || !this.sandbox) return false;
    await this._killStaleRelay();
    if (this._closing || this.lost || !this.sandbox) return false;
    await this._startRelay();
    this.log('warn', 'model relay restarted');
    this._clearRelayRetry();
    return true;
  }
  _clearRelayRetry() { clearTimeout(this._relayRetryTimer); this._relayRetryTimer = null; }
  async _ensureRelay() {
    if (this.relay.alive) return;
    await this._relaySerial(() => this._restartRelay());
    this._relayFails = 0; this._relayAutoAt = 0;
  }
  _onRelayDrop() {
    if (this._closing || this.lost || !this.sandbox || this._held) return;
    if (this._relayAutoAt && Date.now() - this._relayAutoAt < RELAY_STICK_MS) this._relayFails++;
    else this._relayFails = 0;
    this._relayAutoAt = 0;
    this._autoRestartRelay();
  }
  async _autoRestartRelay() {
    this._relayRetryTimer = null;
    if (this._closing || this.lost || !this.sandbox || this._held) return;
    if (this._relayFails >= RELAY_MAX_FAILS) { this._relayGiveUp('it kept dropping'); return; }
    let err = null; let ok = false;
    try { ok = await this._relaySerial(() => this._restartRelay()); } catch (e) { err = e; }
    if (ok) { this._relayAutoAt = Date.now(); return; }
    if (!err || this._closing || this.lost || !this.sandbox || this._held) return;
    this._relayFails++;
    if (this._relayFails >= RELAY_MAX_FAILS) { this._relayGiveUp(err?.message || String(err)); return; }
    this._clearRelayRetry();
    this._relayRetryTimer = setTimeout(() => this._autoRestartRelay(), RELAY_RETRY_MS * 2 ** (this._relayFails - 1));
    this._relayRetryTimer.unref?.();
  }
  _relayGiveUp(why) {
    this.log('error', `model relay: ${RELAY_MAX_FAILS} restarts in a row failed (${String(why).slice(0, 300)}); the next step's start tries again`);
  }
  openModelRoute({ spawnEnv = {}, modelEnv = null } = {}) {
    const route = remoteModelRoute({ spawnEnv, modelEnv, serverEnv: this.env, label: this.label });
    const meter = createRouteMeter();
    route.meter = meter.reply;
    const { id, baseUrl } = this.relay.addRoute(route);
    this._meters.set(id, meter);
    if (!route.signed && !this._keylessLogged.has(route.origin)) {
      this._keylessLogged.add(route.origin);
      this.log('info', `model relay: calls to ${route.origin} get no credential from worca (this model sets no key for it); a 401 comes from that endpoint`);
    }
    return { id, env: { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: id }, secrets: route.secrets, firstParty: route.firstParty };
  }
  routeUsage(id) { return this._meters.get(id)?.take() ?? null; }
  closeModelRoute(id, onLate = null) {
    const settled = this.relay.removeRoute(id);
    const meter = this._meters.get(id);
    this._meters.delete(id);
    const rest = meter?.take() ?? null;
    if (meter && onLate) {
      settled.then(() => { const late = meter.take(); if (late.messages) onLate(late); })
        .catch((err) => this.log('warn', `model relay: booking a call that ended after its spawn failed: ${err?.message || err}`));
    }
    return rest;
  }

  openEngineRoute(engine, { spawnEnv = {}, model = null, endpoint = null } = {}) {
    const route = engineModelRoute({ engine, serverEnv: this.env, spawnEnv, model, endpoint, label: this.label, upstreams: this.relayUpstreams, cache: this._authCache });
    const meter = createRouteMeter();
    route.meter = meter.reply;
    const { id, baseUrl } = this.relay.addRoute(route);
    this._meters.set(id, meter);
    const spawn = route.spawn(baseUrl);
    return { id, env: spawn.env, args: spawn.args || [], secrets: route.secrets };
  }
  meteredEvents(id, onEvent, { cost = false } = {}) {
    return (e) => {
      if (e?.type !== 'result') return onEvent(e);
      const relay = this.routeUsage(id);
      if (cost) return onEvent(relay ? { ...e, relay } : e);
      const { costUsd, ...rest } = e;
      return onEvent({ ...rest, ...(relay ? { usage: relayUsageTotal(relay) } : {}) });
    };
  }
  closeEngineRoute(id, onEvent, { cost = false } = {}) {
    const book = (t) => { try { onEvent({ type: 'relayCost', messages: t.messages, byModel: t.byModel }); } catch {} };
    // Why: Keep passing `book`: a call that outlives the spawn has its usage only after this returns.
    const rest = this.closeModelRoute(id, cost ? book : null);
    if (cost && rest?.messages) book(rest);
  }

  async _cloneIn() {
    const bundle = await createSourceBundle({ worktreeDir: this.worktreeDir, outFile: join(this.scratchDir, 'source.bundle') });
    await this._putHost(`${this.work}/source.bundle`, await readRegularBytes(bundle.file));
    await this._sh(cloneScript({ bundle: this.sb(`${this.work}/source.bundle`), dir: this.sb(this.worktreeDir), branch: bundle.branch, head: bundle.head }));
    this.baseHead = bundle.head;
    await this._overlay();
  }
  _treeArgs() { return { dir: this.sb(this.worktreeDir), index: this.sb(`${this.work}/sync.index`), excludes: this.syncExcludes }; }
  async _tree() {
    const [tree, ...said] = (await this._sh(treeScript(this._treeArgs()))).trim().split('\n');
    for (const [what, names] of leftOut(said)) {
      const left = names.filter((name) => !this._unseen.has(name));
      for (const name of left) this._unseen.add(name);
      if (left.length) this.log('warn', `not bringing back ${what} in the ${this.label}: ${list(left)}`);
    }
    return tree;
  }
  _setSynced(tree) {
    this.syncedTree = tree;
    try { mkdirSync(this.scratchDir, { recursive: true }); writeFileSync(this._treeFile, tree); } catch {}
  }
  async _overlay() {
    const refresh = new Set(this.refreshPaths.map((rel) => resolve(this.worktreeDir, rel)));
    const real = new Set(await this._refreshRoots());
    // Why: Leave out a refresh mount that is now a link: overlayFiles follows a
    // mount's own link and would upload the host files behind it.
    const injected = this.injected.filter((rel) => { const abs = resolve(this.worktreeDir, rel); return !refresh.has(abs) || real.has(abs); });
    const overlay = await overlayFiles({ worktreeDir: this.worktreeDir, injected, onSkip: (p) => this._refuseLink(p), secretPaths: this.secretPaths });
    const { files, mounts, deleted } = overlay;
    if (!this._secretsLogged) { this._secretsLogged = true; for (const l of overlaySecretLines(overlay)) this.log(l.level, l.text); }
    if (deleted.length) {
      // Why: The names go in a file: Linux refuses a command over 128 KB, as many deletions would make it.
      const gone = `${this.work}/overlay.deleted`;
      await this._putHost(gone, Buffer.from(deleted.join('\0')));
      await this._sh(removeScript({ ...this._treeArgs(), gone: this.sb(gone) }));
    }
    if (files.length) await this._putTree(this.worktreeDir, files, 'overlay', { dereference: false });
    if (mounts.length) await this._putTree(this.worktreeDir, mounts, 'overlay-mounts');
    for (const root of real) {
      for (const abs of await walkFiles(root)) { try { this._uploaded.set(abs, sigOf(await stat(abs))); } catch {} }
    }
    this._setSynced(await this._tree());
  }
  async _uploadSupport() {
    if (this.mcpConfigPath) {
      let json = null; try { json = JSON.parse(await readRegularText(this.mcpConfigPath)); } catch {}
      if (json) {
        const { config, dropped, envRefs, exposed } = sandboxMcpConfig(json);
        for (const d of dropped) this.log('warn', `MCP server "${d.name}" is not available in the ${this.label}: it ${d.reason}`);
        for (const e of exposed) this.log('warn', `MCP server "${e.name}" is available in the ${this.label} with the values of these env vars: ${e.envRefs.join(', ')}`);
        this.mcpEnvRefs = envRefs;
        await this._putHost(this.mcpConfigPath, Buffer.from(JSON.stringify(config, null, 2)));
      }
    }
    for (const f of this.supportFiles) {
      let buf; try { buf = await readRegularBytes(f, { follow: true }); } catch { continue; }
      await this._putHost(f, buf);
    }
  }

  addInputs(paths) { for (const p of paths) if (typeof p === 'string' && p.startsWith('/')) this._inputs.add(p); }
  // Why: Pull first: an upload would overwrite what a parallel step has just written in the sandbox.
  beforeSpawn() { return this._serial(async () => { await this._ensureRelay(); await this._pullFiles(); await this._pullCode(); await this._uploadDelta(); }); }
  afterSpawn() { return this._serial(async () => { await this._pullFiles(); await this._pullCode(); }); }
  syncBack() { return this.afterSpawn(); }

  async _pullFiles() {
    if (this.syncFailure) throw this.syncFailure;
    const now = await this._snapshot();
    const todo = [];
    for (const [p, sig] of Object.entries(now)) {
      if (this._known.get(p) === sig) continue;
      const host = this._host(p);
      if (!(await this._acceptDownload(host))) { this._known.set(p, sig); continue; }
      const size = Number(sig.split(':')[0]);
      if (size > MAX_FILE_BYTES) { this._known.set(p, sig); this.log('warn', `not syncing ${host}: larger than ${MAX_LABEL}`); continue; }
      todo.push({ p, sig, host, size });
    }
    const bytes = todo.reduce((n, t) => n + t.size, 0);
    const { syncFiles, syncBytes, runBytes } = this._budget;
    const overText = (step, run) => (step > syncBytes ? `${mib(step)} in one step (the limit is ${mib(syncBytes)})`
      : run > runBytes ? `${mib(run)} over this run (the limit is ${mib(runBytes)})` : null);
    const over = todo.length > syncFiles ? `${todo.length} files in one step (the limit is ${syncFiles})` : overText(bytes, this._pulledBytes + bytes);
    const budgetFail = (what) => this._failSync(`The ${this.label} wrote more into the run's folders than worca brings back: ${what}.`);
    if (over) throw budgetFail(`${over}. Nothing of this step was downloaded`);
    let stepBytes = 0; const kept = new Map();
    for (const { p, sig, host } of todo) {
      this._known.set(p, sig);
      const room = Math.min(syncBytes - stepBytes, runBytes - this._pulledBytes);
      let data;
      try { data = await this._get(p, Math.min(MAX_FILE_BYTES, room)); }
      catch (err) {
        if (err?.code !== 'E_TOO_LARGE') throw err;
        if (room <= MAX_FILE_BYTES) throw budgetFail(`${host} held more than the sandbox reported, past the limit of ${mib(syncBytes)} a step and ${mib(runBytes)} a run`);
        this.log('warn', `not syncing ${host}: larger than ${MAX_LABEL}`);
        continue;
      }
      stepBytes += data.length; this._pulledBytes += data.length;
      const why = this._keptOut(host, data);
      if (why) { kept.set(why, kept.get(why) ?? []).get(why).push(host); continue; }
      await mkdir(dirname(host), { recursive: true });
      const base = host.split(sep).pop();
      if (APPEND_ONLY.has(base) && existsSync(host)) {
        const mine = await readRegularText(host); const have = new Set(mine.split('\n'));
        const add = data.toString('utf8').split('\n').filter((l) => l.trim() && !have.has(l));
        if (add.length) await appendRegularFile(host, `${mine && !mine.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
        this._uploaded.delete(host);
        continue;
      }
      if (this._inStore(host) && !existsSync(host)) this._storeOwn.add(host);
      await writeFileAtomic(host, data, { tmpName: `${host}${TEMP_MARK}${randomBytes(4).toString('hex')}` });
      this._uploaded.set(host, sigOf(await stat(host)));
    }
    for (const [why, hosts] of kept) this.log('warn', `not bringing back ${list(hosts)} from the ${this.label}: ${why}`);
  }

  async _pullCode({ tolerateApplied = false } = {}) {
    if (this.syncFailure) throw this.syncFailure;
    const dir = this.sb(this.worktreeDir);
    if (this.baseHead) {
      const merge = (await this._sh(mergesScript({ dir, since: this.baseHead }))).trim();
      if (merge) {
        this.syncFailure = new ExecEnvSyncError(`The agent committed a merge (${merge.slice(0, 12)}) in the ${this.label}. A merge cannot be brought back to the local branch from a sandbox; run this task with the Local execution environment.`, { code: EXEC_ENV_CODES.mergeCommit });
        throw this.syncFailure;
      }
    }
    const tree = await this._tree();
    if (tree === this.syncedTree) return;
    const out = this.sb(`${this.work}/step.patch`);
    const size = Number((await this._sh(diffScript({ dir, from: this.syncedTree, to: tree, out }))).trim());
    if (size > 0) {
      const { syncBytes, runBytes } = this._budget;
      const room = Math.min(syncBytes, runBytes - this._pulledBytes);
      const tooBig = () => this._failSync(`The ${this.label}'s code changes are larger than worca brings back (${mib(room)} left of this step's ${mib(syncBytes)} and this run's ${mib(runBytes)}). Nothing of this step was applied.`);
      if (size > room) throw tooBig();
      let data;
      try { data = await this._get(out, room); } catch (err) { throw err?.code === 'E_TOO_LARGE' ? tooBig() : err; }
      this._pulledBytes += data.length;
      const local = join(this.scratchDir, 'step.patch');
      await mkdir(this.scratchDir, { recursive: true });
      await writeFile(local, data);
      const held = tolerateApplied && await patchAlreadyApplied({ worktreeDir: this.worktreeDir, patchFile: local });
      const refuse = async (message, code) => {
        const keep = join(this.pipelineDir, `${SKIP_PREFIX}${++this._patchNo}.patch`);
        await rename(local, keep).catch(() => {});
        this.syncFailure = new ExecEnvSyncError(`${message} Nothing of this step was applied. The patch is saved at ${keep}.`, { patchFile: keep, code });
        throw this.syncFailure;
      };
      let touched; let found;
      try {
        touched = await patchPaths({ worktreeDir: this.worktreeDir, patchFile: local });
        found = held ? { hooks: [], config: [], review: reviewByName(touched), links: [] }
          : await hostRunChanges({ worktreeDir: this.worktreeDir, patchFile: local, paths: touched, mcpVerdict: () => this._mcpVerdict() });
      } catch (err) { await refuse(`Worca could not check the ${this.label}'s changes before applying them (${redactHead(String(err.stderr || err.message).trim(), 500)}).`, EXEC_ENV_CODES.patchRejected); }
      const { hooks, config, review, links } = found;
      if (hooks.length) await refuse(`The agent changed git hook files in the ${this.label} (${list(hooks)}). Hooks run on this machine at the next commit or push, so worca does not bring them back from a sandbox. Run this task with the Local execution environment.`, EXEC_ENV_CODES.hookChange);
      const owned = injectedPaths({ worktreeDir: this.worktreeDir, paths: touched, roots: [...this.injected, ...this.syncExcludes] });
      if (owned.length) await refuse(`The ${this.label} sent back changes to files worca put in the worktree (${list(owned)}). The sandbox never sends those back on its own, so the step's changes were altered inside it; worca refused them.`, EXEC_ENV_CODES.injectedChange);
      if (config.length) await refuse(`The agent changed agent configuration in the ${this.label} (${list(config)}). Claude Code and the other agent CLIs load it on this machine (hooks, MCP servers, permissions), on a local step, a resume on Local or when you open the folder, so worca does not bring it back from a sandbox. Run this task with the Local execution environment.`, EXEC_ENV_CODES.configChange);
      try { if (!held) await applyPatch({ worktreeDir: this.worktreeDir, patchFile: local, paths: touched, links }); }
      catch (err) {
        const keep = join(this.pipelineDir, `${SKIP_PREFIX}${++this._patchNo}.patch`);
        await rename(local, keep).catch(() => {});
        this.syncFailure = new ExecEnvSyncError(`The sandbox's changes did not apply to the local worktree (${redactHead(String(err.stderr || err.message).trim(), 500)}). The patch is saved at ${keep}.`, { patchFile: keep, cause: err });
        throw this.syncFailure;
      }
      for (const r of review) this.log('warn', `review before running on this machine: ${r.path} from the ${this.label} (${r.why})`);
      if (review.length) { try { this.onReview?.(review); } catch {} }
    }
    this._setSynced(tree);
  }
  async _mcpVerdict() {
    const { mcpjsonApproval } = await import('../run-context.mjs');
    return mcpjsonApproval(this.mcpjsonProjectDir || this.worktreeDir, this.homeDir, () => {});
  }

  async _acceptDownload(host) {
    const abs = resolve(host);
    if (abs !== host || host.includes('\n')) return false;
    const base = abs.split(sep).pop();
    if (SKIP_NAMES.has(base) || base.startsWith(SKIP_PREFIX) || base.includes(TEMP_MARK)) return false;
    if (!this._underRoots(abs)) return false;
    let st = null;
    try { st = await lstat(abs); } catch {}
    if (st?.isSymbolicLink()) return false;
    if (st && this._inStore(abs) && !this._storeOwn.has(abs)) {
      if (!this._refused.has(abs)) {
        this._refused.add(abs);
        this.log('warn', `not bringing back ${abs} from the ${this.label}: it belongs to the project's earlier work, not this run, so worca keeps the copy on this machine`);
      }
      return false;
    }
    return true;
  }

  _keptOut(abs, data) {
    const root = this.roots.find((r) => abs.startsWith(resolve(r) + sep));
    return runFileRefusal(relative(root, abs).split(sep).join('/'), data);
  }

  async _snapshot() {
    const out = await this._sh(`node -e ${shq(SNAPSHOT_JS)} ${this.roots.map((r) => shq(this.sb(r))).join(' ')}`);
    try { return JSON.parse(out || '{}'); } catch { return {}; }
  }

  async _uploadDelta() {
    const changed = new Map();
    const consider = async (abs, { onlyNew = false, root = dirname(abs) } = {}) => {
      let st; try { st = await lstat(abs); } catch { return; }
      if (st.isSymbolicLink()) { this._refuseLink(abs); return; }
      const base = abs.split(sep).pop();
      if (!st.isFile() || SKIP_NAMES.has(base) || base.startsWith(SKIP_PREFIX) || base.includes(TEMP_MARK)) return;
      if (this._secretKept(abs, root)) return;
      if (st.size > MAX_FILE_BYTES) { this.log('warn', `not uploading ${abs}: larger than ${MAX_LABEL}; the sandbox cannot read it`); return; }
      if (onlyNew && st.mtimeMs < this.startedAt && !this._inputs.has(abs)) return;
      if (onlyNew && !this._inputs.has(abs)) this._storeOwn.add(abs);
      const sig = sigOf(st);
      if (this._uploaded.get(abs) !== sig) changed.set(abs, sig);
    };
    const walk = async (dir, o) => {
      let es; try { es = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of es) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p, o); else await consider(p, { root: dir, ...o }); }
    };
    await walk(this.pipelineDir, { root: this.pipelineDir });
    for (const r of this.storeRoots) await walk(r, { onlyNew: true, root: r });
    for (const root of await this._refreshRoots()) await walk(root, { root });
    for (const p of this._inputs) if (!changed.has(p)) await consider(p, {});

    const removed = [...this._uploaded.keys()].filter((h) => this._underRoots(h) && !existsSync(h));
    if (removed.length) {
      await this._sh(`rm -f -- ${removed.map((h) => shq(this.sb(h))).join(' ')}`);
      for (const h of removed) { this._uploaded.delete(h); this._known.delete(this.sb(h)); }
    }
    for (const p of [...changed.keys()]) {
      if (!APPEND_ONLY.has(p.split(sep).pop())) continue;
      // Why: Taken before the merge reads the host file: a line added during the merge would count as sent.
      const sig = changed.get(p);
      changed.delete(p);
      await this._mergeAppendOnly(p);
      // Why: Not `_known`: an agent may append after the merge read, and only another pull brings that line home.
      this._uploaded.set(p, sig);
    }
    if (!changed.size) return;
    const paths = [...changed.keys()];
    await this._ensureDirs([...new Set(paths.map((p) => dirname(p)))]);
    await this._putTree('/', paths.map((p) => p.slice(1)), 'up', { dereference: false });
    for (const [p, sig] of changed) this._uploaded.set(p, sig);
    // Why: Marked as known, or the next pull writes these copies back over newer host files.
    const snap = await this._snapshot();
    for (const p of paths) { const s = snap[this.sb(p)]; if (s) this._known.set(this.sb(p), s); }
  }

  async _mergeAppendOnly(host) {
    const sbp = this.sb(host);
    await this._ensureDirs([dirname(host)]);
    const exists = (await this._sh(`[ -f ${shq(sbp)} ] && echo yes; true`)).trim() === 'yes';
    const theirs = exists ? (await this._get(sbp, MAX_FILE_BYTES)).toString('utf8') : '';
    const mine = await readRegularText(host);
    const lines = (t) => t.split('\n').filter((l) => l.trim());
    const hostHas = new Set(lines(mine)); const sbHas = new Set(lines(theirs));
    const toHost = lines(theirs).filter((l) => !hostHas.has(l));
    if (toHost.length) {
      const add = `${mine && !mine.endsWith('\n') ? '\n' : ''}${toHost.join('\n')}\n`;
      await appendRegularFile(host, add);
      this._pulledBytes += Buffer.byteLength(add);
    }
    const toSandbox = lines(mine).filter((l) => !sbHas.has(l));
    const lead = theirs && !theirs.endsWith('\n') ? '\n' : '';
    if (!toSandbox.length && !lead) return;
    const stage = `${this.work}/append-only-${++this._seq}`;
    await this._putHost(stage, Buffer.from(`${lead}${toSandbox.length ? `${toSandbox.join('\n')}\n` : ''}`));
    // Why: Append in place, never rebuild and swap: a line the agent writes in between would be lost.
    const tmp = `${sbp}.merge-${this._seq}`;
    await this._sh(`{ cat ${shq(this.sb(stage))} >> ${shq(sbp)} 2>/dev/null || { cat ${shq(sbp)} ${shq(this.sb(stage))} > ${shq(tmp)} && mv -f ${shq(tmp)} ${shq(sbp)}; }; }; rc=$?; rm -f -- ${shq(this.sb(stage))} ${shq(tmp)}; exit $rc`);
  }

  envFor(env, { engine = 'claude', keep = [], route = null } = {}) {
    const out = sandboxEnv(env, { keep, engine });
    if (!route) return out;
    let child = { ...out, ...route.env };
    if ((engine || 'claude') === 'claude') {
      child = withStreamTimeouts(child);
      if (route.firstParty && child.ENABLE_TOOL_SEARCH === undefined) {
        child.ENABLE_TOOL_SEARCH = typeof env?.ENABLE_TOOL_SEARCH === 'string' ? env.ENABLE_TOOL_SEARCH : 'true';
      }
    }
    const leak = leakedSecret(child, [...(route.secrets || []), ...credentialValues(env), ...credentialValues(this.env)]);
    if (leak) throw Object.assign(new Error(`${leak} holds a model credential, which never enters the ${this.label}. Remove the credential from ${leak}, or pick Local for this model.`), { errorClass: 'config' });
    return child;
  }

  // Why: Parallel steps share this folder: a file that differs per step would give one the rules of another.
  engineHome(engine, { files = [], remove = [] } = {}) {
    const spec = engineSandbox(engine);
    if (!spec.home) return Promise.resolve({});
    const dir = `${this.home}/${spec.home.dir}`;
    return this._serial(async () => {
      for (const f of files) {
        const p = `${dir}/${f.rel}`;
        const buf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data));
        const sig = createHash('sha256').update(buf).digest('hex');
        if (this._homeFiles.get(p) === sig) continue;
        await this._putHost(p, buf);
        await this._sh(`chmod ${(f.mode ?? 0o644).toString(8)} ${shq(this.sb(p))}`);
        this._homeFiles.set(p, sig);
      }
      const gone = remove.map((rel) => `${dir}/${rel}`).filter((p) => this._homeFiles.has(p));
      if (gone.length) {
        await this._sh(`rm -f -- ${gone.map((p) => shq(this.sb(p))).join(' ')}`);
        for (const p of gone) this._homeFiles.delete(p);
      }
      return { [spec.home.env]: this.sb(dir) };
    });
  }

  syncEngineFiles(paths) {
    return this._serial(async () => {
      // Why: Exclude first: an agent's `git add -A` between the two would stage worca's files.
      const lines = paths.map((p) => relative(this.worktreeDir, p)).filter((r) => r && !r.startsWith('..'))
        .map((r) => `/${r.split(sep).join('/')}`).filter((l) => !this._excluded.has(l));
      if (lines.length) {
        await this._sh(`cd ${shq(this.sb(this.worktreeDir))} && f="$(git rev-parse --git-path info/exclude)" && mkdir -p "$(dirname "$f")" && touch "$f" && `
          + lines.map((l) => `{ grep -qxF ${shq(l)} "$f" || printf '%s\\n' ${shq(l)} >> "$f"; }`).join(' && '));
        for (const l of lines) this._excluded.add(l);
      }
      for (const p of paths) { await this._putHost(p, await readRegularBytes(p)); this._engineFiles.add(p); }
      const gone = [...this._engineFiles].filter((p) => !paths.includes(p));
      if (gone.length) {
        await this._sh(`rm -f -- ${gone.map((p) => shq(this.sb(p))).join(' ')}`);
        for (const p of gone) this._engineFiles.delete(p);
      }
    });
  }

  removeUploaded(hostPath) {
    return this._serial(() => this._sh(`rm -rf -- ${shq(this.sb(hostPath))}`)).then(() => {}, () => {});
  }
  async ensureCli(bin) {
    let found = this._clis.get(bin);
    if (!found) {
      found = this._sh(`command -v ${shq(bin)} || true`).then((out) => !!out.trim());
      this._clis.set(bin, found);
      found.catch(() => { if (this._clis.get(bin) === found) this._clis.delete(bin); });
    }
    if (!(await found)) throw new Error(`the ${this.title} ${this.backend.environmentNoun} has no ${bin}: rebuild it${this.rebuildHint ? ` (${this.rebuildHint})` : ''}`);
  }
  spawn(file, args, { cwd, env = {}, stdin = null, uploads = [] } = {}) {
    return new RemoteChild(this, shellJoin([file, ...args]), { cwd: this.sb(cwd), envs: env, stdinText: stdin, uploads });
  }
  async uploadPath(p) {
    let st; try { st = await stat(p); } catch { return; }
    if (st.isFile()) { await this._putHost(p, await readRegularBytes(p, { follow: true })); return; }
    const files = (await walkFiles(p, { onSkip: (q) => this._refuseLink(q) })).map((f) => relative(p, f));
    if (!files.length) return;
    await this._ensureDirs([p, ...new Set(files.map((f) => dirname(join(p, f))))]);
    await this._putTree(p, files, `path-${++this._seq}`);
  }
  _secretKept(abs, root) {
    const rel = relative(root, abs).split(sep).join('/');
    if (!isSecretPath(rel, this.secretPaths)) return false;
    this._maskedLater ??= new Set();
    if (!this._maskedLater.has(abs)) { this._maskedLater.add(abs); this.log('warn', `sandbox upload: secret file kept on this machine: ${abs}`); }
    return true;
  }
  async uploadTrees(dirs) {
    for (const d of dirs) {
      if (this._trees.has(d)) continue;
      const files = (await walkFiles(d, { onSkip: (q) => this._refuseLink(q) })).map((f) => relative(d, f))
        .filter((f) => !f.split(sep).includes('node_modules') && !this._secretKept(join(d, f), d));
      if (files.length) {
        await this._ensureDirs([d, ...new Set(files.map((f) => dirname(join(d, f))))]);
        await this._putTree(d, files, `tree-${++this._seq}`);
      }
      this._trees.add(d);
    }
  }
  async writeScratch(text) { const p = `${this.work}/stdin-${++this._seq}`; await this._putHost(p, Buffer.from(text)); return this.sb(p); }
  removeScratch(sbPath) { this._sh(`rm -f ${shq(sbPath)}`).catch(() => {}); }

  async runInProcess(run, opts) {
    const roots = [this.worktreeDir, ...this.roots].sort((a, b) => b.length - a.length);
    const re = new RegExp(roots.map(escapeRe).join('|'), 'g');
    const map = (s) => (typeof s === 'string' && this.prefix ? s.replace(re, (m) => this.sb(m)) : s);
    await this._spawnStarted();
    let result; let failure = null;
    try {
      await this.beforeSpawn();
      result = await run({ ...opts, cwd: this.sb(opts.cwd), prompt: map(opts.prompt), systemPrompt: map(opts.systemPrompt),
        workspaceWriteTargets: Array.isArray(opts.workspaceWriteTargets) ? opts.workspaceWriteTargets.map(map) : opts.workspaceWriteTargets });
    } catch (err) { failure = err; }
    try { if (!this.lost) await this.afterSpawn(); } catch (err) { failure ||= err; }
    await this._spawnEnded();
    if (failure) throw failure;
    return result;
  }
  stageAll(excludes = []) {
    const spec = excludes.length ? ` -- . ${excludes.map(shq).join(' ')}` : '';
    return this._serial(() => this._sh(`cd ${shq(this.sb(this.worktreeDir))} && git add -A -N${spec}`));
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._heartbeat = setInterval(() => {
      if (this._parked || this._held) return;
      this._timeout(SANDBOX_TIMEOUT_MS).catch(() => {});
    }, HEARTBEAT_MS);
    this._heartbeat.unref?.();
  }
  _stopHeartbeat() { if (this._heartbeat) clearInterval(this._heartbeat); this._heartbeat = null; }
  // Why: One at a time: a late heartbeat would cut a parked sandbox back to the short timeout and lose it.
  // Why: One after the other: a heartbeat still under way when a park starts would cut
  // the parked sandbox back to 30 minutes, and the run loses it.
  _timeout(ms) { const run = this._tchain.then(() => this._call(() => this.client.setTimeout(this.sandbox, ms))); this._tchain = run.catch(() => {}); return run; }
  // Why: Held: an ask that ends after the park must not cut the sandbox of a paused run back to 30 min.
  async park(ms) { this._held = true; clearTimeout(this._maxWaitTimer); this._stopHeartbeat(); await this._timeout(ms); }
  async unpark() { this._held = false; await this._timeout(SANDBOX_TIMEOUT_MS); this._startHeartbeat(); }

  setWaiting(on, maxWaitMs = this._maxWaitMs) {
    this._waiting = Math.max(0, this._waiting + (on ? 1 : -1));
    this._maxWaitMs = maxWaitMs;
    return this._applyWait();
  }
  _spawnStarted() { this.activeSpawns += 1; return this._applyWait(); }
  _spawnEnded() { this.activeSpawns = Math.max(0, this.activeSpawns - 1); return this._applyWait(); }
  async _applyWait() {
    const park = this._waiting > 0 && this.activeSpawns === 0;
    if (this._held || park === this._parked || this.lost || !this.sandbox) return;
    this._parked = park;
    try {
      if (park) {
        this._stopHeartbeat();
        await this._timeout(this._maxWaitMs);
        // Why: A step may have started during the await: this timer would then release a sandbox in use.
        if (this._parked && !this._held) {
          clearTimeout(this._maxWaitTimer);
          // Why: Not unref'd: it may be all that keeps a waiting run's process alive to free its sandbox.
          this._maxWaitTimer = setTimeout(() => this.onMaxWait?.(), this._maxWaitMs);
          this._setParkedUntil(Date.now() + this._maxWaitMs);
        }
      } else {
        clearTimeout(this._maxWaitTimer); this._maxWaitTimer = null;
        this._setParkedUntil(null);
        await this._timeout(SANDBOX_TIMEOUT_MS);
        if (!this._held) this._startHeartbeat();
      }
    } catch (err) { this.log('warn', `changing the sandbox timeout failed: ${err?.message || err}`); }
  }

  _setParkedUntil(until) {
    if (until === this.parkedUntil) return;
    this.parkedUntil = until;
    try { this.onPark?.(until); } catch {}
  }

  resumeRecord() {
    return { kind: this.kind, sandboxId: this.sandboxId, syncedTree: this.syncedTree, startedAt: this.startedAt,
      ...(this.environment ? { environment: this.environment, environmentBuild: this.environmentBuild } : {}),
      ...(this.baseHead ? { baseHead: this.baseHead } : {}) };
  }
  static async reconnect(record, opts) {
    const env = new this({ ...opts, environment: record.environment ?? null, environmentBuild: record.environmentBuild ?? null,
      startedAt: record.startedAt ?? opts.startedAt });
    env.sandboxId = record.sandboxId;
    try { env._adopt(await env._call(() => env.client.connect(record.sandboxId))); }
    catch (err) {
      // Why: Only a confirmed loss: a sandbox that is just unreachable still holds work a fresh one would drop.
      if (err instanceof ExecEnvLostError) { err.sandboxGone = true; throw err; }
      throw new ExecEnvLostError(`The run's ${env.label} could not be reached on resume (${err.message}). ${LOST_HINT}`, { cause: err });
    }
    env.baseHead = record.baseHead || null;
    let fromFile = null; try { fromFile = readRegularTextSync(env._treeFile).trim() || null; } catch {}
    env.syncedTree = fromFile || record.syncedTree;
    try {
      await env.unpark();
      // Why: Count what the sandbox holds as synced: a pull would put its old
      // copies over files changed here during the pause.
      env._known = new Map(Object.entries(await env._snapshot()));
      await env._pullCode({ tolerateApplied: true });
      await env._overlay();
      await env._uploadSupport();
      await env._killStaleRelay();
      // Why: Upload again on a reconnect: the sandbox may still hold the relay script of an older worca.
      await env._startRelay({ upload: true });
    } catch (err) {
      await env.close('reconnect failed');
      throw err;
    }
    return env;
  }

  async close(reason) {
    this._closing = true; this._clearRelayRetry();
    this._stopHeartbeat(); clearTimeout(this._maxWaitTimer); this._maxWaitTimer = null;
    this._setParkedUntil(null);
    await this.relay.stop().catch(() => {});
    if (!this.sandbox) return;
    const id = this.sandboxId;
    try { await this.client.remove(id); this.log('info', `sandbox ${id} killed (${reason})`); }
    catch (err) { this.log('warn', `sandbox ${id} kill failed (${err.message}); a sweep removes it`); }
    this.sandbox = null;
    if (!this.lost) this.lost = new ExecEnvLostError(`The run's ${this.label} was released (${reason}). ${LOST_HINT}`);
    await rm(this.scratchDir, { recursive: true, force: true }).catch(() => {});
  }
}
