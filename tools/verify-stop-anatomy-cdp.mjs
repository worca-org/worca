#!/usr/bin/env node
// tools/verify-stop-anatomy-cdp.mjs — headless-Chrome proof of the one stop anatomy (R-qa-4, R-ux-5), proven on the
// plan-check stop, on the mock engine with shaperSmallRuns on, at Expert. One marked feature (createSliceFeature,
// smallRuns true; the seed block of tools/verify-overview-card-cdp.mjs) of 3 runs whose run 3 waits on a failed plan
// check (planStop, 3 of 5 passing). Each surface (`feature-page`: the feature page's opened stop, `run-page`: the live
// run page, `run-panel`: the run side panel in Chat) is shot in the `technical` wording (no lead) and the `plain` one
// (PUT /api/answerer {"lead":"product"}, then a reload), light and dark, at 1280px and 360px. Per shot it measures exactly
// one visible primary, the DOM order Then → other → main, the main button's accessibility name (its label), no
// horizontal scroll at 360px (scrollWidth <= clientWidth), and in the plain wording no run number and no requirement id
// in the four parts. Writes the PNGs (stop-anatomy-{surface}-{wording}-{theme}-{w}.png, each paired with its
// D-stop-on-{surface} still in STILLS_DIR), stop-anatomy-measure.json and stop-anatomy-proof.md to SHOTS_DIR.
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4961 SHOTS_DIR=… STILLS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-stop-anatomy-cdp.mjs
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
const WIDTHS = [1280, 360];
const WORDINGS = ['technical', 'plain'];
const SURFACES = ['feature-page', 'run-page', 'run-panel'];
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
home = await mkdtemp(path.join(tmpdir(), 'worca-stopa-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-stopa-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'stop-anatomy-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-stopa-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# stop anatomy proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs } = await imp('../ui/server.mjs');
const { getDb } = await imp('../src/core/db.mjs');
const { projectKey } = await imp('../src/core/store.mjs');
const { writeStoreMeta } = await imp('../src/core/artifacts.mjs');
const { createSliceFeature } = await imp('../src/core/shape/features.mjs');
const { normalizeOutline } = await imp('../src/shared/shape/slices.mjs');
const { planStop } = await imp('../src/shared/shape/run-stops.mjs');
const { describeStop } = await imp('../src/shared/shape/stop-description.mjs');
srv = server;
await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
const send = async (method, url, body) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: HTTP ${r.status} ${await r.text()}`);
};
await send('POST', '/api/settings', { uiLevel: 'expert' });

// ---- the feature: 3 runs, runs 1 and 2 done, run 3 live and stopped on a failed plan check.
const pkey = projectKey(proj);
writeStoreMeta(pkey, 'project', { key: pkey, name: 'Proof', path: proj });
const now = new Date().toISOString();
const pipeline = (id, status, title, branch) => getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase,
  cycle, started_at, updated_at, total_cost_usd, total_active_ms, branch, prompt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, pkey, 'project', title, status, status, 0, now, now, 0, 0, JSON.stringify(branch), 'Keep secrets out of the CI send.');
const TITLES = ['Store the secrets', 'Mask them in logs', 'Secrets and the CI send check'];
const REQS = ['R-po-1', 'R-arch-1', 'R-po-2'];
const OUTLINE = normalizeOutline({ why: 'Secrets never leave in a CI send.', leftOut: [], slices: TITLES.map((title, i) => ({ id: `s${i + 1}`,
  title, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`], dependsOn: [], estimate: 'medium', requirements: [REQS[i]] })) },
{ agreed: REQS.map((id, i) => ({ id, text: `${TITLES[i]} works` })), smallRuns: true }).outline;
const CHECK = { ok: false, passed: 3, total: 5, items: [{ id: 'tests', label: 'Names its tests', pass: false, detail: 'no test is named' },
  { id: 'files', label: 'Names the files', pass: false, detail: 'no file list' }] };
const STOP = planStop({ run: 3, check: CHECK, node: 'n_refine' });
const RUN_TITLE = `Run 3 · ${TITLES[2]}`;
const id = (n) => `sa00000${n}`;
pipeline(id(1), 'done', `Secrets · 1/3: ${TITLES[0]}`, { source: 'main', feature: 'feat/sa1' });
getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), id(1));
const feature = createSliceFeature({ pipelineId: id(1), projectDir: proj, title: 'Secrets', outline: OUTLINE,
  perspectives: ['product', 'architect'], workflowId: 'wf_shape', smallRuns: true });
