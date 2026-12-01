#!/usr/bin/env node
// tools/verify-verifier-row-cdp.mjs — headless-Chrome proof of the Verifier row (Shaper slice 14, item G, R-qa-4, R-ux-5)
// on the mock engine with shaperSmallRuns on, at Expert. Three marked features of 4 runs, all done (the seed of
// verifierRowsPhase in tools/verify-small-runs-cards-cdp.mjs and of tools/verify-overview-card-cdp.mjs):
// - `asking`: its Verifier run held live at its n_verify gaps stop, so featureView reads `asking` (a stored check never
//   holds `asking`);
// - `verifying`: its Verifier run live at n_verify;
// - `done`: round 1 found a gap answered with a fix run (run 5, its cause stored on its slice, `gaps`), grey, and round 2
//   passed (`clean`), green (slice 11 of the small runs, D17).
// Slice 9 of the small runs: checking-head, checking-overview and runs-list-checking (verifying), light and dark, 1280px and 360px.
// Cells: runs-list-gap, runs-list-done, feature-page (asking), checking-card (verifying) and waiting-card (asking), in
// light and dark at 1280px, and runs-list-gap, feature-page and checking-card at 360px too, each beside its
// G-verifier-row-* still from STILLS_DIR. Slice 11: the fix run row's cause on the feature page and the chat card (light
// and dark at 1280px, light at 360px) and once for a plain-wording lead (light, 1280px), beside the F-progress-* stills. It measures the check row's and the Verifier row's transparent background, the
// shield's centre against the run rows' dot (1px across, 2px down from the dot-to-title offset), its colour against a
// probe .status-dot of the same tone, the runs-done tile, and no sideways scroll at 360px.
// Writes the PNGs, verifier-row-measure.json and verifier-row-proof.md to SHOTS_DIR.
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4937 SHOTS_DIR=… STILLS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-verifier-row-cdp.mjs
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
const STILLS = process.env.STILLS_DIR || '';
const T0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}\n`);

let chrome = null; let srv = null; let home = null; let proj = null; let profile = null; let failed = 0;
const results = { startedAt: new Date(T0).toISOString(), verdict: null, shots: [], measures: [], checks: [] };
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
home = await mkdtemp(path.join(tmpdir(), 'worca-vrow-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-vrow-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'verifier-row-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-vrow-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# verifier row proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs } = await imp('../ui/server.mjs');
const { getDb } = await imp('../src/core/db.mjs');
const { projectKey } = await imp('../src/core/store.mjs');
const { addProject } = await imp('../src/core/projects.mjs');
const { writeStoreMeta } = await imp('../src/core/artifacts.mjs');
const { createSliceFeature, recordShapePlan } = await imp('../src/core/shape/features.mjs');
const askStore = await imp('../src/core/ask/store.mjs');
const { normalizeOutline } = await imp('../src/shared/shape/slices.mjs');
const { verifyStop, fixCauseText } = await imp('../src/shared/shape/verifier.mjs');
const { VERIFIER_CHECKING } = await imp('../src/shared/shape/working-run.mjs');
const { loadAgentRegistry } = await imp('../src/core/agent-registry.mjs');
const { resolveGraph } = await imp('../src/core/workflows.mjs');
const { buildGraphManifest } = await imp('../src/shared/graph/manifest.mjs');
srv = server;
await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
const post = async (method, url, body) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: HTTP ${r.status} ${await r.text()}`);
};
await post('POST', '/api/settings', { uiLevel: 'expert' });

// ---- the seed (verifierRowsPhase's helpers): 4 runs done per feature, the origin run carrying the small-runs marker.
try { addProject({ name: 'Proof', path: proj }); } catch {}
const key = projectKey(proj);
writeStoreMeta(key, 'project', { key, name: 'Proof', path: proj });
const now = new Date().toISOString();
const pipeline = (id, status, title, stats = null) => getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase,
  cycle, started_at, updated_at, total_cost_usd, total_active_ms, branch, shape_stats) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, key, 'project', title, status, status, 0, now, now, status === 'done' ? 1.2 : 0, 0, JSON.stringify({ source: 'main', feature: `feat/${id}` }), stats ? JSON.stringify(stats) : null);
const TITLES = ['Store sign-ups in the project database', 'Send a welcome email from the email service',
  'Show the sign-up form on the landing page', 'List new members on the admin page'];
