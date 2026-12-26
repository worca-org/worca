// tools/lib/cdp.mjs — the one harness of the browser proofs (tools/verify-*-cdp.mjs): it starts Chrome and Worca's own
// server, talks to the page over DevTools, counts the checks and ends the proof. A proof holds only what it proves.
//
// How many checks a proof must pass is written in one place, its `checks` in tools/proofs.json. The proof reads its own
// number with proofChecks(import.meta.url), so a proof that quietly checks less than it did fails. To add checks, raise
// the number there. A run with any flag may cover a part of the proof, so the number does not count for it.
//
// A whole proof:
//
//   import { arg, connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';
//
//   const proof = createProof({ checks: proofChecks(import.meta.url), capMs: 20 * 60_000 });
//   const home = await proof.tempDir('worca-x-home-');
//   const { base, load } = await startProofServer({ root: arg('--root', undefined), home, env: { WORCA_FLAGS: 'design' } });
//   const { addProject } = await load('src/core/projects.mjs');      // seed with the server's own modules
//   const chrome = await launchChrome({ args: ['--headless=new', '--window-size=1440,900', '--use-mock-keychain'] });
//   const cdp = await connectCdp(chrome);
//   const errors = [];
//   cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description));
//   await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
//   await cdp.send('Page.navigate', { url: `${base}/#runs` });
//   …
//   proof.check('no page errors', errors.length === 0, errors);
//   await proof.shutdown();
//
// - A proof whose checks have a number keeps it in the name: const check = (n, what, ok, detail) =>
//   proof.check(`${n}. ${what}`, ok, detail).
// - To stop early, throw: the last line names the error, the exit code is 1 and everything started here is ended.
// - Chrome, the server and the temp folders end by themselves, the last one made first. Anything else a proof starts
//   (a CLI child, a run) it hands to proof.atEnd(fn).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromeNoSandbox, findChrome } from '../../assets/deck-preview/chrome.mjs';
import { chromeEnv } from '../../assets/promo-kit/tools/cdp.mjs';
import { isolatedHomeEnv } from '../../src/core/isolated-home.mjs';

const TREE = fileURLToPath(new URL('../../', import.meta.url));
const LIST = new URL('../proofs.json', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `promise`, or `late()` when it has not settled after `ms`. */
async function within(ms, promise, late = () => undefined) {
  let timer;
  try { return await Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms); }).then(late)]); } finally { clearTimeout(timer); }
}

// One process is one proof, so what must be ended is one list. Chrome and the server put themselves on it the moment
// they start: a proof stopped while it still waits for one of them ends that one too.
const endings = [];
const atEnd = (fn) => { endings.push(fn); };

