#!/usr/bin/env node
// tools/verify-overview-card-cdp.mjs — headless-Chrome proof of the feature page's Overview status card (Shaper slice 4,
// R-po-2, R-qa-4) on the mock engine with shaperSmallRuns on, at Expert. Three marked features (createSliceFeature,
// smallRuns true; the seed block of tools/verify-feature-tabs-cdp.mjs) of 5 runs: `working` (3 done, run 4 going in
// Build, a request whose first sentence is the Goal and Worca's reason on the origin run's care), `paused` (run 4 paused) and `open-pr` (shipped as a
// stack, PRs #12 to #14 open), then `working-product`: the `working` feature after PUT /api/answerer {"lead":"product"}
// and a reload (set last, so the other states stay technical). Each state is shot in light and dark at 1280px, and
// `working` and `paused` at 360px too. It measures the 360px fit (scrollWidth <= clientWidth), no button in
// .rd-sheet-head, the label rows and the three "Where the work is" rows, the run bar hidden while paused, Tab reaching
// the run bar and its name in the accessibility tree ("Run 4: Build", or "The run going now: Build" for the Product
// lead). Slice 5: the four tiles under the Project row ("runs done", "requirements built", "cost", "time") in one row at
// 1280px, 2 × 2 at a 520px card, the label rows' labels above their values at a 420px card (both in light only), the
// Runs and Total cost rows hidden, the panel's order under the card, and nothing focusable in the tiles. Writes the PNGs, overview-card-measure.json and overview-card-proof.md (each shot paired with its still in
// STILLS_DIR) to SHOTS_DIR. Slice 6 (R-ux-2): a fourth feature, `roles` (Design owns R-ux-1 and R-ux-2 in run 2 and R-ux-3
// in run 4, which waits at a plan question; Compliance confirms R-comp-1), read with an Engineering lead, and `ship`, all
// runs done with R-comp-1 waiting for its mark. States `roles-your-mark` (unfiltered), `roles-filter-design` (the Design
// button pressed) and `roles-filter-asking-stop` (the asking role pressed while the stop is open), each in light and dark
// at 1280px and 360px, paired with the C-roles-* stills; at 360px one column, no sideways scroll, a role name cut with
// an ellipsis inside its button (the last role's button narrowed in the probe, so the name is really cut), and Compliance
// narrowed to "0 runs" (the line alone, no table). Role shots are as tall as the page down to the runs and the stops.
// Slice 11 (one next step, R-qa-4): the status head's one main in the cells `your-turn` (run 4's plan question, its stop
// line closed) and `mark` (all runs done, 2 confirmed requirements waiting for their marks), in light and dark at 1280px
// and 360px beside the A-overview-your-turn-* and A-overview-mark-* stills, and the chat card's `chat-your-turn` cell at
// 1280px beside E-chat-card-your-turn-*. It checks 1 head main in your-turn and mark and 0 while paused, 0 .btn-primary
// in .gpage-bar, Tab reaching the head main with its accessible name equal to its label, the Mark press landing the focus
// inside [data-ship-card] on Requirements, and no sideways scroll at 360px.
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4958 SHOTS_DIR=… STILLS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-overview-card-cdp.mjs
import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CAP_MS = 30 * 60 * 1000;
const CHROME_PATHS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium'];
const CHROME = process.env.CHROME_BIN || CHROME_PATHS.find((p) => existsSync(p)) || CHROME_PATHS[0];
const SANDBOX = process.env.CHROME_NO_SANDBOX === '1' || process.getuid?.() === 0 ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
if (!existsSync(CHROME)) { console.error(`no Chrome at ${CHROME} - set CHROME_BIN`); process.exit(1); }
const THEMES = ['light', 'dark'];
const WIDE = 1280;
const NARROW = 360;
const CARD_WIDTHS = [520, 420];   // layout cells, light only: the viewport is set so the measured .gpage-card is this wide
const TILE_LABELS = ['runs done', 'requirements built', 'cost', 'time'];
const UNDER_CARD = ['chat-rc-stops', 'gpage-order', 'gpage-narrow', 'gpage-runs', 'gpage-ship'];
const STILLS = process.env.STILLS_DIR || '';
const T0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}\n`);

let chrome = null; let srv = null; let home = null; let proj = null; let profile = null; let failed = 0;
const results = { startedAt: new Date(T0).toISOString(), verdict: null, shots: [], measures: [], ax: {}, keys: {}, checks: [] };
let logFile = null;
const writeLog = (verdict) => { if (logFile) writeFileSync(logFile, JSON.stringify({ ...results, verdict }, null, 2) + '\n'); };
async function shutdown(code) {
  try { if (chrome) chrome.kill('SIGKILL'); } catch {}
  try { if (srv) await new Promise((r) => srv.close(r)); } catch {}
  for (const d of [home, proj, profile]) { try { if (d) await rm(d, { recursive: true, force: true }); } catch {} }
  process.exit(code);
}
for (const sig of ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']) {
  process.on(sig, (e) => { if (e && e.stack) console.error(e.stack); shutdown(1); });
}
setTimeout(() => { log('FAIL the 30-minute cap was reached'); writeLog('timeout'); shutdown(2); }, CAP_MS);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { results.checks.push({ ok: !!ok, what }); if (ok) log(`ok   ${what}`); else { failed += 1; log(`FAIL ${what}`); } };

// ---- a sandboxed HOME and WORCA_HOME, the mock engine, the flag on, the server in process on VERIFY_PORT (else a free
// port: never the inherited one, which is the host app's).
home = await mkdtemp(path.join(tmpdir(), 'worca-ovcard-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-ovcard-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'overview-card-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-ovcard-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# overview card proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs } = await imp('../ui/server.mjs');
const { getDb } = await imp('../src/core/db.mjs');
const { projectKey } = await imp('../src/core/store.mjs');
const { writeStoreMeta } = await imp('../src/core/artifacts.mjs');
const { createSliceFeature, recordShapePlan, cancelRest } = await imp('../src/core/shape/features.mjs');
const { createTicket } = await imp('../src/core/scheduler.mjs');
const askStore = await imp('../src/core/ask/store.mjs');
const { normalizeOutline } = await imp('../src/shared/shape/slices.mjs');
const { planStop } = await imp('../src/shared/shape/run-stops.mjs');
srv = server;
await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
const post = async (method, url, body) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: HTTP ${r.status} ${await r.text()}`);
};
await post('POST', '/api/settings', { uiLevel: 'expert' });