const AGREED = TITLES.map((t, i) => ({ id: `R-po-${i + 1}`, text: t, example: `example ${i + 1}` }));
const outline = normalizeOutline({ why: 'proof', leftOut: [], slices: TITLES.map((title, i) => ({ id: `s${i + 1}`, title, goal: `Goal ${i + 1}`,
  inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`], dependsOn: [], estimate: 'medium', requirements: [`R-po-${i + 1}`] })) }, { agreed: AGREED }).outline;
const care = { position: 'balanced', chosenBy: 'person', worcaPick: 'balanced' };
const careRec = { ...care, reason: 'Worca picks Balanced', facts: { touches: [], requirements: 4, subsystems: [], screens: false, size: null }, at: now };
const reg = loadAgentRegistry();
const vResolved = await resolveGraph(proj, 'wf_shape_verify', reg);
const vStepper = buildGraphManifest(vResolved.template, vResolved.agentsByKey, { overlays: { nodes: vResolved.nodes, wires: vResolved.wires } });
const step = (nodeId, status = 'done') => ({ key: `x:${nodeId}:1`, executionId: `x:${nodeId}:1`, nodeId, ordinal: 1, cycle: 1, status,
  startedAt: now, activeMs: 1000, costUsd: 0 });
/** A live Verifier run at n_verify: running, or held at its gaps stop when `pendingQuestion` is given. */
function liveVerifier(pid, title, { pendingQuestion = null, runShape }) {
  const orch = new EventEmitter();
  orch.state = { id: pid, status: 'running', title, projectDir: proj, stepper: vStepper,
    steps: [step('n_task'), step('n_verify', pendingQuestion ? 'done' : 'start')],
    active: pendingQuestion ? [] : [{ nodeId: 'n_verify', executionId: 'x:n_verify:1' }], tokens: {}, wireDeliveries: {}, warnings: [], endReached: false };
  orch.getState = () => orch.state;
  orch.runShape = runShape;
  for (const m of ['answer', 'pause', 'stop']) orch[m] = () => true;
  const id = `run-${pid}`;
  runs.set(id, { id, kind: 'run', pipelineId: pid, status: 'running', events: [], pendingQuestion, projectDir: proj, startedAt: Date.now(), orch, title, tags: [] });
}
function thread(title, pid) {
  const th = askStore.createThread({ title });
  const cardId = askStore.newAskId('card');
  askStore.appendMessage(th.id, { role: 'user', text: `Plan ${title.toLowerCase()} in small runs` });
  askStore.appendMessage(th.id, { role: 'assistant', status: 'done', text: 'Here is the feature:',
    blocks: [{ kind: 'card', id: cardId, state: 'tracked', card: { type: 'progress', pipelineId: pid, runId: `run-${pid}`, projectKey: key, title, status: 'done' } }] });
  askStore.linkRun(th.id, { runId: `run-${pid}`, cardId, pipelineId: pid, status: 'done' });
  recordShapePlan({ threadId: th.id, cardId, title });
  return th.id;
}
function seedFeature(tag, title) {
  const pid = (k) => `vr${tag}00000${k}`;
  pipeline(pid(1), 'done', title, { smallRuns: true, care: careRec });
  const f = createSliceFeature({ pipelineId: pid(1), projectDir: proj, title, outline, perspectives: ['product', 'architect'], workflowId: 'wf_shape', smallRuns: true, care });
  for (const k of [2, 3, 4]) {
    pipeline(pid(k), 'done', `Run ${k} · ${TITLES[k - 1]}`);
    const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(f.id, k).ticket_id;
    getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(pid(k), t);
    getDb().prepare('UPDATE shape_feature_slices SET pipeline_id = ? WHERE feature_id = ? AND idx = ?').run(pid(k), f.id, k);
  }
  return { f, pid, threadId: thread(title, pid(1)) };
}
function setChecks(f, checks) {
  const o = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(f.id).outline);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...o, verify: { checks } }), f.id);
}
/** A Verifier round's run: its pipelines row and its fired ticket, so the round is priced and listed. */
function verifierRun(x, vpid, status, round) {
  const title = `Verifier · ${x.f.title} · round ${round}`;
  pipeline(vpid, status, title);
  getDb().prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, 'fired', ?, ?, ?, ?, ?, ?)`).run(`t-${vpid}`, vpid,
    JSON.stringify({ workflowId: 'wf_shape_verify', shape: { verify: { featureId: x.f.id, round } } }), now, now, now, title);
  return title;
}
const GAP = { id: 'R-po-2', why: 'sign-up never calls the email service', title: 'Call the email service from sign-up' };
const vCheck = (x, vpid, state, over = {}) => ({ round: 1, ticketId: `t-${vpid}`, pipelineId: vpid, head: { index: 4, pipelineId: x.pid(4) }, headSha: null,
  state, result: null, gapRuns: [], extra: 0, fixCycles: 2, at: now, ...over });
const VERIFY = (fid, round) => ({ verify: { featureId: fid, round, fixCycles: 2, extra: 0, owned: AGREED.map((a) => a.id), head: { index: 4, pipelineId: 'x' } } });

// asking: the round's gaps wait for an answer, the run held live at its n_verify gaps stop.
const ASK = seedFeature('a', 'Sign-up');
const ASK_RUN = 'vrav00001';
const askTitle = verifierRun(ASK, ASK_RUN, 'running', 1);
setChecks(ASK.f, [vCheck(ASK, ASK_RUN, 'verifying')]);
const VSTOP = verifyStop({ gaps: [GAP], round: 1, fixCycles: 2, texts: Object.fromEntries(AGREED.map((a) => [a.id, a.text])) });
liveVerifier(ASK_RUN, askTitle, { runShape: VERIFY(ASK.f.id, 1),
  pendingQuestion: { id: 'verify-1-x:n_verify:1', kind: 'gate', nodeId: 'n_verify', executionId: 'x:n_verify:1', issues: [], stop: VSTOP } });
// verifying: the Verifier checks.
const CHK = seedFeature('c', 'Welcome email');
const CHK_RUN = 'vrcv00001';
const chkTitle = verifierRun(CHK, CHK_RUN, 'running', 1);
setChecks(CHK.f, [vCheck(CHK, CHK_RUN, 'verifying')]);
liveVerifier(CHK_RUN, chkTitle, { runShape: VERIFY(CHK.f.id, 1) });
// done: round 1 found a gap, answered with a fix run (run 5, done, its cause stored as the Verifier stores it); round 2
// passed.
const DONE = seedFeature('d', 'Admin list');
verifierRun(DONE, 'vrdv00001', 'done', 1);
verifierRun(DONE, 'vrdv00002', 'done', 2);
const FIX_RUN = 'vrdf00005';
const CAUSE = { round: 1, id: GAP.id };
{
  pipeline(FIX_RUN, 'done', `Run 5 · ${GAP.title}`);
  const o = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(DONE.f.id).outline);
  o.slices.push({ id: 's5', title: GAP.title, goal: 'Close the gap', inScope: [], outOfScope: [], acceptance: [], dependsOn: ['s4'],
    estimate: null, requirements: [GAP.id], cause: CAUSE });
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(o), DONE.f.id);
  getDb().prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, 'fired', ?, ?, ?, ?, ?, ?)`).run(`t-${FIX_RUN}`, FIX_RUN, JSON.stringify({ workflowId: 'wf_shape' }), now, now, now, GAP.title);
  getDb().prepare("INSERT INTO shape_feature_slices (feature_id, idx, slice_id, title, ticket_id, pipeline_id, kind) VALUES (?, 5, 's5', ?, ?, ?, 'change')")
    .run(DONE.f.id, GAP.title, `t-${FIX_RUN}`, FIX_RUN);
}
setChecks(DONE.f, [vCheck(DONE, 'vrdv00001', 'gaps', { result: { held: [], gaps: [GAP] }, gapRuns: [5],
  answers: [{ id: GAP.id, answer: 'fix' }], shipped: [], gapRunOf: { [GAP.id]: 5 } }),
vCheck(DONE, 'vrdv00002', 'clean', { round: 2, head: { index: 5, pipelineId: FIX_RUN }, result: { held: AGREED.map((a) => a.id), gaps: [] },
  // Slice 9 of the small runs: the passed round covers the head it would ship (each run's branch on one real commit), so
  // no round is awaited after it; a check for no commit reads as a moved head, whose next round the Runs list lists.
  headSha: (() => {
    for (const id of [...[1, 2, 3, 4].map((k) => DONE.pid(k)), FIX_RUN]) execFileSync('git', ['branch', '-f', `feat/${id}`, 'main'], { cwd: proj });
    return execFileSync('git', ['rev-parse', 'main'], { cwd: proj, encoding: 'utf8' }).trim();
  })() })]);
const OUTCOME_WORD = '1 gap · fixed by run 5';
log(`server ${base} · features asking ${ASK.f.id}, verifying ${CHK.f.id}, done ${DONE.f.id}`);

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-vrow-profile-'));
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
// A distinct query string per open: a same-URL navigation fires no load event.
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
const SKIP_WELCOME = `(() => { const m = document.getElementById('welcome-modal'); if (!m || m.classList.contains('hidden') || m.hidden) return 0;
  const b = [...m.querySelectorAll('button')].find((x) => /^Skip\\b/.test(x.textContent.trim())); if (b) b.click(); return 1; })()`;
const DISMISS = 'document.querySelectorAll(".toast-x, button[aria-label=\\"Dismiss\\"]").forEach((x) => x.click());0';
async function shot(name, w, theme, sel) {
  // As tall as the page down to the row measured, so the row is in the shot.
  const bottom = sel ? await ev(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return 0;
    n.scrollIntoView({ block: 'center' }); return Math.ceil(n.getBoundingClientRect().bottom + window.scrollY); })()`) : 0;
  if (bottom > 1000) { await width(w, bottom + 48); await sleep(300); }
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `verifier-row-${name}-${theme}-${w}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  if (bottom > 1000) { await width(w); await sleep(150); }
  results.shots.push(path.basename(file));
  return path.basename(file);
}

// ---- the measure: `row` is the Verifier row, `list` the run list it sits in, `dotRow` a run row of that list.
const MEASURE = (row, list, dotRow, title) => `(() => {
  const r = document.querySelector(${JSON.stringify(row)});
  const l = document.querySelector(${JSON.stringify(list)});
  if (!r || !l) return { missing: !r ? 'row' : 'list' };
  const d = l.querySelector(${JSON.stringify(dotRow)});
  const mark = r.querySelector('.vmark');
  const dot = d && d.querySelector('.status-dot');
  const c = (n) => { const b = n.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
  const t = (n) => n.querySelector(${JSON.stringify(title)});
  const probe = (tone) => { const p = document.createElement('span'); p.className = 'status-dot is-' + tone; l.append(p);
    const v = getComputedStyle(p).color; p.remove(); return v; };
  const se = document.scrollingElement;
  return { background: getComputedStyle(r).backgroundColor, marks: r.querySelectorAll('.vmark').length, dots: r.querySelectorAll('.status-dot').length,
    tone: mark ? mark.dataset.tone : null, word: r.innerText.replace(/\\s+/g, ' ').trim(),
    dx: mark && dot ? Math.abs(c(mark).x - c(dot).x) : null,
    dyMark: mark && t(r) ? c(mark).y - c(t(r)).y : null, dyDot: dot && t(d) ? c(dot).y - c(t(d)).y : null,
    color: mark ? getComputedStyle(mark).color : null,
    probe: { green: probe('green'), peach: probe('peach'), amber: probe('amber'), red: probe('red'),
      // The grey shield's token (.vmark[data-tone="other"] in shape-it.css), probed by a span in that colour.
      ink3: (() => { const p = document.createElement('span'); p.style.color = 'var(--ink-3)'; l.append(p); const v = getComputedStyle(p).color; p.remove(); return v; })() },
    tile: document.querySelector('.gpage-tiles')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
})()`;
const TONE_PROBE = { done: 'green', checking: 'peach', waiting: 'amber', failed: 'red', other: 'ink3' };
const PAIRS = [];
const colours = {};
function judge(state, theme, w, m, tone, png) {
  const at = `${state} ${theme} ${w}`;
  results.measures.push({ state, theme, width: w, ...m });
  if (m.missing) { check(false, `${at}: the ${m.missing} is drawn`); return; }
  check(m.background === 'rgba(0, 0, 0, 0)', `${at}: no background of its own (${m.background})`);
  check(m.marks === 1 && m.dots === 0, `${at}: one .vmark and no .status-dot in the row`);
  check(m.tone === tone, `${at}: the ${tone} tone (${m.tone})`);
  check(m.dx !== null && m.dx <= 1, `${at}: the shield within 1px across of the run rows' dot (${m.dx})`);
  check(m.dyMark !== null && m.dyDot !== null && Math.abs(m.dyMark - m.dyDot) <= 2, `${at}: the shield within 2px down of the dot's offset to its title (${m.dyMark} vs ${m.dyDot})`);
  if (TONE_PROBE[tone]) check(m.color === m.probe[TONE_PROBE[tone]], `${at}: the shield's colour is the ${TONE_PROBE[tone]} dot's (${m.color})`);
  if (w === NARROW) check(m.scrollWidth <= m.clientWidth, `${at}: no sideways scroll (${m.scrollWidth} <= ${m.clientWidth})`);
  if (!colours[theme]) colours[theme] = m.probe;
  return png;
}

// ---- the cells
const GROUP = (fid) => `.runs-item[data-row-key="chain:${fid}"]`;
async function runsList(fid, theme, w, name) {
  await width(w);
  await open(`${base}/?${name}-${theme}-${w}#runs`);
  await ev("localStorage.removeItem('worca-cc.runs.last');0");
  await open(`${base}/?${name}-${theme}-${w}-b#runs`);
  await ev(SKIP_WELCOME); await setTheme(theme);
  if (!await waitFor(`!!document.querySelector(${JSON.stringify(GROUP(fid))})`, `${name}: the feature's group row (${theme} ${w})`)) return null;
  await ev(`(() => { const b = document.querySelector(${JSON.stringify(`${GROUP(fid)} > .runs-row-tail .runs-expand`)});
    if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return 0; })()`);
  if (!await waitFor(`!!document.querySelector(${JSON.stringify(`${GROUP(fid)} .runs-item.is-check`)})`, `${name}: the check row (${theme} ${w})`)) return null;
  await ev(DISMISS); await sleep(400);
  return `${GROUP(fid)} > .runs-members`;
}
async function featurePage(fid, theme, w, name) {
  await width(w);
  await open(`${base}/?${name}-${theme}-${w}#runs`);
  await ev(SKIP_WELCOME); await setTheme(theme);
  await ev(`location.hash=${JSON.stringify(`#feature/${encodeURIComponent(fid)}`)};0`);
  const ok = await waitFor('!!document.querySelector(\'#group-detail div.gpage-runs .run-member[data-key="verifier"]\')', `${name}: the Verifier row on the feature page (${theme} ${w})`);
  await ev(DISMISS); await sleep(500);
  return ok;
}
async function chatCard(threadId, theme, w, name) {
  await width(w);
  await open(`${base}/?${name}-${theme}-${w}#chat/${threadId}`);
  await ev(SKIP_WELCOME); await setTheme(theme);
  const ok = await waitFor('!!document.querySelector(\'.chat-rc-members .run-member[data-key="verifier"]\')', `${name}: the Verifier row on the chat card (${theme} ${w})`);
  await ev(SKIP_WELCOME); await ev(DISMISS); await sleep(500);
  return ok;
}
const still = (prefix, theme) => `${STILLS ? `${STILLS}/` : ''}${prefix}${theme}.png`;
const RUNS_WORDS = 'the Runs list keeps today\'s words (`Verifier · round 1` / `1 gap`), not the mock\'s split; the mock\'s sample content is not built';
const DONE_WORDS = `a finished round's word names what happened to its gaps (\`${OUTCOME_WORD}\`), not the mock's split; the mock's sample content is not built`;
const SAMPLE = 'the mock\'s sample content is not built';

await cdp('Page.enable'); await cdp('Runtime.enable');
await open(`${base}/?boot#runs`);
check(String(await ev('document.documentElement.dataset.flags || ""')).includes('shaperSmallRuns'), 'the flag shaperSmallRuns is on');

for (const theme of THEMES) {
  for (const w of [WIDE, NARROW]) {
    // runs-list-gap: the asking round, amber.
    let list = await runsList(ASK.f.id, theme, w, 'runs-list-gap');
    if (list) {
      const row = `${list} > .runs-item.is-check`;
      const png = await shot('runs-list-gap', w, theme, row);
      judge('runs-list-gap', theme, w, await ev(MEASURE(row, list, '.runs-item:not(.is-check)', '.runs-row-title')), 'waiting', png);
      PAIRS.push(['runs-list-gap', theme, w, png, still('G-verifier-row-runs-list-gap-', theme), RUNS_WORDS]);
    }
    // runs-list-done: round 1 found a gap (grey, with what happened to it) and round 2 passed (green).
    if (w === WIDE) {
      list = await runsList(DONE.f.id, theme, w, 'runs-list-done');
      if (list) {
        const rows = await ev(`[...document.querySelectorAll(${JSON.stringify(`${list} > .runs-item.is-check`)})].map((r) => [r.querySelector('.vmark')?.dataset.tone, r.querySelector('.runs-row-sub')?.textContent])`);
        check(JSON.stringify(rows) === JSON.stringify([['other', OUTCOME_WORD], ['done', 'passed']]),
          `runs-list-done ${theme}: round 1 grey "${OUTCOME_WORD}", round 2 green "passed" (${JSON.stringify(rows)})`);
        // The first check row is round 1: its shield's colour is the grey token's.
        judge('runs-list-done-gaps', theme, w, await ev(MEASURE(`${list} > .runs-item.is-check`, list, '.runs-item:not(.is-check)', '.runs-row-title')), 'other', null);
        const row = `${list} > .runs-item.is-check:last-child`;
        const png = await shot('runs-list-done', w, theme, row);
        judge('runs-list-done', theme, w, await ev(MEASURE(row, list, '.runs-item:not(.is-check)', '.runs-row-title')), 'done', png);
        PAIRS.push(['runs-list-done', theme, w, png, still('G-verifier-row-runs-list-done-', theme), DONE_WORDS]);
        PAIRS.push(['runs-list-done', theme, w, png, still('F-progress-', theme), DONE_WORDS]);
      }
    }
    // feature-page: the asking Verifier, "waiting for you", amber; the runs-done tile counts the 4 runs only.
    if (await featurePage(ASK.f.id, theme, w, 'feature-page')) {
      const row = '#group-detail div.gpage-runs .run-member[data-key="verifier"]';
      const png = await shot('feature-page', w, theme, row);
      const m = await ev(MEASURE(row, '#group-detail div.gpage-runs ol.run-members', '.run-member:not([data-key="verifier"]):not([data-key="planning"])', '.run-member-title'));
      judge('feature-page', theme, w, m, 'waiting', png);
      check(m.word === 'Verifier waiting for you', `feature-page ${theme} ${w}: "Verifier" · "waiting for you" (${m.word})`);
      check(/\b4 of 4 runs done\b/.test(m.tile || ''), `feature-page ${theme} ${w}: the runs done tile counts the runs only (${m.tile})`);
      PAIRS.push(['feature-page', theme, w, png, still('G-verifier-row-feature-page-', theme), SAMPLE]);
    }
    // checking-card: the verifying Verifier, peach.
    if (await chatCard(CHK.threadId, theme, w, 'checking-card')) {
      const row = '.chat-rc-members .run-member[data-key="verifier"]';
      const png = await shot('checking-card', w, theme, row);
      judge('checking-card', theme, w, await ev(MEASURE(row, '.chat-rc-members ol.run-members', '.run-member:not([data-key="verifier"]):not([data-key="planning"])', '.run-member-title')), 'checking', png);
      PAIRS.push(['checking-card', theme, w, png, still('G-verifier-row-checking-card-', theme),
        `the still shows waiting for you; only the shield tone and word differ; ${SAMPLE}`]);
    }
    // Slice 9 of the small runs (G7-G10): while the Verifier checks, the head's one line, the Overview bar one stretch short
    // and the Runs list's row line (one line, the round cut first) with its pulsing check row.
    if (await featurePage(CHK.f.id, theme, w, 'checking-head')) {
      const head = await ev(`(() => { const d = document.querySelector('#group-detail .gpage-card .run-status .run-status-detail');
        const hold = [...document.querySelectorAll('#group-detail .gpage-card *')].find((n) => n.children.length === 0 && n.textContent.trim() === ${JSON.stringify(VERIFIER_CHECKING)});
        return { line: d ? d.textContent : null, hold: !!hold && !!hold.offsetParent }; })()`);
      check((head.line || '').startsWith(`${VERIFIER_CHECKING} · round 1`), `checking-head ${theme} ${w}: the head reads the checking line (${head.line})`);
      results.measures.push({ state: 'checking-head', theme, width: w, ...head });
      const png = await shot('checking-head', w, theme, '#group-detail .gpage-card .run-status');
      PAIRS.push(['checking-head', theme, w, png, 'brief G7, G10 beside dev', head.hold ? 'the hold text shows the sentence under the head: a follow-up' : 'none']);
      const bar = await ev(`(() => { const b = document.querySelector('#group-detail .gpage-card .gpage-runs-bar'); if (!b || b.hidden) return null;
        const f = b.querySelector('.run-prog-fill'); return { label: b.querySelector('.run-chain-label')?.textContent, now: b.getAttribute('aria-valuenow'),
          max: b.getAttribute('aria-valuemax'), text: b.getAttribute('aria-valuetext'), fill: f ? f.style.width : null }; })()`);
      results.measures.push({ state: 'checking-overview', theme, width: w, ...(bar || { missing: 'bar' }) });
      check(!!bar && bar.label === 'All 4 runs done · the Verifier is checking' && Number(bar.now) < Number(bar.max) && parseFloat(bar.fill) < 100,
        `checking-overview ${theme} ${w}: one stretch short, labelled with the check (${JSON.stringify(bar)})`);
      const opng = await shot('checking-overview', w, theme, '#group-detail .gpage-card .gpage-runs-bar');
      PAIRS.push(['checking-overview', theme, w, opng, 'brief G8 beside dev', 'none']);
    }
    list = await runsList(CHK.f.id, theme, w, 'runs-list-checking');
    if (list) {
      const m = await ev(`(() => { const a = document.querySelector(${JSON.stringify(`${GROUP(CHK.f.id)} > a.runs-row`)});
        const sub = a && a.querySelector(':scope > .runs-row-sub'); const line = a && a.querySelector(':scope > .runs-row-prog');
        const chk = document.querySelector(${JSON.stringify(`${GROUP(CHK.f.id)} .runs-item.is-check`)});
        return { text: sub ? sub.textContent : null, title: sub ? sub.title : null, cut: !!sub && sub.scrollWidth > sub.clientWidth,
          ellipsis: sub ? getComputedStyle(sub).textOverflow : null, role: line ? line.getAttribute('role') : null,
          now: line ? line.getAttribute('aria-valuenow') : null, max: line ? line.getAttribute('aria-valuemax') : null,
          pulse: !!(chk && chk.querySelector('.vmark.is-pulse')), word: chk ? chk.querySelector('.runs-row-sub')?.textContent : null }; })()`);
      results.measures.push({ state: 'runs-list-checking', theme, width: w, ...m });
      const at = `runs-list-checking ${theme} ${w}`;
      check((m.text || '').startsWith('The Verifier') && m.title === m.text, `${at}: the row line starts "The Verifier", its tooltip whole (${m.text})`);
      if (w === NARROW) check(m.cut && m.ellipsis === 'ellipsis', `${at}: one line, cut at its end with an ellipsis`);
      check(m.role === 'progressbar' && Number(m.now) < Number(m.max), `${at}: the row line is a progressbar below full (${m.now} of ${m.max})`);
      check(m.pulse && m.word === '', `${at}: the check row has no word and its shield pulses`);
      const png = await shot('runs-list-checking', w, theme, `${list} > .runs-item.is-check`);
      PAIRS.push(['runs-list-checking', theme, w, png, 'brief G7, G9 beside dev', 'none']);
    }
    // waiting-card: the asking Verifier on the card, amber (the still's moment).
    if (w === WIDE && await chatCard(ASK.threadId, theme, w, 'waiting-card')) {
      const row = '.chat-rc-members .run-member[data-key="verifier"]';
      const png = await shot('waiting-card', w, theme, row);
      judge('waiting-card', theme, w, await ev(MEASURE(row, '.chat-rc-members ol.run-members', '.run-member:not([data-key="verifier"]):not([data-key="planning"])', '.run-member-title')), 'waiting', png);
      PAIRS.push(['waiting-card', theme, w, png, still('G-verifier-row-checking-card-', theme), SAMPLE]);
    }
  }
  const p = colours[theme];
  if (p) check(p.peach !== p.amber, `${theme}: the checking (peach) and waiting (amber) colours differ (${p.peach} vs ${p.amber})`);
  if (p) check(p.ink3 !== p.green, `${theme}: the grey (ink-3) and the green shield differ (${p.ink3} vs ${p.green})`);
}

// ---- slice 11 of the small runs (D17): the fix run row's cause on the feature page and the chat card.
const CAUSE_OF = (sel) => `(() => { const c = document.querySelector(${JSON.stringify(sel)}); if (!c) return null;
  const t = c.parentElement.querySelector('.run-member-title'); const b = c.getBoundingClientRect(); const tb = t ? t.getBoundingClientRect() : null;
  const se = document.scrollingElement;
  return { text: c.textContent, title: c.title, afterTitle: c.previousElementSibling === t, whiteSpace: getComputedStyle(c).whiteSpace,
    overflow: getComputedStyle(c).textOverflow, sameLine: !!tb && Math.abs(b.top - tb.top) <= 4,
    rowHeight: Math.round(c.closest('.run-member').getBoundingClientRect().height), scrollWidth: se.scrollWidth, clientWidth: se.clientWidth }; })()`;
async function causeCell(where, theme, w, want, name) {
  const sel = where === 'page' ? '#group-detail div.gpage-runs .run-member-main > .run-member-cause' : '.chat-rc-members .run-member-main > .run-member-cause';
  await width(w);
  await open(`${base}/?${name}-${theme}-${w}#${where === 'page' ? 'runs' : `chat/${DONE.threadId}`}`);
  await ev(SKIP_WELCOME); await setTheme(theme);
  if (where === 'page') await ev(`location.hash=${JSON.stringify(`#feature/${encodeURIComponent(DONE.f.id)}`)};0`);
  if (!await waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, `${name}: the fix run row's cause (${theme} ${w})`)) return;
  await ev(SKIP_WELCOME); await ev(DISMISS); await sleep(500);
  const m = await ev(CAUSE_OF(sel));
  const at = `${name} ${theme} ${w}`;
  results.measures.push({ state: name, theme, width: w, ...m });
  check(m.text === want && m.title === want, `${at}: reads "${want}" with it as its tooltip (${m.text})`);
  check(m.afterTitle, `${at}: right after the run's title`);
  check(m.whiteSpace === 'nowrap' && m.overflow === 'ellipsis', `${at}: one line cut with an ellipsis`);
  if (where === 'card') check(m.sameLine && m.rowHeight <= 32, `${at}: on the title's line, the row one 32px line (${m.rowHeight}px)`);
  if (w === NARROW) check(m.scrollWidth <= m.clientWidth, `${at}: no sideways scroll (${m.scrollWidth} <= ${m.clientWidth})`);
  const n = await ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  check(n === 1, `${at}: only the fix run has a cause (${n})`);
  const png = await shot(name, w, theme, sel);
  PAIRS.push([name, theme, w, png, still('F-progress-', theme), SAMPLE]);
}
const TECHNICAL = fixCauseText(CAUSE);
check(TECHNICAL === "fix from the Verifier's round 1 · R-po-2", `the cause's words (${TECHNICAL})`);
for (const theme of THEMES) {
  for (const w of theme === 'light' ? [WIDE, NARROW] : [WIDE]) {
    await causeCell('page', theme, w, TECHNICAL, 'fix-row-page');
    await causeCell('card', theme, w, TECHNICAL, 'fix-row-card');
  }
}
// A plain-wording lead: the requirement id is left out.
await post('PUT', '/api/answerer', { lead: 'product' });
await causeCell('page', 'light', WIDE, fixCauseText(CAUSE, { plain: true }), 'fix-row-plain');
check(errors.length === 0, `no page exceptions${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);

// ---- the proof table
const md = [`# Verifier row proof (slice 14, item G)`, '', `Verdict: ${failed ? `FAIL (${failed})` : 'pass'}`, '',
  '| state | theme | width | png | still | deviation |', '|---|---|---|---|---|---|',
  ...PAIRS.map(([state, theme, w, png, st, dev]) => `| ${state} | ${theme} | ${w} | ${png} | ${st} | ${dev || 'none'} |`), '',
  '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'verifier-row-proof.md'), md.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(failed ? `FAIL ${failed} check(s)` : 'pass');
await shutdown(failed ? 1 : 0);