async function tempDir(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  atEnd(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

/** The value of a flag: `--k v` or `--k=v` gives v, a bare `--k` gives true, no flag gives `fallback`. The next word is the
 *  value unless it is a flag itself; a value that starts with `--` needs the `=` form. */
export function arg(name, fallback = null, argv = process.argv.slice(2)) {
  for (const [i, word] of argv.entries()) {
    if (word.startsWith(`${name}=`)) return word.slice(name.length + 1);
    if (word !== name) continue;
    const next = argv[i + 1];
    return next === undefined || next.startsWith('--') ? true : next;
  }
  return fallback;
}

/** The number of checks tools/proofs.json expects of the proof at `url` (its import.meta.url). */
export function proofChecks(url) {
  const file = `tools/${path.basename(fileURLToPath(url))}`;
  const entry = JSON.parse(readFileSync(LIST, 'utf8')).find((p) => p.file === file);
  if (!entry) throw new Error(`${file} is not in tools/proofs.json`);
  return entry.checks;
}

/** The proof's verdict. `checks` is the number of checks a run without flags must pass; after `capMs` the proof is ended
 *  with exit code `capCode`. Returns:
 *  - `log(text)`: a note on stderr, with the seconds since the start.
 *  - `check(name, ok, detail)`: one line, `ok   name` or `FAIL name — detail`; answers whether it passed.
 *  - `tempDir(prefix)`: a new folder, removed at the end. `atEnd(fn)`: something else to end, the last one first.
 *  - `shutdown(code)`: ends everything, prints the verdict as the last line and exits: 0, or 1 when a check failed or too
 *    few passed. With `--report-only` neither of those fails. A proof that broke off exits 1 in any case. */
export function createProof({ checks = 0, capMs = 0, capCode = 2 } = {}) {
  const T0 = Date.now();
  const secs = () => `${((Date.now() - T0) / 1000).toFixed(1)}s`;
  const failures = [];
  let passed = 0; let broken = ''; let ending = null;

  const log = (text) => { process.stderr.write(`[${secs()}] ${text}\n`); };
  function check(name, ok, detail = '') {
    if (ok) { passed += 1; console.log(`ok   ${name}`); return true; }
    failures.push(name);
    const why = typeof detail === 'string' ? detail : JSON.stringify(detail);
    console.log(`FAIL ${name}${why ? ` — ${why}` : ''}`);
    return false;
  }

  /** [did it go wrong, the last line]. */
  function verdict() {
    if (broken) return [true, `FAIL ${broken} (${passed} checks passed, ${failures.length} failed, ${secs()})`];
    if (failures.length) return [true, `FAIL ${failures.length} of ${passed + failures.length} checks (${secs()}): ${failures.join('; ')}`];
    const partial = process.argv.length > 2;
    if (passed < checks && !partial) return [true, `FAIL ${passed} checks passed, tools/proofs.json expects at least ${checks} (${secs()})`];
    return [false, `PASS ${passed} checks (${secs()})`];
  }

  function shutdown(code = 0) {
    ending ??= (async () => {
      if (code && !failures.length) broken ||= 'the proof ended early';
      const [bad, line] = verdict();
      const forgiven = process.argv.includes('--report-only');   // a switch: `--report-only=false` is not it
      for (const end of endings.reverse()) await within(5000, Promise.resolve().then(end).catch(() => { /* already gone */ }));
      console.log(line);
      process.exit(code || (bad && !forgiven ? 1 : 0));
    })();
    return ending;
  }
  const breakOff = (why, code = 1) => { broken ||= why; return shutdown(code); };

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => breakOff(`the proof was stopped by ${sig}`));
  process.on('uncaughtException', (e) => {   // a rejection nobody handles arrives here too
    if (ending) return;   // ending Chrome and the server fails whatever still waited on them
    console.error(e?.stack || e);
    breakOff(`the proof did not finish: ${String(e?.message ?? e).split('\n')[0]}`);
  });
  if (capMs) setTimeout(() => breakOff(`the proof did not finish within ${capMs / 1000} s`, capCode), capMs).unref();
  return { log, check, tempDir, atEnd, shutdown };
}

/** Worca's server in this process, on a home of the proof's own. `env` adds variables (`undefined` removes one) and may
 *  move WORCA_HOME, which is `home` otherwise. All of them are set before ui/server.mjs is imported, because it reads them as
 *  it loads; `seed(load)` runs between the two, for data the server must find. It listens on VERIFY_PORT or a free port, never
 *  on the inherited PORT, which is the app's that runs the proof. `load(rel)` imports a module of `root`: the server's own
 *  instance, so what a proof stores is what the server reads. The server loads once per process: `switchHome(dir)` closes
 *  the database and moves WORCA_HOME while it keeps running. */
export async function startProofServer({ root = TREE, home, env = {}, seed } = {}) {
  if (!home) throw new Error('startProofServer needs a home folder of the proof\'s own: without one it would write into the real home');
  const vars = { ...isolatedHomeEnv(home), WORCA_MOCK: '1', ...env };
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  const load = (rel) => import(pathToFileURL(path.resolve(root, rel)).href);
  const closeDb = async () => (await load('src/core/db.mjs')).closeDb();
  if (seed) await seed(load);
  const mod = await load('ui/server.mjs');
  const { server } = mod;
  const port = Number(process.env.VERIFY_PORT || 0);
  await new Promise((resolve, reject) => {
    server.once('error', (e) => reject(new Error(`cannot listen on VERIFY_PORT ${port}: ${e.message}`)));
    server.listen(port, '127.0.0.1', resolve);
  });
  atEnd(closeDb);   // after the server: Windows keeps a folder whose database is open
  atEnd(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  return {
    mod, server, load,
    base: `http://127.0.0.1:${server.address().port}`,
    async switchHome(dir) { await closeDb(); process.env.WORCA_HOME = dir; },
  };
}

/** Chrome on a profile of its own, with a first page open. `args` are the proof's flags, `--headless=new` included; this
 *  adds only what it needs itself (the port, the profile, no sandbox where CHROME_NO_SANDBOX=1 or root asks for it). `env`
 *  is Chrome's environment and holds CHROME_BIN and CDP_PORT (else a free port). HOME is the real one even when the proof
 *  moved it: macOS shows a keychain dialog to a Chrome with a temp home. When it fails nothing is left running, so a proof
 *  may call it again. */
export async function launchChrome({ args = [], env = process.env } = {}) {
  const exe = env.CHROME_BIN || findChrome({ env });
  if (!exe || !existsSync(exe)) throw new Error(`no Chrome at ${exe || 'any known place'}: set CHROME_BIN`);
  const profile = await tempDir('worca-proof-chrome-');
  const pinned = Number(env.CDP_PORT || 0);
  const sandbox = chromeNoSandbox(env) ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const proc = spawn(exe, [`--remote-debugging-port=${pinned}`, `--user-data-dir=${profile}`, ...sandbox, ...args, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: chromeEnv(env) });
  let gone = ''; let words = '';
  const ended = new Promise((resolve) => {
    proc.once('error', (e) => { gone ||= e.message; resolve(); });
    proc.once('close', (code, signal) => { gone ||= signal ? `signal ${signal}` : `exit code ${code}`; resolve(); });
  });
  // Why: Keep reading: a full stderr pipe stops Chrome.
  proc.stderr.on('data', (d) => { words = (words + d).slice(-4000); });   // read, or a full pipe stops Chrome
  async function close() {
    if (gone) return;
    // Why: On Windows the helper processes of Chrome outlive a plain kill.
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 20_000, windowsHide: true });
    proc.kill('SIGKILL');
    await within(4000, ended);
  }
  // Why: Listed before Chrome answers: a proof stopped during the wait would else leave Chrome running.
  atEnd(close);
  // Why: A cold Chrome on a busy CI runner has needed more than 15 s.
  const until = Date.now() + 60_000;   // a cold Chrome on a busy CI runner has needed more than 15 s
  while (!gone && Date.now() < until) {
    try {
      const port = pinned || Number(readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
      const page = tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return { port, pageUrl: page.webSocketDebuggerUrl, close };
    } catch { /* it does not listen yet */ }
    await sleep(100);
  }
  const why = gone ? `Chrome ended before it answered (${gone})` : 'Chrome opened no page in 60 s';
  await close();
  throw new Error([why, ...words.trim().split('\n').slice(-15)].join('\n').trim());
}

/** A DevTools connection to the page `chrome` opened with. `send(method, params, ms)` answers the result, or rejects on an
 *  error, after `ms` (default `timeoutMs`, 0 = no limit) or when Chrome goes. `on(method, fn)` calls `fn(params)` for each
 *  event and answers the function that stops it. `newTab(url)` opens a tab and answers the same three for it. */
export async function connectCdp(chrome, { timeoutMs = 15_000 } = {}) {
  async function attach(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error(`no DevTools connection at ${url}`)); });
    const waiting = new Map(); const listeners = new Map();
    let last = 0;
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id === undefined) { for (const fn of [...(listeners.get(m.method) ?? [])]) fn(m.params); return; }
      waiting.get(m.id)?.(m.error, m.result);
    };
    ws.onclose = () => { for (const settle of [...waiting.values()]) settle({ message: 'the connection to Chrome closed' }); };
    const send = (method, params = {}, ms = timeoutMs) => new Promise((resolve, reject) => {
      const id = last += 1;
      let timer;
      const settle = (error, result) => {
        clearTimeout(timer);
        waiting.delete(id);
        if (error) reject(new Error(`${method}: ${error.message}`)); else resolve(result);
      };
      waiting.set(id, settle);
      if (ms) timer = setTimeout(() => settle({ message: `no answer in ${ms} ms` }), ms);
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, method, params }));
      else settle({ message: 'the connection to Chrome closed' });   // a closed socket drops the call without a word
    });
    function on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(fn);
      return () => { listeners.get(method).delete(fn); };
    }
    return { send, on, newTab };
  }
  async function newTab(url) {
    const r = await fetch(`http://127.0.0.1:${chrome.port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
    if (!r.ok) throw new Error(`could not open a tab: HTTP ${r.status}`);
    return attach((await r.json()).webSocketDebuggerUrl);
  }
  return attach(chrome.pageUrl);
}