// ---- the features: 5 runs each, the origin run carrying the small-runs marker and Worca's care with its reason.
const pkey = projectKey(proj);
writeStoreMeta(pkey, 'project', { key: pkey, name: 'Proof', path: proj });
const now = new Date().toISOString();
const pipeline = (id, status, title, branch) => getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase,
  cycle, started_at, updated_at, total_cost_usd, total_active_ms, branch, prompt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, pkey, 'project', title, status, status, 0, now, now, status === 'done' ? 2.3 : 0, 0, JSON.stringify(branch), 'Let people tag runs. Then filter by tag.');
const TITLES = ['Store tags', 'Run tags', 'Filter by tag', 'Tag chips', 'Export tags'];
// One agreed requirement per run, owned by a Product or an Engineering run: the Requirements row names those roles.
const REQS = ['R-po-1', 'R-arch-1', 'R-po-2', 'R-arch-2', 'R-po-3'];
const OUTLINE = normalizeOutline({ why: 'People tag runs and filter the Runs list by tag.', leftOut: [], slices: TITLES.map((title, i) => ({ id: `s${i + 1}`,
  title, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`], dependsOn: [], estimate: 'medium', requirements: [REQS[i]] })) },
{ agreed: REQS.map((id, i) => ({ id, text: `${TITLES[i]} works` })) }).outline;
const CARE = { position: 'balanced', chosenBy: 'person', worcaPick: 'thorough', reason: 'Worca picks Thorough: it touches payments',
  facts: { touches: ['payments'], requirements: 3, subsystems: [], screens: false, size: 'small' }, at: now };
// The recorded wf_default replay's Build frame (test/fixtures/run-replay): a live run 4 whose bar reads Build.
const REPLAY = JSON.parse(readFileSync(new URL('../test/fixtures/run-replay/wf_default.json', import.meta.url), 'utf8'));
const BUILD = REPLAY.frames[15];   // test/helpers/shape-overview-card.mjs RUN.working: the Build stage
function liveRun(pid, { pendingQuestion = null, slice = null } = {}) {
  const orch = new EventEmitter();
  orch.state = { ...BUILD, stepper: REPLAY.stepper, status: 'running', pipelineId: pid, ...(pendingQuestion ? { active: [], shaping: { approved: { file: 'plan.md' } } } : {}) };
  orch.getState = () => orch.state;
  if (slice) orch.runShape = { slice };
  for (const m of ['pause', 'stop', 'answer']) orch[m] = () => true;
  runs.set(`run-${pid}`, { id: `run-${pid}`, kind: 'run', pipelineId: pid, status: 'running', events: [], pendingQuestion, projectDir: proj, startedAt: now, orch });
}
// Slice 6: the role feature's requirements, owned across runs (Design in runs 2 and 4) plus one Compliance confirms.
const ROLE_OWNS = [['R-po-1'], ['R-ux-1', 'R-ux-2'], ['R-arch-1'], ['R-ux-3'], ['R-po-2']];
const ROLE_OUTLINE = normalizeOutline({ why: 'People tag runs and filter the Runs list by tag.', leftOut: [], confirmed: [{ id: 'R-comp-1', role: 'compliance' }],
  slices: TITLES.map((title, i) => ({ id: `s${i + 1}`, title, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`],
    dependsOn: [], estimate: 'medium', requirements: ROLE_OWNS[i] })) },
{ agreed: [...ROLE_OWNS.flat().map((id) => ({ id, text: `${id} works` })), { id: 'R-comp-1', text: 'Tags stay in the EU' }], smallRuns: true }).outline;
const ROLE_KINDS = { 'R-comp-1': { kind: 'confirmed', role: 'compliance' } };
// Slice 11: the Mark cell's feature, 2 confirmed requirements left to mark at Ship.
const MARK_OUTLINE = normalizeOutline({ why: 'People tag runs and filter the Runs list by tag.', leftOut: [],
  confirmed: [{ id: 'R-comp-1', role: 'compliance' }, { id: 'R-comp-2', role: 'compliance' }],
  slices: TITLES.map((title, i) => ({ id: `s${i + 1}`, title, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`],
    dependsOn: [], estimate: 'medium', requirements: ROLE_OWNS[i] })) },
{ agreed: [...ROLE_OWNS.flat().map((id) => ({ id, text: `${id} works` })), { id: 'R-comp-1', text: 'Tags stay in the EU' },
  { id: 'R-comp-2', text: 'Tags are kept for a year' }], smallRuns: true }).outline;
const MARK_KINDS = { ...ROLE_KINDS, 'R-comp-2': { kind: 'confirmed', role: 'compliance' } };
function seed(tag, title, fourth, { shipped = false, all = false, outline = OUTLINE, kinds = null, ask = false } = {}) {
  const id = (n) => `${tag}00000${n}`;
  pipeline(id(1), 'done', `${title} · 1/5: ${TITLES[0]}`, { source: 'main', feature: `feat/${tag}1` });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true, care: CARE }), id(1));
  const f = createSliceFeature({ pipelineId: id(1), projectDir: proj, title,
    outline, perspectives: ['product', 'architect'], workflowId: 'wf_shape', smallRuns: true,
    care: { position: CARE.position, chosenBy: CARE.chosenBy, worcaPick: CARE.worcaPick }, ...(kinds ? { requirementKinds: kinds } : {}) });
  const statuses = { 2: 'done', 3: 'done', 4: fourth, 5: shipped || all ? 'done' : null };
  for (const n of [2, 3, 4, 5]) {
    if (!statuses[n]) continue;
    pipeline(id(n), statuses[n], `${title} · ${n}/5: ${TITLES[n - 1]}`, { source: `feat/${tag}${n - 1}`, feature: `feat/${tag}${n}` });
    const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(f.id, n).ticket_id;
    getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(id(n), t);
  }
  if (fourth === 'running') liveRun(id(4), ask ? { slice: { feature: f.id, index: 4 },
    pendingQuestion: { id: 'plan-n_refine-1', kind: 'plan', nodeId: 'n_refine', executionId: 'x:n_refine:1',
      plan: { nodeId: 'n_refine', port: 'plan', file: 'plan.md', round: 1, revisable: true }, stop: planStop({ run: 4, node: 'n_refine' }) } } : {});
  if (all) {
    // The Verifier's clean check of the head it ships: with the flag on, a finished feature is ready to ship only then.
    execFileSync('git', ['branch', `feat/${tag}5`], { cwd: proj });
    const o = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(f.id).outline);
    o.verify = { checks: [{ round: 1, state: 'clean', head: { index: 5, pipelineId: id(5) }, headSha: execFileSync('git', ['rev-parse', `feat/${tag}5`], { cwd: proj, encoding: 'utf8' }).trim(), result: { held: [], gaps: [] } }] };
    getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(o), f.id);
  }
  if (shipped) {
    for (const [n, pr] of [[3, 12], [4, 13], [5, 14]]) {
      getDb().prepare("UPDATE pipelines SET pr_url = ?, pr_number = ?, pr_state = 'OPEN' WHERE id = ?").run(`https://github.com/proof/app/pull/${pr}`, pr, id(n));
    }
    getDb().prepare("UPDATE shape_features SET ship_mode = 'stacked' WHERE id = ?").run(f.id);
  }
  return f.id;
}
const IDS = { working: seed('ow', 'Run tags', 'running'), paused: seed('op', 'Run tags, paused', 'paused'),
  'open-pr': seed('or', 'Run tags, shipped', 'done', { shipped: true }),
  roles: seed('oq', 'Run tags, by role', 'running', { outline: ROLE_OUTLINE, kinds: ROLE_KINDS, ask: true }),
  ship: seed('os', 'Run tags, at Ship', 'done', { all: true, outline: ROLE_OUTLINE, kinds: ROLE_KINDS }),
  // Slice 11: the Mark cell, and the chat card's feature (hex ids: the card reads its run over /api/ask/runs/:id).
  mark: seed('om', 'Run tags, two marks', 'done', { all: true, outline: MARK_OUTLINE, kinds: MARK_KINDS }),
  chat: seed('ac', 'Run tags, in chat', 'running', { outline: ROLE_OUTLINE, kinds: ROLE_KINDS, ask: true }),
  // Slice 22: run 4 stopped, then Re-plan the rest (a fired re-plan ticket whose run asks nothing yet) or Cancel the rest.
  'replan-after-stop': seed('ox', 'Run tags, re-planning', 'stopped'), 'cancel-after-stop': seed('oy', 'Run tags, canceled', 'stopped') };
{
  const t = createTicket({ title: 'Re-plan the rest', projectDir: proj, request: {}, runAtMs: Date.now() });
  pipeline('ox000009', 'running', 'Run tags, re-planning · re-plan', { source: 'feat/ox3', feature: 'feat/ox9' });
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run('ox000009', t.id);
  getDb().prepare("UPDATE shape_features SET status = 'replanning', replan_ticket_id = ? WHERE id = ?").run(t.id, IDS['replan-after-stop']);
  const r = cancelRest(IDS['cancel-after-stop']);
  if (!r || r.error) throw new Error(`cancel-after-stop: cancelRest refused (${JSON.stringify(r)})`);
}
const CHAT = (() => {
  const thread = askStore.createThread({ title: 'Run tags, in chat' });
  const cardId = askStore.newAskId('card');
  askStore.appendMessage(thread.id, { role: 'user', text: 'Plan run tags in small runs' });
  askStore.appendMessage(thread.id, { role: 'assistant', status: 'done', text: 'Here is the feature:',
    blocks: [{ kind: 'card', id: cardId, state: 'tracked', card: { type: 'progress', pipelineId: 'ac000001', runId: 'run-ac000001', projectKey: pkey, title: 'Run tags, in chat', status: 'done' } }] });
  askStore.linkRun(thread.id, { runId: 'run-ac000001', cardId, pipelineId: 'ac000001', status: 'done' });
  recordShapePlan({ threadId: thread.id, cardId, title: 'Run tags, in chat' });
  return { threadId: thread.id };
})();
log(`server ${base} · features ${Object.entries(IDS).map(([s, id]) => `${s} ${id}`).join(', ')}`);

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-ovcard-profile-'));
chrome = spawn(CHROME, ['--headless=new', ...SANDBOX, '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  `--window-size=${WIDE},900`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', 'about:blank'],
{ stdio: ['ignore', 'pipe', 'pipe'] });
let wsUrl = null; let cdpPort = null;
const deadline = Date.now() + 60_000;
while (!wsUrl && Date.now() < deadline) {
  try {
    cdpPort ||= Number(readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || null;
    if (!cdpPort) { await sleep(200); continue; }
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (page) wsUrl = page.webSocketDebuggerUrl; else await sleep(200);
  } catch { await sleep(250); }
}
if (!wsUrl) { console.error('no devtools target after 60s'); await shutdown(1); }
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let msgId = 0; const pending = new Map(); const errors = []; const loaded = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id != null) { const p = pending.get(m.id); pending.delete(m.id); if (p) (m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result)); return; }
  if (m.method === 'Page.loadEventFired') loaded.push(Date.now());
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
function cdp(method, params = {}, ms = 15000) {
  const id = ++msgId;
  return new Promise((res, rej) => {
    const to = setTimeout(() => { pending.delete(id); rej(new Error(`CDP TIMEOUT ${method}`)); }, ms);
    pending.set(id, { res: (v) => { clearTimeout(to); res(v); }, rej: (er) => { clearTimeout(to); rej(er); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`EVAL: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${expr.slice(0, 400)}`);
  return r.result.value;
}
async function waitFor(expr, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ev(expr)) return true; await sleep(150); }
  check(false, `waiting for ${what}`);
  return false;
}
async function open(url) {
  const n = loaded.length;
  await cdp('Page.navigate', { url });
  const end = Date.now() + 20000;
  while (loaded.length === n && Date.now() < end) await sleep(100);
  await sleep(600);
}
const width = (w, height = 1000) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height, deviceScaleFactor: 1, mobile: false });
async function setTheme(t) {
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(t)};0`);
  await sleep(200);
}
async function key(k) {
  const code = { Tab: 9, Enter: 13 }[k] || 0;
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
  await sleep(120);
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `overview-card-${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(path.basename(file));
  return file;
}
/** R-qa-14: a shot as tall as the page down to its last part (the narrowed line, Show all, the runs and the open stops),
 *  so nothing a role state changes is cut off below 1000px: the viewport grows to it, then goes back. */
async function tallShot(name, w) {
  const bottom = await ev(`(() => { const g = document.querySelector(${JSON.stringify(PAGE)}); window.scrollTo(0, 0);
    for (let n = g; n; n = n.parentElement) n.scrollTop = 0;
    return Math.ceil(Math.max(...[...g.querySelectorAll('.gpage-card, ol.chat-rc-stops, .gpage-narrow, .gpage-runs, p.gpage-ship')]
      .filter((x) => !x.closest('[hidden]')).map((x) => x.getBoundingClientRect().bottom))); })()`);
  await width(w, Math.max(1000, bottom + 32)); await sleep(300);
  const file = await shot(name);
  await width(w); await sleep(150);
  return file;
}
const SKIP_WELCOME = `(() => { const m = document.getElementById('welcome-modal'); if (!m || m.classList.contains('hidden') || m.hidden) return 0;
  const b = [...m.querySelectorAll('button')].find((x) => /^Skip\\b/.test(x.textContent.trim())); if (b) b.click(); return 1; })()`;
const PAGE = '#group-detail .gpage';
const CARD = `${PAGE} .gpage-card`;
const ready = (id) => `(() => { const g = document.querySelector(${JSON.stringify(PAGE)}); return !!g && location.hash.startsWith('#feature/${id}')
  && !!g.querySelector('.gpage-card > .gpage-route .rd-route-row') && !!g.querySelector('.run-members'); })()`;
async function go(id) {
  await ev(`location.hash=${JSON.stringify(`#feature/${id}`)};0`);
  await waitFor(ready(id), `#feature/${id}: the Overview card`);
  await sleep(500);
}
const MEASURE = `(() => {
  const c = document.querySelector(${JSON.stringify(CARD)});
  const se = document.scrollingElement;
  const bar = c.querySelector('.run-status-bar');
  const shown = (n) => !n.closest('[hidden]') && !!n.offsetParent;
  return { headButtons: c.querySelectorAll('.rd-sheet-head :is(button, [role="button"])').length,
    nextMain: [...c.querySelectorAll('.rd-sheet-head [data-act="next-main"]')].filter(shown).map((b) => b.textContent),
    barPrimaries: [...document.querySelectorAll(${JSON.stringify(PAGE)} + ' .gpage-bar .btn-primary')].filter(shown).length,
    word: c.querySelector('.run-status-word')?.textContent ?? null, detail: c.querySelector('.run-status-detail')?.textContent ?? null,
    order: [...c.children].map((x) => x.classList.contains('gpage-labels') ? 'labels' : x.classList.contains('gpage-route') ? 'route'
      : x.classList.contains('gpage-tiles') ? 'tiles' : x.classList[0]),
    cardWidth: Math.round(c.getBoundingClientRect().width),
    facts: [...c.querySelectorAll(':scope > .rd-kv:not(.gpage-labels) > .rd-kv-row:not([hidden]) .rd-kv-k')].map((x) => x.textContent),
    tiles: [...c.querySelectorAll(':scope > .gpage-tiles > .rd-stats > div')].map((t) => { const r = t.getBoundingClientRect();
      return { value: t.querySelector('b').textContent, label: t.querySelector(':scope > span').textContent, top: Math.round(r.top), left: Math.round(r.left) }; }),
    // A tile is read, never pressed: no focusable element (a link, a control or a tabindex) inside the row.
    tileFocusable: c.querySelectorAll('.gpage-tiles :is(a[href], button, input, select, textarea, [tabindex])').length,
    labelsAbove: [...c.querySelectorAll(':scope > .gpage-labels > .rd-kv-row:not([hidden])')].map((r) =>
      r.querySelector('.rd-kv-k').getBoundingClientRect().bottom <= r.querySelector('.rd-kv-v').getBoundingClientRect().top + 1),
    under: [...c.parentElement.children].slice([...c.parentElement.children].indexOf(c) + 1).map((x) => x.classList[0]),
    labels: [...c.querySelectorAll(':scope > .gpage-labels > .rd-kv-row:not([hidden]) .rd-kv-k')].map((x) => x.textContent),
    effort: c.querySelector('.gpage-labels .effort-label')?.textContent ?? null,
    goal: [...c.querySelectorAll(':scope > .gpage-labels > .rd-kv-row')].find((r) => r.querySelector('.rd-kv-k')?.textContent === 'Goal')
      ?.querySelector('.rd-kv-v')?.textContent ?? null,
    route: [...c.querySelectorAll('.gpage-route .rd-route-row')].map((r) => [r.querySelector('.rd-route-place').textContent, r.querySelector('.rd-route-second').textContent]),
    chain: c.querySelector('.run-status-group:not([hidden]) .run-chain-label')?.textContent ?? null,
    bar: bar ? { hidden: bar.hidden || !bar.offsetParent, name: bar.getAttribute('aria-label') } : null,
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
})()`;
async function axName(selector) {
  const { result } = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  if (!result.objectId) return null;
  const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  return { role: nodes[0].role?.value, name: nodes[0].name?.value };
}
/** Tab from the Overview tab until the run bar has the focus (at most 10 presses). */
async function tabToBar() {
  await ev(`document.querySelector(${JSON.stringify(`${PAGE} .gpage-tabs .rd-tab[data-tab="runs"]`)}).focus();0`);
  let presses = 0;
  while (presses < 10 && !(await ev('!!document.activeElement?.matches(".run-status-bar")'))) { await key('Tab'); presses += 1; }
  return { presses, reached: await ev('document.activeElement?.matches(".run-status-bar") ?? false') };
}

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('DOM.enable'); await cdp('Accessibility.enable');
await width(WIDE);
await open(`${base}/?proof=overview#runs`);
await waitFor('!!document.body', 'the app shell');
await ev(SKIP_WELCOME);
check(/\bshaperSmallRuns\b/.test(await ev('document.documentElement.dataset.flags || ""')), 'the page has shaperSmallRuns on');

const ROUTE = {
  working: [['feat/ow3', '3 of 5 runs are in it'], ['Pull request', 'Opens at Ship'], ['main', 'When the feature ships']],
  paused: [['feat/op3', '3 of 5 runs are in it'], ['Pull request', 'Opens at Ship'], ['main', 'When the feature ships']],
  'open-pr': [['feat/or5', 'All 5 runs are in it'], ['Pull request', '#12 to #14 are open'], ['main', 'When the feature ships']],
  'working-product': [["The feature's branch", '3 of 5 runs are in it'], ['Pull request', 'Opens at Ship'], ['The base branch', 'When the feature ships']],
};
async function proveState(state, id, widths) {
  await width(WIDE); await setTheme('light');
  await go(id);
  if (state === 'working' || state === 'working-product') {
    const want = state === 'working' ? 'Run 4: Build' : 'The run going now: Build';
    await waitFor(`document.querySelector(${JSON.stringify(`${CARD} .run-status-bar`)})?.getAttribute('aria-label') === ${JSON.stringify(want)}`, `${state}: the run bar named ${want}`, 10000);
    const ax = await axName(`${CARD} .run-status-bar`);
    results.ax[state] = ax;
    check(ax?.name === want, `${state} AX: the run bar is named "${want}" (${JSON.stringify(ax)})`);
    results.keys[state] = await tabToBar();
    check(results.keys[state].reached, `${state} keyboard: Tab from the Overview tab reaches the run bar (${results.keys[state].presses} presses)`);
  }
  for (const theme of THEMES) {
    for (const w of widths) {
      await width(w); await setTheme(theme);
      // A notice (the role defaults one on a fresh HOME) would cover the card: dismiss every toast first.
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE);
      results.measures.push({ state, theme, width: w, ...m });
      const where = `${state} ${theme} ${w}px`;
      check(m.headButtons === 0, `${where}: no button in .rd-sheet-head`);
      check(m.barPrimaries === 0, `${where}: no .btn-primary in .gpage-bar (${m.barPrimaries})`);
      if (state === 'paused') check(m.word === 'Paused', `${where}: the status head reads Paused (${m.word})`);
      check(m.order.slice(0, 5).join(',') === 'rd-sheet-head,labels,route,rd-kv,tiles', `${where}: head, label rows, Where the work is, facts, tiles (${m.order.join(', ')})`);
      check(m.facts.join(',') === 'Project', `${where}: the only fact row shown is Project (${m.facts.join(', ')})`);
      checkTiles(m, where, w === WIDE ? 'row' : null);
      check(JSON.stringify(m.route) === JSON.stringify(ROUTE[state]), `${where}: the route reads ${JSON.stringify(m.route)}`);
      check(m.labels.join(',') === 'Goal,Effort,Requirements', `${where}: the label rows ${m.labels.join(', ')}`);
      check(m.effort === 'Balanced · 5 runs', `${where}: the Effort row reads ${m.effort}`);
      check(m.goal === 'Let people tag runs.', `${where}: the Goal row reads the request's first sentence, not the split reason (${m.goal})`);
      if (state !== 'open-pr') check(m.chain === '3 done', `${where}: the runs-done bar reads ${m.chain}`);
      if (state === 'paused') check(m.bar && m.bar.hidden, `${where}: the run bar is hidden while paused`);
      if (state === 'working') check(m.bar && !m.bar.hidden, `${where}: the run bar shows while run 4 goes`);
      if (w === NARROW) check(m.scrollWidth <= m.clientWidth, `${where}: no sideways scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      await shot(`${state}-${w}-${theme}`);
    }
  }
  if (state === 'working') await proveCardWidths(state);
}
/** The tiles in TILE_LABELS order, none focusable; `layout` 'row' (one row) or 'grid' (2 × 2). */
function checkTiles(m, where, layout) {
  const labels = m.tiles.map((t) => t.label);
  check(labels.length === 4 && labels.join(',') === TILE_LABELS.join(','), `${where}: the tiles ${JSON.stringify(m.tiles.map((t) => [t.value, t.label]))}`);
  check(m.tileFocusable === 0, `${where}: nothing in .gpage-tiles takes the focus (${m.tileFocusable})`);
  const order = m.under.filter((c) => UNDER_CARD.includes(c));
  check(order.join(',') === UNDER_CARD.filter((c) => order.includes(c)).join(',') && order.includes('gpage-runs'),
    `${where}: under the card ${m.under.join(', ')}`);
  const tops = new Set(m.tiles.map((t) => t.top)); const lefts = new Set(m.tiles.map((t) => t.left));
  if (layout === 'row') check(tops.size === 1 && lefts.size === 4, `${where}: the tiles stand in one row (${tops.size} × ${lefts.size})`);
  if (layout === 'grid') check(tops.size === 2 && lefts.size === 2, `${where}: the tiles stand 2 × 2 (${tops.size} rows, ${lefts.size} columns)`);
}
/** Light only: a viewport that makes the card 520px (tiles 2 × 2) and 420px (label rows' labels above their values). The
 *  card's offset from the viewport is measured at 360px; a card width more than 2px off fails. */
async function proveCardWidths(state) {
  await setTheme('light');
  await width(NARROW);
  await sleep(300);
  const offset = NARROW - (await ev(MEASURE)).cardWidth;
  for (const card of CARD_WIDTHS) {
    await width(card + offset);
    await ev('window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
    await sleep(300);
    const m = await ev(MEASURE);
    results.measures.push({ state, theme: 'light', width: card + offset, card, ...m });
    const where = `${state} light card ${card}px`;
    check(Math.abs(m.cardWidth - card) <= 2, `${where}: the card measures ${m.cardWidth}px (viewport ${card + offset})`);
    check(m.scrollWidth <= m.clientWidth, `${where}: no sideways scroll (${m.scrollWidth} <= ${m.clientWidth})`);
    checkTiles(m, where, card === 520 ? 'grid' : null);
    if (card === 420) check(m.labelsAbove.length > 0 && m.labelsAbove.every(Boolean), `${where}: each label row's .rd-kv-k sits above its .rd-kv-v (${m.labelsAbove})`);
    await shot(`${state}-card${card}-light`);
  }
}
await proveState('working', IDS.working, [WIDE, NARROW]);
await proveState('paused', IDS.paused, [WIDE, NARROW]);
await proveState('open-pr', IDS['open-pr'], [WIDE]);

// ---- slice 11 (one next step): the status head's one main, still technical (no lead yet).
const NEXT_WANT = { 'your-turn': { word: 'Needs you', main: 'Re-plan run 4' }, mark: { word: 'Needs you', main: 'Mark 2 requirements' } };
/** Tab from the Overview tab until the head's main has the focus (at most 15 presses). */
async function tabToMain() {
  await ev(`document.querySelector(${JSON.stringify(`${PAGE} .gpage-tabs .rd-tab[data-tab="runs"]`)}).focus();0`);
  let presses = 0;
  while (presses < 15 && !(await ev('!!document.activeElement?.matches(\'[data-act="next-main"]\')'))) { await key('Tab'); presses += 1; }
  return { presses, reached: await ev('document.activeElement?.matches(\'[data-act="next-main"]\') ?? false') };
}
async function proveNext(state, id) {
  const want = NEXT_WANT[state];
  await width(WIDE); await setTheme('light');
  await go(id);
  await waitFor(`!!document.querySelector(${JSON.stringify(`${CARD} .rd-sheet-head [data-act="next-main"]`)})`, `${state}: the head's main`, 10000);
  const ax = await axName(`${CARD} .rd-sheet-head [data-act="next-main"]`);
  results.ax[state] = ax;
  check(ax?.role === 'button' && ax?.name === want.main, `${state} AX: the head's main is a button named "${want.main}" (${JSON.stringify(ax)})`);
  results.keys[state] = await tabToMain();
  check(results.keys[state].reached, `${state} keyboard: Tab from the Overview tab reaches the head's main (${results.keys[state].presses} presses)`);
  for (const theme of THEMES) {
    for (const w of [WIDE, NARROW]) {
      await width(w); await setTheme(theme);
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE);
      results.measures.push({ state, theme, width: w, ...m });
      const where = `${state} ${theme} ${w}px`;
      check(JSON.stringify(m.nextMain) === JSON.stringify([want.main]), `${where}: exactly 1 main in the status head, "${want.main}" (${JSON.stringify(m.nextMain)})`);
      check(m.word === want.word, `${where}: the state word reads ${want.word} (${m.word})`);
      check(m.barPrimaries === 0, `${where}: no .btn-primary in .gpage-bar (${m.barPrimaries})`);
      if (w === NARROW) check(m.scrollWidth <= m.clientWidth, `${where}: no sideways scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      await shot(`${state}-${w}-${theme}`);
    }
  }
  if (state === 'mark') {
    await width(WIDE); await setTheme('light');
    await ev(`document.querySelector(${JSON.stringify(`${CARD} .rd-sheet-head [data-act="next-main"]`)}).click();0`);
    const landed = await waitFor(`location.hash.endsWith('/requirements') && !!document.querySelector('[data-ship-card]')?.contains(document.activeElement)`,
      'mark: the press lands the focus inside the Ship card', 10000);
    const at = await ev('document.activeElement?.dataset?.act || document.activeElement?.tagName || null');
    check(landed, `mark: the head's main opens Requirements and focuses ${at} inside [data-ship-card]`);
  }
}
await proveNext('your-turn', IDS.roles);
await proveNext('mark', IDS.mark);
// The chat card's your-turn cell: the state line's main at the right of the word, 1280px.
for (const theme of THEMES) {
  await width(WIDE); await setTheme(theme);
  await open(`${base}/?proof=overview-chat-${theme}#chat/${CHAT.threadId}`);
  await ev(SKIP_WELCOME);
  const sel = '.chat-rc .chat-rc-status [data-act="next-main"]';
  if (await waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, `chat-your-turn ${theme}: the state line's main`, 15000)) {
    await ev(`document.querySelector(${JSON.stringify(sel)}).closest('.chat-rc').scrollIntoView({ block: 'start' }); document.activeElement?.blur?.(); 0`);
    await sleep(300);
    const c = await ev(`(() => { const card = document.querySelector('.chat-rc'); const shown = (n) => !n.closest('[hidden]') && !!n.offsetParent;
      return { mains: [...card.querySelectorAll('[data-act="next-main"]')].filter(shown).map((b) => b.textContent),
        primaries: [...card.querySelectorAll('.btn-primary')].filter(shown).length, word: card.querySelector('.chat-rc-status .run-status-word')?.textContent ?? null }; })()`);
    results.measures.push({ state: 'chat-your-turn', theme, width: WIDE, ...c });
    check(JSON.stringify(c.mains) === JSON.stringify(['Re-plan run 4']) && c.primaries === 1 && c.word === 'Needs you',
      `chat-your-turn ${theme}: the state line reads Needs you with 1 main, the card's one primary (${JSON.stringify(c)})`);
    await shot(`chat-your-turn-${WIDE}-${theme}`);
  }
}
// ---- slice 22: after Re-plan the rest or Cancel the rest from a stopped run, the head, its main and the Runs row say the
// step's own words: no stopped run, no Resume, no button.
const CLOSED_WANT = { 'replan-after-stop': { word: 'Working', detail: 'Re-planning the rest', title: 'Run tags, re-planning' },
  'cancel-after-stop': { word: 'Canceled', detail: 'The rest was canceled', title: 'Run tags, canceled' } };
const STALE = /stopped|Stopped at|Resume/;
async function proveClosed(state, id) {
  const want = CLOSED_WANT[state];
  for (const theme of THEMES) {
    for (const w of [WIDE, NARROW]) {
      if (w === NARROW && theme === 'dark') continue;
      await width(w); await setTheme(theme);
      await go(id);
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE);
      const acts = await ev(`(() => { const a = document.querySelector(${JSON.stringify(`${CARD} .rd-head-acts`)});
        return { mains: a ? a.querySelectorAll('[data-act="next-main"]').length : 0,
          head: document.querySelector(${JSON.stringify(`${CARD} .run-status`)})?.textContent ?? '' }; })()`);
      results.measures.push({ state, theme, width: w, ...m });
      const where = `${state} ${theme} ${w}px`;
      check(m.word === want.word && m.detail === want.detail, `${where}: the status head reads ${want.word} · ${want.detail} (${m.word} · ${m.detail})`);
      check(acts.mains === 0 && m.nextMain.length === 0, `${where}: no [data-act="next-main"] in .rd-head-acts (${acts.mains})`);
      check(!STALE.test(acts.head), `${where}: the head names no stopped run and no Resume ("${acts.head}")`);
      if (w === NARROW) check(m.scrollWidth <= m.clientWidth, `${where}: no sideways scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      await shot(`${state}-${w}-${theme}`);
    }
  }
  // The Runs row: its runs-row-sub line starts with the step's words, and the row holds no button.
  await width(WIDE); await setTheme('light');
  await ev('location.hash="#runs";0');
  const rowSel = `[...document.querySelectorAll('.runs-row')].find((a) => a.querySelector('.runs-row-title')?.textContent.endsWith(${JSON.stringify(want.title)}))`;
  await waitFor(`!!(${rowSel})`, `${state}: the Runs row`, 15000);
  const row = await ev(`(() => { const a = ${rowSel}; return { sub: a.querySelector('.runs-row-sub')?.textContent ?? '', buttons: a.querySelectorAll('button').length }; })()`);
  check(row.sub.startsWith(want.detail) && !STALE.test(row.sub) && row.buttons === 0, `${state} Runs row: runs-row-sub starts with ${want.detail}, no stopped run, no button (${JSON.stringify(row)})`);
}
await proveClosed('replan-after-stop', IDS['replan-after-stop']);
await proveClosed('cancel-after-stop', IDS['cancel-after-stop']);
// The Product lead last, then a reload: the page reads the lead once per load.
await post('PUT', '/api/answerer', { lead: 'product' });
await open(`${base}/?proof=overview-product#feature/${IDS.working}`);
await ev(SKIP_WELCOME);
await proveState('working-product', IDS.working, [WIDE]);

// ---- slice 6 (R-ux-2): the role row and the narrowed runs, read with an Engineering lead (it asks), after a reload.
await post('PUT', '/api/answerer', { lead: 'architect' });
await open(`${base}/?proof=overview-roles#feature/${IDS.roles}`);
await ev(SKIP_WELCOME);
const ROLE_MEASURE = `(() => {
  const g = document.querySelector(${JSON.stringify(PAGE)});
  const se = document.scrollingElement;
  const vis = (n) => !!n && !n.hidden && !n.closest('[hidden]') && !!n.offsetParent;
  const line = g.querySelector('.gpage-narrow .gpage-narrow-line');
  const buttons = [...g.querySelectorAll('.gpage-card button.ov-role')];
  const names = buttons.map((b) => { const n = b.querySelector('.ov-role-name'); const br = b.getBoundingClientRect(); const nr = n.getBoundingClientRect();
    return { role: b.dataset.role, inside: nr.right <= br.right + 1, ellipsis: getComputedStyle(n).textOverflow === 'ellipsis', cut: n.scrollWidth > n.clientWidth }; });
  return { roles: buttons.map((b) => [b.dataset.role, b.getAttribute('aria-pressed'), b.getAttribute('aria-label')]),
    columns: new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().left))).size, names,
    line: line ? line.textContent : null, live: line ? line.getAttribute('aria-live') : null, lineShown: !!line && !line.closest('[hidden]'),
    showAll: vis(g.querySelector('.gpage-narrow-all')), ship: vis(g.querySelector('p.gpage-ship')), order: vis(g.querySelector('.gpage-order')),
    table: vis(g.querySelector('.gpage-runs')), rows: [...g.querySelectorAll('.gpage-runs .run-member')].map((li) => [li.dataset.key, li.querySelector('.run-member-state')?.textContent]),
    stops: g.querySelector('ol.chat-rc-stops')?.outerHTML ?? null, scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
})()`;
const press = (role) => ev(`(() => { const b = document.querySelector(${JSON.stringify(PAGE)} + ' .gpage-card button.ov-role[data-role="' + ${JSON.stringify(role)} + '"]'); if (b) b.click(); return !!b; })()`);
const clearRoles = () => ev(`(() => { document.querySelector(${JSON.stringify(PAGE)} + ' .gpage-narrow-all')?.click(); return 0; })()`);
const ROLE_STATES = [
  ['roles-your-mark', IDS.ship, null],
  ['roles-filter-design', IDS.roles, 'design'],
  ['roles-filter-asking-stop', IDS.roles, 'engineering'],
];
for (const [state, id, role] of ROLE_STATES) {
  for (const theme of THEMES) {
    for (const w of [WIDE, NARROW]) {
      await width(w); await setTheme(theme);
      await go(id);
      await waitFor(`!!document.querySelector(${JSON.stringify(`${CARD} button.ov-role`)})`, `${state}: the role buttons`, 10000);
      await clearRoles();
      const before = await ev(ROLE_MEASURE);
      const where = `${state} ${theme} ${w}px`;
      check(before.roles.length > 0 && before.roles[0][0] === 'engineering' && /^Engineering, asks, /.test(before.roles[0][2]), `${where}: the asking role first, "asks" (${JSON.stringify(before.roles[0])})`);
      check(before.roles.every((r) => r[1] === 'false'), `${where}: no role pressed before a press`);
      check(before.live === 'polite' && before.lineShown && before.line === '', `${where}: an empty polite live line (aria-live ${before.live})`);
      if (role) { check(await press(role), `${where}: pressed ${role}`); await sleep(300); }
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); 0');
      const m = await ev(ROLE_MEASURE);
      results.measures.push({ state, theme, width: w, role, ...m });
      if (state === 'roles-your-mark') check(m.roles.some((r) => r[0] === 'compliance' && /, your mark, /.test(r[2])), `${where}: Compliance reads "your mark" (${JSON.stringify(m.roles)})`);
      if (role) {
        check(m.roles.find((r) => r[0] === role)?.[1] === 'true', `${where}: ${role} has aria-pressed="true"`);
        check(/ · \d+ runs?$/.test(m.line || '') && m.live === 'polite', `${where}: the narrowed line "${m.line}" in a polite live region`);
        check(m.showAll && !m.ship && !m.order, `${where}: Show all shows; .gpage-ship and .gpage-order are hidden`);
        check(m.stops === before.stops, `${where}: ol.chat-rc-stops is unchanged`);
        check(!!m.stops, `${where}: the stops list present while narrowed`);
      }
      if (role === 'design') check(JSON.stringify(m.rows) === JSON.stringify([['oq000002', 'R-ux-1, R-ux-2 · built'], ['oq000004', 'R-ux-3 · waiting for you']]), `${where}: the Design runs ${JSON.stringify(m.rows)}`);
      if (state === 'roles-filter-asking-stop') check(!!m.stops, `${where}: the open stop is listed`);
      if (w === NARROW) {
        check(m.scrollWidth <= m.clientWidth, `${where}: no sideways scroll (${m.scrollWidth} <= ${m.clientWidth})`);
        check(m.columns === 1, `${where}: one column of roles (${m.columns})`);
        check(m.names.every((n) => n.inside && n.ellipsis), `${where}: each role name ends inside its button, styled to cut with an ellipsis (${JSON.stringify(m.names.filter((n) => !n.inside || !n.ellipsis))})`);
        if (state === 'roles-your-mark') {
          // A long name: the last role's button narrowed until its name has half its room; the name must then be cut,
          // with the ellipsis, still inside the button, and the button still named in full. The probe's width goes after.
          const long = await ev(`(() => { const bs = [...document.querySelectorAll(${JSON.stringify(`${CARD} button.ov-role`)})]; const b = bs.at(-1);
            const n = b.querySelector('.ov-role-name'); const full = n.scrollWidth;
            b.style.boxSizing = 'border-box';
            for (let px = Math.floor(b.getBoundingClientRect().width); px > 40 && n.clientWidth > full * 0.6; px -= 1) { b.style.width = px + 'px'; b.style.maxWidth = b.style.width; }
            return { role: b.dataset.role, name: b.getAttribute('aria-label'), width: b.style.width }; })()`);
          await sleep(150);
          const lm = await ev(ROLE_MEASURE);
          const ln = lm.names.find((n) => n.role === long.role);
          results.measures.push({ state: 'roles-long-name', theme, width: w, longName: { ...long, ...ln } });
          check(ln && ln.cut && ln.ellipsis && ln.inside && lm.roles.find((r) => r[0] === long.role)?.[2] === long.name,
            `${where}: a long role name (${long.role} at ${long.width}) is cut with an ellipsis inside its button, named in full (${JSON.stringify(ln)})`);
          await tallShot(`roles-long-name-${w}-${theme}`, w);
          await ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(`${CARD} button.ov-role`)})].at(-1); b.style.width = ''; b.style.maxWidth = ''; b.style.boxSizing = ''; return 0; })()`);
          await sleep(150);
        }
      }
      await tallShot(`${state}-${w}-${theme}`, w);
      if (w === NARROW && state === 'roles-filter-design') {
        // A role with no run: the line alone, "Compliance · 0 runs", and no table.
        await press('compliance'); await sleep(300);
        const z = await ev(ROLE_MEASURE);
        results.measures.push({ state: 'roles-zero-runs', theme, width: w, role: 'compliance', ...z });
        check(z.line === 'Compliance · 0 runs' && !z.table, `${where}: Compliance narrows to "0 runs" with no table ("${z.line}", table ${z.table})`);
        await tallShot(`roles-zero-runs-${w}-${theme}`, w);
      }
      await clearRoles();
    }
  }
}
check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each shot beside its still.
const STILL = { working: 'A-overview-working-', paused: 'A-overview-paused-', 'open-pr': 'A-overview-shipped-', 'working-product': 'A-overview-working-product-',
  'your-turn': 'A-overview-your-turn-', mark: 'A-overview-mark-', 'chat-your-turn': 'E-chat-card-your-turn-',
  // Slice 22: the mock has no re-planning or canceled head; the feature still is the layout they are compared with.
  'replan-after-stop': 'A-overview-working-', 'cancel-after-stop': 'A-overview-working-' };
const ROLE_STILL = { 'roles-your-mark': 'C-roles-your-mark-', 'roles-long-name': 'C-roles-your-mark-', 'roles-zero-runs': 'C-roles-filter-design-', 'roles-filter-design': 'C-roles-filter-design-', 'roles-filter-asking-stop': 'C-roles-filter-asking-stop-' };
// The your-turn and Mark cells have their own stills at every width (the mock draws them once).
const OWN_STILL = new Set(['your-turn', 'mark', 'chat-your-turn']);
const still = (state, theme, w, card) => `${STILLS ? `${STILLS}/` : ''}${ROLE_STILL[state] || (OWN_STILL.has(state) ? STILL[state] : w === NARROW || card ? 'A-overview-narrow-' : STILL[state])}${theme}.png`;
const REGIONS = [
  ['The status head: dot, state word and detail; no button while Worca works or the feature is paused', 'slice 4, matches'],
  ['The runs-done bar "3 done" and the current run\'s Plan / Build / Review / Ready bar', 'slice 4, matches'],
  ['The label rows Goal, Effort and Requirements', 'slice 4, matches'],
  ['The Requirements row: one button per role (dot, icon, name, one badge, "{b} of {m}"), the asking role first, 2 columns (1 at 360px)', 'slice 6, built here'],
  ['Pressing a role: the line "{Role} · {n} runs" with Show all in place of Show order, the role\'s runs only, no Ship line, the stops kept', 'slice 6, built here'],
  ['"Where the work is": branch, Pull request, base', 'slice 4, matches'],
  ['The facts: Project only (Labels when there are any); Runs and Total cost are hidden', 'slice 5, matches'],
  ['The four tiles: runs done, requirements built, cost, time; 2 × 2 at a 520px card', 'slice 5, built here; the time reads "58m 0s" where the mock prints "58m", the run page\'s shape'],
  ['The head\'s one main: "Re-plan run 4" on a closed stop, "Mark 2 requirements" at Ship, none while paused; none in the page bar', 'slice 11, built here'],
  ['The chat card\'s state line: the same word and detail, and the main at its right', 'slice 11, built here'],
  ['After Re-plan the rest or Cancel the rest from a stopped run: "Working · Re-planning the rest" or "Canceled · The rest was canceled", no button, the Runs row the same', 'slice 22, built here'],
  ['The sample content: the proof\'s seeded runs, not the mock\'s email feature', 'not built (the brief)'],
];
const rows = [];
for (const m of results.measures) {
  const png = m.card ? `overview-card-${m.state}-card${m.card}-${m.theme}.png` : `overview-card-${m.state}-${m.width}-${m.theme}.png`;
  rows.push(`| ${m.state} | ${m.theme} | ${m.card ? `${m.width} (card ${m.card})` : m.width} | ${png} | ${still(m.state, m.theme, m.width, m.card)} |`);
}
const md = ['# Overview status card proof', '', `Verdict: ${failed ? `FAIL (${failed})` : 'pass'} · ${new Date().toISOString()} · Expert`, '',
  '| State | Theme | Width | App shot | Still |', '|---|---|---|---|---|', ...rows,
  '', '## Regions', '', ...REGIONS.map(([r, mark]) => `- ${r} (${mark})`), '',
  '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'overview-card-proof.md'), md.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(`${failed ? `FAIL ${failed}` : 'PASS'} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
