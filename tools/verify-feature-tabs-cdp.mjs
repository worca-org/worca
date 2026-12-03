#!/usr/bin/env node
// tools/verify-feature-tabs-cdp.mjs — headless-Chrome proof of the feature page's tab order (R-po-1, brief A1, A2, A11)
// on the mock engine with shaperSmallRuns on, at Expert. Two marked features (createSliceFeature, smallRuns true) are
// seeded with the seed block of tools/verify-feature-page-cdp.mjs: one with run 2 going (`working`) and one with run 2
// paused (`paused`), plus an unmarked one (smallRuns false). Each marked state is shot at 1280px and 360px, in light and
// dark (8 PNGs), and the unmarked feature at 1280px light. Per state it measures the root's child order (bar, head,
// tabs, panels), the tab labels, the status card as the Overview panel's first element child, scrollWidth/clientWidth
// and auditGroupPageLayout (tools/runs-layout-audit.mjs). Once per feature it checks that `#feature/ID`, `/runs` and
// `/overview` select Overview (aria-selected), that `/requirements/ship` focuses the Ship card, the accessibility tree
// (a tablist whose first tab is "Overview" and selected), Tab from the bar's last button to the Overview tab, and Enter
// on Requirements. Writes the PNGs, feature-tabs-measure.json and feature-tabs-proof.md (each 1280px shot paired with
// its still A-overview-{state}-{theme}.png in STILLS_DIR) to SHOTS_DIR.
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4957 SHOTS_DIR=… STILLS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-feature-tabs-cdp.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { auditGroupPageLayout } from './runs-layout-audit.mjs';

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
const LABELS = ['Overview', 'Requirements', 'Decisions', 'Cost', 'Log'];
const T0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}\n`);

let chrome = null; let srv = null; let home = null; let proj = null; let profile = null; let failed = 0;
const results = { startedAt: new Date(T0).toISOString(), verdict: null, shots: [], measures: [], addresses: {}, ax: {}, keys: {}, unmarked: null, checks: [] };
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
home = await mkdtemp(path.join(tmpdir(), 'worca-tabs-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-tabs-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'feature-tabs-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-tabs-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# feature tabs proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server } = await imp('../ui/server.mjs');
const { getDb } = await imp('../src/core/db.mjs');
const { projectKey } = await imp('../src/core/store.mjs');
const { writeStoreMeta } = await imp('../src/core/artifacts.mjs');
const { createSliceFeature } = await imp('../src/core/shape/features.mjs');
srv = server;
await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
{ const r = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ uiLevel: 'expert' }) });
  if (!r.ok) throw new Error(`could not pin the interface mode: HTTP ${r.status}`); }

// ---- the features: run 1 done, run 2 going or paused, run 3 waiting; and one feature started without the flag.
const pkey = projectKey(proj);
writeStoreMeta(pkey, 'project', { key: pkey, name: 'Proof', path: proj });
const now = new Date().toISOString();
const pipeline = (id, status, title, branch) => getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase,
  cycle, started_at, updated_at, total_cost_usd, total_active_ms, branch) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, pkey, 'project', title, status, status, 0, now, now, 0, 0, JSON.stringify(branch));
const sl = (n, title) => ({ id: `s${n}`, title, goal: `Goal ${n}`, inScope: [], outOfScope: [], acceptance: [`ok ${n}`], dependsOn: [], estimate: 'M' });
const TITLES = ['Store tags', 'Run tags', 'Cost report'];
function seed(tag, title, second, smallRuns) {
  pipeline(`${tag}000001`, 'done', `${title} · 1/3: Store tags`, { source: 'main', feature: `feat/${tag}1` });
  // The small-runs marker lives on the origin run (src/core/shape/small-runs.mjs smallRunsOfFeature).
  if (smallRuns) getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), `${tag}000001`);
  const f = createSliceFeature({ pipelineId: `${tag}000001`, projectDir: proj, title,
    outline: { why: 'proof', slices: TITLES.map((t, i) => sl(i + 1, t)) }, perspectives: ['product'], workflowId: 'wf_shape', smallRuns });
  pipeline(`${tag}000002`, second, `${title} · 2/3: Run tags`, { source: `feat/${tag}1`, feature: `feat/${tag}2` });
  const t2 = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(f.id).ticket_id;
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(`${tag}000002`, t2);
  return f.id;
}
const STATES = [['working', seed('tw', 'Run tags, working', 'running', true)], ['paused', seed('tp', 'Run tags, paused', 'paused', true)]];
const unmarkedId = seed('tu', 'Run tags, unmarked', 'paused', false);
log(`server ${base} · features ${STATES.map(([s, id]) => `${s} ${id}`).join(', ')} · unmarked ${unmarkedId}`);

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-tabs-profile-'));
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
const width = (w) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
async function setTheme(t) {
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(t)};0`);
  await sleep(200);
}
async function key(k) {
  const code = { Tab: 9, Enter: 13 }[k] || 0;
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code, ...(k === 'Enter' ? { text: '\r' } : {}) });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
  await sleep(120);
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `feature-tabs-${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(path.basename(file));
  return file;
}
// A fresh sandbox HOME opens the welcome sheet over everything: skip it once.
const SKIP_WELCOME = `(() => { const m = document.getElementById('welcome-modal'); if (!m || m.classList.contains('hidden') || m.hidden) return 0;
  const b = [...m.querySelectorAll('button')].find((x) => /^Skip\\b/.test(x.textContent.trim())); if (b) b.click(); return 1; })()`;
const PAGE = '#group-detail .gpage';
const ready = (id) => `(() => { const g = document.querySelector(${JSON.stringify(PAGE)}); return !!g && !!g.querySelector('.gpage-title')?.textContent
  && location.hash.startsWith('#feature/${id}') && !!g.querySelector('.run-members'); })()`;
async function go(hash, id) {
  await ev(`location.hash=${JSON.stringify(hash)};0`);
  await waitFor(ready(id), `${hash}: the feature page`);
  await sleep(300);
}
const MEASURE = `(() => {
  const g = document.querySelector(${JSON.stringify(PAGE)});
  const kids = [...g.children].map((c) => c.classList[0]);
  const tabs = [...g.querySelectorAll('.gpage-tabs .rd-tab')].filter((t) => !t.hidden);
  const card = g.querySelector('.gpage-card');
  const runsPanel = g.querySelector('.gpage-panel[data-tab="runs"]');
  const se = document.scrollingElement;
  return { kids, labels: tabs.map((t) => t.textContent), ids: tabs.map((t) => t.dataset.tab),
    selected: g.querySelector('.gpage-tabs .rd-tab[aria-selected="true"]')?.dataset.tab ?? null,
    cardFirstInOverview: runsPanel?.firstElementChild === card, cardOnRoot: card?.parentElement === g,
    headThenTabs: g.querySelector('.gpage-head')?.nextElementSibling === g.querySelector('.gpage-tabs'),
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth,
    audit: (${auditGroupPageLayout})(g, null, document) };
})()`;
async function axOf(selector) {
  const { result } = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  if (!result.objectId) return null;
  const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  const n = nodes[0];
  const prop = (k) => n.properties?.find((p) => p.name === k)?.value?.value;
  return { role: n.role?.value, name: n.name?.value, selected: prop('selected') ?? null, focused: prop('focused') ?? false };
}

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('DOM.enable'); await cdp('Accessibility.enable');
await width(WIDE);
await open(`${base}/?proof=tabs#runs`);
await waitFor('!!document.body', 'the app shell');
await ev(SKIP_WELCOME);
check(/\bshaperSmallRuns\b/.test(await ev('document.documentElement.dataset.flags || ""')), 'the page has shaperSmallRuns on');