for (const [n, status] of [[2, 'done'], [3, 'running']]) {
  pipeline(id(n), status, RUN_TITLE.replace('3', String(n)).replace(TITLES[2], TITLES[n - 1]), { source: `feat/sa${n - 1}`, feature: `feat/sa${n}` });
  const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(feature.id, n).ticket_id;
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(id(n), t);
}
const RUN_ID = `run-${id(3)}`;
{
  const orch = new EventEmitter();
  orch.state = { status: 'running', pipelineId: id(3), active: [], steps: [{ nodeId: 'n_refine', status: 'start' }], shaping: { approved: null } };
  orch.getState = () => orch.state;
  orch.runShape = { slice: { feature: feature.id, index: 3 } };
  for (const m of ['pause', 'stop', 'answer']) orch[m] = () => true;
  const pendingQuestion = { id: 'plan-n_refine-1', kind: 'plan', nodeId: 'n_refine', executionId: 'x:n_refine:1',
    plan: { nodeId: 'n_refine', port: 'plan', file: 'plan.md', round: 1, revisable: true, check: CHECK }, stop: STOP };
  runs.set(RUN_ID, { id: RUN_ID, kind: 'run', pipelineId: id(3), title: RUN_TITLE, status: 'running', events: [], pendingQuestion, projectDir: proj, startedAt: now, orch });
}
const WANT = Object.fromEntries(WORDINGS.map((w) => [w, describeStop(STOP, { check: CHECK, plain: w === 'plain', runTitle: RUN_TITLE })]));
log(`server ${base} · feature ${feature.id} · run ${RUN_ID}`);

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-stopa-profile-'));
chrome = spawn(CHROME, ['--headless=new', ...SANDBOX, '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  `--window-size=${WIDTHS[0]},900`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', 'about:blank'],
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
  const n = ++msgId;
  return new Promise((res, rej) => {
    const to = setTimeout(() => { pending.delete(n); rej(new Error(`CDP TIMEOUT ${method}`)); }, ms);
    pending.set(n, { res: (v) => { clearTimeout(to); res(v); }, rej: (er) => { clearTimeout(to); rej(er); } });
    ws.send(JSON.stringify({ id: n, method, params }));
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
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, name);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(path.basename(file));
  return file;
}
const SKIP_WELCOME = `(() => { const m = document.getElementById('welcome-modal'); if (!m || m.classList.contains('hidden') || m.hidden) return 0;
  const b = [...m.querySelectorAll('button')].find((x) => /^Skip\\b/.test(x.textContent.trim())); if (b) b.click(); return 1; })()`;

// ---- the surfaces: where each one's stop lives, and how to reach it.
const ROOT = { 'feature-page': '#group-detail .gpage', 'run-page': '#run-detail', 'run-panel': '[data-chat-panel] .crp-host > .rd' };
const HASH = { 'feature-page': `#feature/${feature.id}`, 'run-page': `#running/${RUN_ID}`, 'run-panel': `#chat/new/run/${RUN_ID}` };
const VIS = 'const vis = (els) => [...els].filter((b) => b.offsetParent && !b.closest(\'[hidden], .hidden\'));';
const rowIn = (surface) => `(() => { ${VIS} const root = [...document.querySelectorAll(${JSON.stringify(ROOT[surface])})].find((r) => r.offsetParent);
  return root ? vis(root.querySelectorAll('.qpanel .stopa-actions'))[0] || null : null; })()`;
/** The feature page lists its stops closed: open run 3's line, unless the stop is already drawn. */
const OPEN_STOP_LINE = `(() => { ${VIS} const root = document.querySelector(${JSON.stringify(ROOT['feature-page'])});
  if (!root || vis(root.querySelectorAll('.qpanel .stopa-actions')).length) return 0;
  const b = vis(root.querySelectorAll('li.chat-rc-stop[data-run="3"] button.chat-rc-stop-line'))[0]; if (b) b.click(); return b ? 1 : 0; })()`;
let turn = 0;
async function reach(surface, theme) {
  turn += 1;
  await open(`${base}/?s=${turn}${HASH[surface]}`);
  await ev(SKIP_WELCOME);
  await setTheme(theme);
  if (surface === 'feature-page') {
    await waitFor(`(() => { ${VIS} const r = document.querySelector(${JSON.stringify(ROOT['feature-page'])});
      return !!r && (vis(r.querySelectorAll('.qpanel .stopa-actions')).length > 0 || vis(r.querySelectorAll('li.chat-rc-stop[data-run="3"] button.chat-rc-stop-line')).length > 0); })()`,
    `${surface}: the stop or its line`);
    await ev(OPEN_STOP_LINE);
  }
  return waitFor(`!!${rowIn(surface)}`, `${surface} (${theme}): the stop's action row`);
}
const MEASURE = (surface) => `(() => { ${VIS}
  const root = [...document.querySelectorAll(${JSON.stringify(ROOT[surface])})].find((r) => r.offsetParent);
  const row = vis(root.querySelectorAll('.qpanel .stopa-actions'))[0];
  const panel = row.closest('.qpanel');
  const main = row.querySelector('.stopa-main'); const other = row.querySelector('.stopa-other'); const then = row.querySelector('.stopa-then');
  const se = document.scrollingElement;
  const titles = [...panel.querySelectorAll('.ask-mcard-title')];
  return { title: titles.map((n) => n.textContent), titleShown: vis(titles).length > 0,
    primaries: vis(panel.querySelectorAll('.btn-primary')).map((b) => b.textContent),
    order: [...row.children].map((c) => [...c.classList].find((x) => x.startsWith('stopa-')) || c.tagName.toLowerCase()),
    main: main ? main.textContent : null, other: other ? other.textContent : null, then: then ? then.textContent : null,
    tiles: panel.querySelectorAll('.qopt').length,
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth }; })()`;
async function axOfMain(surface) {
  const { result } = await cdp('Runtime.evaluate', { expression: `(${rowIn(surface)})?.querySelector('.stopa-main')` });
  if (!result.objectId) return null;
  const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  return { role: nodes[0].role?.value, name: nodes[0].name?.value };
}

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('DOM.enable'); await cdp('Accessibility.enable');
await width(WIDTHS[0]);
await open(`${base}/?proof=stop-anatomy#runs`);
await waitFor('!!document.body', 'the app shell');
await ev(SKIP_WELCOME);
check(/\bshaperSmallRuns\b/.test(await ev('document.documentElement.dataset.flags || ""')), 'the page has shaperSmallRuns on');

for (const wording of WORDINGS) {
  // The plain wording is a Product lead's: set it once, after every technical shot.
  if (wording === 'plain') await send('PUT', '/api/answerer', { lead: 'product' });
  const want = WANT[wording];
  for (const surface of SURFACES) {
    for (const theme of THEMES) {
      for (const w of WIDTHS) {
        await width(w);
        const where = `${surface} ${wording} ${theme} ${w}px`;
        if (!(await reach(surface, theme))) { await shot(`stop-anatomy-${surface}-${wording}-${theme}-${w}-missing.png`); continue; }
        // The lead is read after the first paint: wait for the wording to land.
        await waitFor(`(() => { const r = ${rowIn(surface)}; return !!r && r.closest('.qpanel').querySelector('.ask-mcard-title')?.textContent === ${JSON.stringify(want.title)}; })()`,
          `${where}: the ${wording} title`, 10000);
        await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
        await sleep(300);
        const m = await ev(MEASURE(surface));
        const ax = await axOfMain(surface);
        results.measures.push({ surface, wording, theme, width: w, ...m, ax });
        check(JSON.stringify(m.title) === JSON.stringify([want.title]), `${where}: the title reads ${JSON.stringify(m.title)}`);
        check(m.titleShown, `${where}: the title is the visible head`);
        check(m.primaries.length === 1 && m.primaries[0] === want.main.label, `${where}: exactly one visible primary, the main (${JSON.stringify(m.primaries)})`);
        check(m.order.join(',') === 'stopa-then,stopa-other,stopa-main', `${where}: Then → other → main (${m.order.join(', ')})`);
        check(m.other === want.other.label && m.then === `Then: ${want.then}`, `${where}: the other button and the Then line (${m.other} | ${m.then})`);
        check(m.tiles === 0, `${where}: no option tiles (${m.tiles})`);
        check(ax && ax.role === 'button' && ax.name === want.main.label, `${where}: the main button's accessible name is its label (${JSON.stringify(ax)})`);
        if (w === 360) check(m.scrollWidth <= m.clientWidth, `${where}: no horizontal scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
        if (wording === 'plain') {
          const words = [...m.title, m.main, m.then, m.other].join(' | ');
          check(!/\brun \d/i.test(words) && !/R-[a-z]+-\d/.test(words), `${where}: no run number and no requirement id in the four parts (${words})`);
        }
        // The stop sits below the fold on a long page: bring its card into view for the shot.
        await ev(`(() => { const r = ${rowIn(surface)}; r?.closest('.qpanel')?.scrollIntoView({ block: 'center' }); return 0; })()`);
        await sleep(200);
        await shot(`stop-anatomy-${surface}-${wording}-${theme}-${w}.png`);
      }
    }
  }
}
check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each shot beside its still (the layout reference for the four parts' placement, not the words).
const STILL = { 'feature-page': 'D-stop-on-feature-page-', 'run-page': 'D-stop-on-run-page-', 'run-panel': 'D-stop-on-run-panel-' };
const still = (surface, theme) => `${STILLS ? `${STILLS}/` : ''}${STILL[surface]}${theme}.png`;
const rows = results.measures.map((m) => `| ${m.surface} | ${m.wording} | ${m.theme} | ${m.width} | stop-anatomy-${m.surface}-${m.wording}-${m.theme}-${m.width}.png | ${still(m.surface, m.theme)} |`);
const md = ['# Stop anatomy proof', '', `Verdict: ${failed ? `FAIL (${failed})` : 'pass'} · ${new Date().toISOString()} · Expert`, '',
  'The plan-check stop has no mock still of its own ("D7, not drawn" in the mocks README). The D-stop-on-* stills are the',
  'layout reference for the four parts\' placement (title, Then line left of the buttons, at most one other button, one main),',
  'not for the words. The run page and run panel stills show D6 (a stopped run naming its stop), which a later slice owns:',
  'that difference is expected here.', '',
  '| Surface | Wording | Theme | Width | App shot | Still |', '|---|---|---|---|---|---|', ...rows,
  '', '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'stop-anatomy-proof.md'), md.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(`${failed ? `FAIL ${failed}` : 'PASS'} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
