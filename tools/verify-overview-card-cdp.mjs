#!/usr/bin/env node
// tools/verify-overview-card-cdp.mjs — headless-Chrome proof of the feature page's Overview status card (Shaper slice 4,
// R-po-2, R-qa-4) on the mock engine with shaperSmallRuns on, at Expert. Three marked features (createSliceFeature,
// smallRuns true; the seed block of tools/verify-feature-tabs-cdp.mjs) of 5 runs: `working` (3 done, run 4 going in
// Build, a stored goal and Worca's reason on the origin run's care), `paused` (run 4 paused) and `open-pr` (shipped as a
// stack, PRs #12 to #14 open), then `working-product`: the `working` feature after PUT /api/answerer {"lead":"product"}
// and a reload (set last, so the other states stay technical). Each state is shot in light and dark at 1280px, and
// `working` and `paused` at 360px too. It measures the 360px fit (scrollWidth <= clientWidth), no button in
// .rd-sheet-head, the label rows and the three "Where the work is" rows, the run bar hidden while paused, Tab reaching
// the run bar and its name in the accessibility tree ("Run 4: Build", or "The run going now: Build" for the Product
// lead). Slice 5: the four tiles under the Project row ("runs done", "requirements built", "cost", "time") in one row at
// 1280px, 2 × 2 at a 520px card, the label rows' labels above their values at a 420px card (both in light only), the
// Runs and Total cost rows hidden, the panel's order under the card, and nothing focusable in the tiles. Writes the PNGs, overview-card-measure.json and overview-card-proof.md (each shot paired with its still in
// STILLS_DIR) to SHOTS_DIR.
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
const UNDER_CARD = ['chat-rc-stops', 'gpage-order', 'gpage-runs', 'gpage-ship'];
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
const { createSliceFeature } = await imp('../src/core/shape/features.mjs');
const { normalizeOutline } = await imp('../src/shared/shape/slices.mjs');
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
function liveRun(pid) {
  const orch = new EventEmitter();
  orch.state = { ...BUILD, stepper: REPLAY.stepper, status: 'running', pipelineId: pid };
  orch.getState = () => orch.state;
  for (const m of ['pause', 'stop', 'answer']) orch[m] = () => true;
  runs.set(`run-${pid}`, { id: `run-${pid}`, kind: 'run', pipelineId: pid, status: 'running', events: [], pendingQuestion: null, projectDir: proj, startedAt: now, orch });
}
function seed(tag, title, fourth, { shipped = false } = {}) {
  const id = (n) => `${tag}00000${n}`;
  pipeline(id(1), 'done', `${title} · 1/5: ${TITLES[0]}`, { source: 'main', feature: `feat/${tag}1` });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true, care: CARE }), id(1));
  const f = createSliceFeature({ pipelineId: id(1), projectDir: proj, title,
    outline: OUTLINE, perspectives: ['product', 'architect'], workflowId: 'wf_shape', smallRuns: true,
    care: { position: CARE.position, chosenBy: CARE.chosenBy, worcaPick: CARE.worcaPick } });
  const statuses = { 2: 'done', 3: 'done', 4: fourth, 5: shipped ? 'done' : null };
  for (const n of [2, 3, 4, 5]) {
    if (!statuses[n]) continue;
    pipeline(id(n), statuses[n], `${title} · ${n}/5: ${TITLES[n - 1]}`, { source: `feat/${tag}${n - 1}`, feature: `feat/${tag}${n}` });
    const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(f.id, n).ticket_id;
    getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(id(n), t);
  }
  if (fourth === 'running') liveRun(id(4));
  if (shipped) {
    for (const [n, pr] of [[3, 12], [4, 13], [5, 14]]) {
      getDb().prepare("UPDATE pipelines SET pr_url = ?, pr_number = ?, pr_state = 'OPEN' WHERE id = ?").run(`https://github.com/proof/app/pull/${pr}`, pr, id(n));
    }
    getDb().prepare("UPDATE shape_features SET ship_mode = 'stacked' WHERE id = ?").run(f.id);
  }
  return f.id;
}
const IDS = { working: seed('ow', 'Run tags', 'running'), paused: seed('op', 'Run tags, paused', 'paused'),
  'open-pr': seed('or', 'Run tags, shipped', 'done', { shipped: true }) };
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
const width = (w) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: false });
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
  return { headButtons: c.querySelectorAll('.rd-sheet-head :is(button, [role="button"])').length,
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
      check(m.order.slice(0, 5).join(',') === 'rd-sheet-head,labels,route,rd-kv,tiles', `${where}: head, label rows, Where the work is, facts, tiles (${m.order.join(', ')})`);
      check(m.facts.join(',') === 'Project', `${where}: the only fact row shown is Project (${m.facts.join(', ')})`);
      checkTiles(m, where, w === WIDE ? 'row' : null);
      check(JSON.stringify(m.route) === JSON.stringify(ROUTE[state]), `${where}: the route reads ${JSON.stringify(m.route)}`);
      check(m.labels.join(',') === 'Goal,Effort,Requirements', `${where}: the label rows ${m.labels.join(', ')}`);
      check(m.effort === 'Balanced · 5 runs', `${where}: the Effort row reads ${m.effort}`);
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
// The Product lead last, then a reload: the page reads the lead once per load.
await post('PUT', '/api/answerer', { lead: 'product' });
await open(`${base}/?proof=overview-product#feature/${IDS.working}`);
await ev(SKIP_WELCOME);
await proveState('working-product', IDS.working, [WIDE]);
check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each shot beside its still.
const STILL = { working: 'A-overview-working-', paused: 'A-overview-paused-', 'open-pr': 'A-overview-shipped-', 'working-product': 'A-overview-working-product-' };
const still = (state, theme, w, card) => `${STILLS ? `${STILLS}/` : ''}${w === NARROW || card ? 'A-overview-narrow-' : STILL[state]}${theme}.png`;
const REGIONS = [
  ['The status head: dot, state word and detail, no button', 'slice 4, matches'],
  ['The runs-done bar "3 done" and the current run\'s Plan / Build / Review / Ready bar', 'slice 4, matches'],
  ['The label rows Goal, Effort and Requirements (Requirements as role names only; dots and counts are s6)', 'slice 4, matches'],
  ['"Where the work is": branch, Pull request, base', 'slice 4, matches'],
  ['The facts: Project only (Labels when there are any); Runs and Total cost are hidden', 'slice 5, matches'],
  ['The four tiles: runs done, requirements built, cost, time; 2 × 2 at a 520px card', 'slice 5, built here; the time reads "58m 0s" where the mock prints "58m", the run page\'s shape'],
  ['The head\'s one button', 's11, not built here'],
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