for (const [state, id] of STATES) {
  // ---- the addresses: the bare one, /runs and the old /overview select Overview; /requirements/ship focuses the Ship card.
  await width(WIDE); await setTheme('light');
  const addr = {};
  for (const tail of ['', '/runs', '/overview']) {
    await go(`#feature/${id}${tail}`, id);
    const m = await ev(MEASURE);
    addr[tail || '(bare)'] = m.selected;
    check(m.selected === 'runs' && m.labels[0] === 'Overview' && m.cardFirstInOverview,
      `${state} #feature/ID${tail}: Overview has aria-selected and the card first inside it (${m.selected}, ${m.labels[0]})`);
  }
  await go(`#feature/${id}/requirements/ship`, id);
  await waitFor('!!document.activeElement?.closest("[data-ship-card]")', `${state} /requirements/ship: the Ship card focused`, 8000);
  addr['/requirements/ship'] = await ev(`document.querySelector(${JSON.stringify(PAGE)} + ' .gpage-tabs .rd-tab[aria-selected="true"]')?.dataset.tab`);
  check(addr['/requirements/ship'] === 'requirements' && await ev('!!document.activeElement?.closest("[data-ship-card]")'),
    `${state} /requirements/ship: Requirements selected and [data-ship-card] focused`);
  results.addresses[state] = addr;

  // ---- the accessibility tree and the keyboard, on Overview.
  await go(`#feature/${id}`, id);
  const list = await axOf(`${PAGE} .gpage-tabs`);
  const first = await axOf(`${PAGE} .gpage-tabs .rd-tab[data-tab="runs"]`);
  results.ax[state] = { list, first };
  check(list?.role === 'tablist', `${state} AX: the tab row is a tablist (${list?.role})`);
  check(first?.role === 'tab' && first.name === 'Overview' && first.selected === true, `${state} AX: its first tab is "Overview" and selected (${JSON.stringify(first)})`);
  await ev(`(() => { const bs = [...document.querySelectorAll(${JSON.stringify(PAGE)} + ' .gpage-bar button, ' + ${JSON.stringify(PAGE)} + ' .gpage-bar a[href]')]
    .filter((b) => b.offsetParent && !b.disabled); bs[bs.length - 1].focus(); return 0; })()`);
  let presses = 0;
  while (presses < 6 && !(await ev('!!document.activeElement?.matches(".gpage-tabs .rd-tab")'))) { await key('Tab'); presses += 1; }
  const reached = await ev('document.activeElement?.dataset.tab ?? null');
  check(reached === 'runs', `${state} keyboard: Tab from the bar's last button reaches the Overview tab (${reached}, ${presses} press${presses === 1 ? '' : 'es'})`);
  await ev(`document.querySelector(${JSON.stringify(PAGE)} + ' .gpage-tabs .rd-tab[data-tab="requirements"]').focus();0`);
  await key('Enter');
  await waitFor(`document.querySelector(${JSON.stringify(PAGE)} + ' .gpage-tabs .rd-tab[data-tab="requirements"]')?.getAttribute('aria-selected') === 'true'`,
    `${state} keyboard: Enter on Requirements selects it`, 5000);
  results.keys[state] = { presses, reached, enter: await ev(`location.hash`) };
  check(/\/requirements$/.test(results.keys[state].enter), `${state} keyboard: Enter on Requirements selects it (${results.keys[state].enter})`);

  // ---- the shots: 1280px and 360px, light and dark.
  await go(`#feature/${id}`, id);
  for (const theme of THEMES) {
    for (const w of [WIDE, NARROW]) {
      await width(w); await setTheme(theme);
      await ev('window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE);
      results.measures.push({ state, theme, width: w, ...m });
      const where = `${state} ${theme} ${w}px`;
      check(m.kids.slice(0, 3).join(',') === 'gpage-bar,gpage-head,gpage-tabs' && m.kids.slice(3).every((c) => c === 'gpage-panel'),
        `${where}: the root reads bar, head, tabs, then the panels (${m.kids.join(', ')})`);
      check(m.headThenTabs, `${where}: the tabs sit directly under the title`);
      check(JSON.stringify(m.labels) === JSON.stringify(LABELS), `${where}: the tabs read ${m.labels.join(', ')}`);
      check(m.cardFirstInOverview && !m.cardOnRoot, `${where}: .gpage-card is the Overview panel's first element child`);
      check(m.scrollWidth <= m.clientWidth, `${where}: no sideways scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      check(m.audit.length === 0, `${where}: auditGroupPageLayout finds nothing${m.audit.length ? ` — ${JSON.stringify(m.audit.slice(0, 4))}` : ''}`);
      await shot(`${state}-${w}-${theme}`);
    }
  }
}

// ---- A11: a feature started without the flag keeps today's page: Runs, Overview, Decisions and the card above the tabs.
await width(WIDE); await setTheme('light');
await go(`#feature/${unmarkedId}`, unmarkedId);
const um = await ev(MEASURE);
results.unmarked = um;
check(['Runs', 'Overview', 'Decisions'].every((l) => um.labels.includes(l)) && um.labels[0] === 'Runs' && !um.labels.includes('Requirements'),
  `unmarked: today's tabs (${um.labels.join(', ')})`);
check(um.cardOnRoot && um.kids.indexOf('gpage-card') === um.kids.indexOf('gpage-tabs') - 1, `unmarked: the card above the tabs (${um.kids.join(', ')})`);
await shot('unmarked-1280-light');
check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each 1280px shot beside its still, region by region.
const REGIONS = [
  ['The page bar (Back or crumbs, the primary, Stop, ⋯)', 'in A1, A2, A11, matches'],
  ['The title and the Feature chip', 'in A1, A2, A11, matches'],
  ['The tab row directly under the title: Overview, Requirements, Decisions, Cost, Log', 'in A1, A2, A11, matches'],
  ['The status card as the first thing in the Overview panel, with the runs under it', 'in A1, A2, A11, matches'],
  ['The status card\'s own content (status head, bars, label rows, tiles), changed by later slices', 'outside A1, A2, A11, today'],
  ['The sample content: the proof\'s seeded runs, not the mock\'s email feature', 'outside A1, A2, A11, today'],
];
const still = (state, theme) => `${STILLS ? `${STILLS}/` : ''}A-overview-${state}-${theme}.png`;
const md = ['# Feature page tabs proof', '', `Verdict: ${failed ? `FAIL (${failed})` : 'pass'} · ${new Date().toISOString()} · Expert`, '',
  '| State | Theme | Width | App shot | Still |', '|---|---|---|---|---|',
  ...STATES.flatMap(([s]) => THEMES.flatMap((t) => [WIDE, NARROW].map((w) => `| ${s} | ${t} | ${w} | feature-tabs-${s}-${w}-${t}.png | ${w === WIDE
    ? (s === 'working' ? `A-overview-working-${t}.png` : `A-overview-paused-${t}.png`).replace(/^/, STILLS ? `${STILLS}/` : '')
    : '(no 360px still: measured, see the checks)'} |`))),
  '| unmarked | light | 1280 | feature-tabs-unmarked-1280-light.png | (A11: today\'s page) |',
  '', '## Regions', '', ...REGIONS.map(([r, mark]) => `- ${r} (${mark})`), '',
  `Stills: ${STATES.map(([s]) => THEMES.map((t) => still(s, t)).join(', ')).join(', ')}`, '',
  '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'feature-tabs-proof.md'), md.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(`${failed ? `FAIL ${failed}` : 'PASS'} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
