#!/usr/bin/env node
// tools/verify-effort-line-cdp.mjs — headless-Chrome proof of the Effort line (R-ux-1, ui/public/shape/effort-line.mjs)
// on the mock engine with shaperSmallRuns on. A fixture page in the real app imports the real `renderCareStart`
// (ui/public/shape/proposal.mjs) and `renderEffortLine` by their served URLs into a `.qpanel` host and paints eight
// states: the Start card at worca-pick, balanced, lean, no-estimate, no-pick and narrow (360px), and the read-only line
// at 1280px (read-only) and 360px (read-only-narrow), each in light and dark (16 PNGs). It measures each arrow's centre
// against its stretch's centre, the line's height per state, scrollWidth/clientWidth and the line's rect against its
// card, and reads the accessibility tree (the radiogroup, each radio after Tab, Left and Right, the read-only line).
// The Story on the Start card ('story', flag shaperSmallRuns): the .qpanel at a clientWidth of 521 and 520, with and
// without the once-only sentence, plain and technical, light and dark, checking each label against its proposal; plus one
// shot of the card detail with the step title.
// The first step ('first-step', flag shaperSmallRuns): the .qpanel at a clientWidth of 521 and 520, with a story, with
// none and with no estimate, light and dark: the sentence (.care-why), "fixed after Start" (.care-fixed) beside the
// track at 521 and under it at 520, the fold "Estimate and what … does" opened by Enter and shut by Space, no sideways
// scroll; plus not-ready (521, light), a 360px card (light) and the flag off (521, light). Each shot is paired with the
// stills D-start-first-step-story, D-start-no-story and D-start-no-estimate.
// An edited Story: 'story-changing' (a pencil clicked, its field focused) and 'story-removed-fill' (a removed part and
// "Fill in again"), light and dark at 521, plus each in light at 360, beside E-start-story-edit and E-start-story-removed.
// Sized again: 'story-sizing' ("Sizing again…" on an injected card, light and dark at 521) and 'story-sized' (the new
// sentence after a removal posted on a live mock run started from a chat card, light and dark), each reading the
// sentence's role and live value and Start's state; Tab reaches Start and the focus stays on it across the repaint.
// One live mock run (wf_shape) then waits at the Start ask (care-1), presses Left, clicks "Start shaping" and reads
// the stored level. Writes the PNGs, effort-line-measure.json and effort-line-proof.md (each start shot paired with its
// still B-effort-start-{state}-{theme}.png) to SHOTS_DIR.
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4953 SHOTS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-effort-line-cdp.mjs
import { spawn, execFileSync } from 'node:child_process';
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
const results = { startedAt: new Date(T0).toISOString(), verdict: null, shots: [], measures: [], ax: {}, live: null, checks: [] };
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
home = await mkdtemp(path.join(tmpdir(), 'worca-effort-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-effort-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'effort-line-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-effort-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# effort line proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs } = await imp('../ui/server.mjs');
const { addProject } = await imp('../src/core/projects.mjs');
const { careOfPipeline } = await imp('../src/core/shape/small-runs.mjs');
const { createThread, appendMessage } = await imp('../src/core/ask/store.mjs');
const { STORY_SWITCH_BLOCK } = await imp('../src/shared/shape/story.mjs');   // the seeds stand in for a send with the switch on
const { INTENT_LEADS, shapeRoleLine } = await imp('../src/shared/intent-leads.mjs');
const { _setGuideCheckForTest } = await imp('../src/core/prompt-check/grade.mjs');
const { SIZING_AGAIN } = await imp('../ui/public/shape/start-why.mjs');
const { writeProjectSettings } = await imp('../src/core/settings-cascade.mjs');
srv = server;
await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
try { await addProject({ name: 'Proof', path: proj }); } catch { /* already onboarded */ }
log(`server ${base}`);

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-effort-profile-'));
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
  await sleep(150);
}
async function key(k, code) {
  for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: k, code: code || k, windowsVirtualKeyCode: { ArrowLeft: 37, ArrowRight: 39, Tab: 9, Enter: 13, ' ': 32 }[k] || 0,
    ...(type === 'keyDown' && { Enter: '\r', ' ': ' ' }[k] ? { text: { Enter: '\r', ' ': ' ' }[k] } : {}) });
  await sleep(80);
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `effort-${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(path.basename(file));
  return file;
}

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('DOM.enable'); await cdp('Accessibility.enable');
await width(WIDE);
await open(`${base}/?proof=effort#chat/new`);
await waitFor('!!document.querySelector("main, #app, body")', 'the app shell');
check(/\bshaperSmallRuns\b/.test(await ev('document.documentElement.dataset.flags || ""')), 'the page has shaperSmallRuns on');

// ---- the fixture: a full-viewport host over the app, a `.qpanel` card holding the real painters' output.
const est = (costUsd) => ({ costUsd, minutes: 10, perRun: costUsd });
const POS = (priced) => ({
  lean: { description: 'Builds the requirements with one fix cycle and the everyday model.', estimate: priced ? est(18) : null },
  balanced: { description: 'Builds the requirements with two fix cycles; the strong model reviews.', estimate: priced ? est(26) : null },
  thorough: { description: 'Builds with three fix cycles, a second reviewer and at most 2 requirements per run.', estimate: priced ? est(41) : null },
});
const care = (over = {}) => ({ size: 'large', facts: { touches: ['payments'], requirements: 8, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' }, positions: POS(true), estimateCap: null,
  history: {}, names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null, ...over });
// state -> [the card's ask, the level the person picks, the width]
const START_STATES = [
  ['worca-pick', care(), null, WIDE],
  ['balanced', care(), 'balanced', WIDE],
  ['lean', care(), 'lean', WIDE],
  ['no-estimate', care({ positions: POS(false) }), 'balanced', WIDE],
  ['no-pick', care({ pick: null }), null, WIDE],
  ['narrow', care(), 'balanced', NARROW],
];
const READ_ONLY = [['read-only', WIDE], ['read-only-narrow', NARROW]];
const READ_ONLY_INPUT = { chosen: 'balanced', pick: 'thorough', reason: 'Worca picks Thorough: it touches payments', estimates: null, runs: 3 };

const MOUNT = `(async (kind, input, pickLevel) => {
  const { renderCareStart } = await import('/shape/proposal.mjs');
  const { effortLineModel, renderEffortLine } = await import('/shape/effort-line.mjs');
  document.getElementById('effort-proof')?.remove();
  const host = document.createElement('div');
  host.id = 'effort-proof';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:auto;background:var(--bg);padding:24px 0;';
  const wrap = document.createElement('div');
  wrap.style.cssText = 'max-width:640px;margin:0 auto;padding:0 12px;';
  const panel = document.createElement('div');
  panel.className = 'qpanel';
  wrap.appendChild(panel); host.appendChild(wrap); document.body.appendChild(host);
  if (kind === 'start') {
    const r = renderCareStart(document, { id: 'care-1', kind: 'care', care: input }, { submit: () => true });
    r.render(panel);
    if (pickLevel) panel.querySelector('[role="radio"][data-position="' + pickLevel + '"]').click();
  } else panel.appendChild(renderEffortLine(document, effortLineModel(input)));
  document.activeElement?.blur?.();
  return true;
})`;
const MEASURE = `(() => {
  const line = document.querySelector('#effort-proof .effort-line');
  if (!line) return null;
  const card = document.querySelector('#effort-proof .qpanel');
  const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
  const centre = (el) => { const b = el.getBoundingClientRect(); return b.left + b.width / 2; };
  const stretches = [...line.querySelectorAll('.effort-stretch')];
  const at = (row) => { const x = line.querySelector(row); return x ? ['lean', 'balanced', 'thorough'].indexOf(x.dataset.at) : -1; };
  const arrows = [['.effort-upper', '.effort-upper .effort-arrow'], ['.effort-lower', '.effort-lower .effort-arrow']].flatMap(([row, sel]) => {
    const a = line.querySelector(sel); const i = at(row);
    return a && i >= 0 ? [{ row, at: i, dx: Math.abs(centre(a) - centre(stretches[i])) }] : [];
  });
  const se = document.scrollingElement;
  return { line: r(line), card: r(card), body: r(line.querySelector('.effort-body')), arrows,
    filled: line.querySelectorAll('.effort-stretch.is-filled').length, upper: line.querySelector('.effort-label')?.textContent ?? null,
    lower: line.querySelector('.effort-word')?.textContent ?? null, title: line.getAttribute('title'),
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth,
    hostScrollWidth: document.getElementById('effort-proof').scrollWidth, hostClientWidth: document.getElementById('effort-proof').clientWidth };
})()`;

const heights = {};
for (const theme of THEMES) {
  for (const [state, input, pickLevel, w] of START_STATES) {
    await width(w);
    await ev(`${MOUNT}('start', ${JSON.stringify(input)}, ${JSON.stringify(pickLevel)})`);
    await setTheme(theme);
    await waitFor('!!document.querySelector("#effort-proof .effort-line")', `${state} ${theme}: the line`);
    const m = await ev(MEASURE);
    results.measures.push({ state, theme, width: w, ...m });
    (heights[w] ||= []).push(m.body.height);
    check(m.arrows.length && m.arrows.every((a) => a.dx <= 1), `${state} ${theme} ${w}px: each arrow's centre within 1px of its stretch's (${m.arrows.map((a) => a.dx.toFixed(2)).join(', ')})`);
    check(m.line.left >= m.card.left - 0.5 && m.line.right <= m.card.right + 0.5, `${state} ${theme} ${w}px: the line sits inside the card`);
    check(m.scrollWidth === m.clientWidth && m.hostScrollWidth === m.hostClientWidth, `${state} ${theme} ${w}px: no sideways scroll (scrollWidth ${m.scrollWidth} = clientWidth ${m.clientWidth})`);
    if (state === 'no-pick') check(m.filled === 0 && m.lower === null, `no-pick ${theme}: no fill, no lower word`);
    else check(m.filled === 3 && m.lower === 'Complex task', `${state} ${theme}: 3 filled stretches and "Complex task"`);
    await shot(`start-${state}-${theme}`);
  }
  for (const [state, w] of READ_ONLY) {
    await width(w);
    await ev(`${MOUNT}('line', ${JSON.stringify(READ_ONLY_INPUT)}, null)`);
    await setTheme(theme);
    await waitFor('!!document.querySelector("#effort-proof .effort-line")', `${state} ${theme}: the line`);
    const m = await ev(MEASURE);
    results.measures.push({ state, theme, width: w, ...m });
    check(m.arrows.length === 2 && m.arrows.every((a) => a.dx <= 1), `${state} ${theme} ${w}px: each arrow's centre within 1px of its stretch's`);
    check(m.line.left >= m.card.left - 0.5 && m.line.right <= m.card.right + 0.5, `${state} ${theme} ${w}px: the line sits inside its host`);
    check(m.scrollWidth === m.clientWidth && m.hostScrollWidth === m.hostClientWidth, `${state} ${theme} ${w}px: no sideways scroll`);
    await shot(`${state}-${theme}`);
  }
}
for (const [w, hs] of Object.entries(heights)) check(new Set(hs.map((h) => Math.round(h * 10))).size === 1, `${w}px: the line's height is the same in every state (${[...new Set(hs)].join(', ')})`);

// ---- the Story on the Start card ('story' state, ui/public/shape/story-fold.mjs): the `.qpanel` itself sized to a
// clientWidth of exactly 521 (open, label beside) and 520 (shut, label above), with and without the once-only sentence
// (intro), in the 'plain' and 'technical' wordings, each in light and dark. Every part is kept, so the longest labels of
// both registers ("How you know it worked", "Acceptance checks") are measured: at 521 each row's dt ends before its dd.
const STORY_TEXTS = { who: 'Team leads who review the week.', what: 'A digest of the week\'s runs, grouped by project.',
  trigger: 'Every Monday morning, or when a lead asks for it.', limits: 'Only runs the lead can see.',
  done: 'Each lead gets one digest on Monday that lists every run of the past week, with its cost and its outcome, '
    + 'and nothing from projects they cannot open.' };
const storyOf = (register, intro) => ({ revision: 1, size: 'large', register,
  parts: ['who', 'what', 'trigger', 'done'].map((id) => ({ id, text: STORY_TEXTS[id], by: id === 'trigger' ? 'person' : 'refiner' })),
  removed: [{ id: 'limits', by: 'refiner' }], ...(intro ? { intro: true } : {}) });
const STORY_WIDTHS = [521, 520];
const STORY_MOUNT = `(async (input, cardWidth) => {
  const { renderCareStart } = await import('/shape/proposal.mjs');
  document.getElementById('effort-proof')?.remove();
  const host = document.createElement('div');
  host.id = 'effort-proof';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:auto;background:var(--bg);padding:24px 12px;';
  const panel = document.createElement('div');
  panel.className = 'qpanel';
  panel.style.margin = '0 auto';
  host.appendChild(panel); document.body.appendChild(host);
  panel.style.width = cardWidth + 'px';
  panel.style.width = (2 * cardWidth - panel.clientWidth) + 'px';   // padding and border aside: clientWidth is exactly cardWidth
  const r = renderCareStart(document, { id: 'care-1', kind: 'care', care: input }, { submit: () => true });
  r.render(panel);
  document.activeElement?.blur?.();
  return panel.clientWidth;
})`;
const STORY_MEASURE = `(() => {
  const panel = document.querySelector('#effort-proof .qpanel');
  const story = panel.querySelector('.care-story');
  if (!story) return null;
  const head = story.querySelector('button.plan-check-line');
  const rows = [...story.querySelectorAll('.rd-kv-row')].map((row) => {
    const dt = row.querySelector('dt').getBoundingClientRect();
    const dd = row.querySelector('dd').getBoundingClientRect();
    const text = row.querySelector('.care-story-text');
    return { id: row.dataset.fact, label: row.querySelector('dt').textContent, beside: dt.right <= dd.left, above: dt.bottom <= dd.top,
      lines: Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight)) };
  });
  return { cardClientWidth: panel.clientWidth, narrow: story.classList.contains('is-narrow'), expanded: head?.getAttribute('aria-expanded') ?? null,
    intro: !!story.querySelector('.care-story-intro'), head: story.querySelector('.plan-fold-text')?.textContent ?? null, rows,
    title: panel.querySelector('.ask-mcard-title')?.textContent ?? null,
    hostScrollWidth: document.getElementById('effort-proof').scrollWidth, hostClientWidth: document.getElementById('effort-proof').clientWidth };
})()`;
const storyShots = [];
await width(WIDE);
for (const theme of THEMES) {
  for (const register of ['plain', 'technical']) {
    for (const intro of [false, true]) {
      for (const cardWidth of STORY_WIDTHS) {
        const measured = await ev(`${STORY_MOUNT}(${JSON.stringify(care({ story: storyOf(register, intro) }))}, ${cardWidth})`);
        await setTheme(theme);
        await waitFor('!!document.querySelector("#effort-proof .care-story")', `story ${register} ${theme} ${cardWidth}: the fold`);
        if (cardWidth <= 520) {   // the shut fold, then opened, so the label above its proposal is measured too
          await ev('document.querySelector("#effort-proof .care-story button.plan-check-line").click(); 0');
          await sleep(80);
        }
        const m = await ev(STORY_MEASURE);
        const name = `story-${register}${intro ? '-intro' : ''}-${cardWidth}-${theme}`;
        results.measures.push({ state: 'story', register, intro, theme, cardWidth, measured, ...m });
        check(m.cardClientWidth === cardWidth, `${name}: the .qpanel's clientWidth is ${m.cardClientWidth} (want ${cardWidth})`);
        check(m.narrow === (cardWidth <= 520), `${name}: ${cardWidth <= 520 ? 'narrow, label above' : 'wide, label beside'}`);
        check(m.intro === intro, `${name}: the once-only sentence ${intro ? 'shows' : 'is absent'}`);
        check(m.title === 'Your turn: check the story and start', `${name}: the step title (${m.title})`);
        check(m.rows.length === 4 && m.rows.every((r) => r.lines <= 2), `${name}: 4 rows, each proposal on at most two lines (${m.rows.map((r) => r.lines).join(',')})`);
        if (cardWidth > 520) check(m.rows.every((r) => r.beside), `${name}: every dt.right <= dd.left (${m.rows.filter((r) => !r.beside).map((r) => r.label).join(', ') || 'no overlap'})`);
        else check(m.rows.every((r) => r.above), `${name}: every label above its proposal`);
        check(m.hostScrollWidth === m.hostClientWidth, `${name}: no sideways scroll`);
        storyShots.push([name, theme, cardWidth]);
        await shot(name);
        if (cardWidth <= 520) {   // and as it first shows: shut
          await ev('document.querySelector("#effort-proof .care-story button.plan-check-line").click(); 0');
          await sleep(80);
          storyShots.push([`${name}-folded`, theme, cardWidth]);
          await shot(`${name}-folded`);
        }
      }
    }
  }
}
// One screen with the feature card's detail (the real oneCardModel for the same ask) above the step: does the detail
// "Check the story and start" sit with the title "Your turn: check the story and start"? Recorded for the owner.
const cardHead = {};
for (const theme of THEMES) {
  await ev(`${STORY_MOUNT}(${JSON.stringify(care({ story: storyOf('plain', false) }))}, 640)`);
  cardHead[theme] = await ev(`(async () => {
    const { oneCardModel } = await import('/shape/feature-card.mjs');
    const pq = { id: 'care-1', kind: 'care', care: { story: ${JSON.stringify(storyOf('plain', false))} } };
    const own = { source: 'live', terminal: false, runId: 'run-p1', pipelineId: 'p1', status: 'running', shaping: { rounds: [] }, pendingQuestion: pq };
    const m = oneCardModel({ own, card: { pipelineId: 'p1', feature: null, log: [], smallRuns: true } });
    const line = document.createElement('p');
    line.className = 'cap';
    line.textContent = m ? m.detail : '';
    const panel = document.querySelector('#effort-proof .qpanel');
    panel.parentElement.insertBefore(line, panel);
    line.style.cssText = 'width:640px;margin:0 auto 8px;';
    return { detail: m ? m.detail : null, title: panel.querySelector('.ask-mcard-title')?.textContent ?? null };
  })()`);
  await setTheme(theme);
  check(cardHead[theme].detail === 'Check the story and start', `card head ${theme}: the S0 detail reads "Check the story and start" (${cardHead[theme].detail})`);
  await shot(`story-card-head-${theme}`);
}
results.storyCardHead = cardHead;
const sameScreen = THEMES.some((t) => cardHead[t].detail === 'Check the story and start' && cardHead[t].title === 'Your turn: check the story and start');

// ---- the first step says why it is here ('first-step'): the sentence, the Effort row's cap and the one fold.
const FIRST_FACTS = { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' };
const FIRST_STEP = {
  story: care({ facts: FIRST_FACTS, story: storyOf('technical', false) }),
  'no-story': care({ facts: FIRST_FACTS }),
  'no-estimate': care({ size: null, facts: { ...FIRST_FACTS, requirements: null, size: null }, positions: POS(false) }),
  'not-ready': care({ facts: FIRST_FACTS, storyNotReady: true }),
  'flag-off': care({ facts: FIRST_FACTS }),
};
const FIRST_STILL = { story: 'D-start-first-step-story', 'no-story': 'D-start-no-story', 'no-estimate': 'D-start-no-estimate' };
const FIRST_CELLS = [
  ...THEMES.flatMap((theme) => ['story', 'no-story', 'no-estimate'].flatMap((state) => [521, 520].map((w) => [state, w, theme]))),
  ['not-ready', 521, 'light'], ['story', 360, 'light'], ['flag-off', 521, 'light'],
];
const FIRST_MEASURE = `(() => {
  const panel = document.querySelector('#effort-proof .qpanel');
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, cy: b.top + b.height / 2 }; };
  const step = panel.querySelector('.care-start');
  const fold = panel.querySelector('.care-fold');
  return { cardClientWidth: panel.clientWidth, narrow: step.classList.contains('is-narrow'),
    why: panel.querySelector('.care-why')?.textContent ?? null, upper: panel.querySelector('.effort-label')?.textContent ?? null,
    cap: r(panel.querySelector('.care-fixed')), capText: panel.querySelector('.care-fixed')?.textContent ?? null,
    track: r(panel.querySelector('.effort-track')), fold: fold?.querySelector('.plan-fold-text')?.textContent ?? null,
    sizeRows: panel.querySelectorAll('.rd-kv-row[data-fact="size"]').length, dollar: /\\$/.test(step.textContent),
    hostScrollWidth: document.getElementById('effort-proof').scrollWidth, hostClientWidth: document.getElementById('effort-proof').clientWidth };
})()`;
const FOLD_OPEN = 'document.querySelector("#effort-proof .care-fold")?.getAttribute("aria-expanded")';
const { startWhySentence } = await imp('../ui/public/shape/start-why.mjs');
// The flag is on and a Start ask is a marked run's, so the sentence with no number names the story criteria.
const START_WHY_UNKNOWN = startWhySentence({ size: null, criteria: true });
const firstShots = [];
const flagsOn = await ev('document.documentElement.dataset.flags || ""');
await width(WIDE);
for (const [state, cardWidth, theme] of FIRST_CELLS) {
  const name = `first-step-${state}-${cardWidth}-${theme}`;
  if (state === 'flag-off') await ev(`document.documentElement.dataset.flags = ${JSON.stringify(flagsOn.replace(/\bshaperSmallRuns\b/g, ''))}; 0`);
  try {
    await ev(`${STORY_MOUNT}(${JSON.stringify(FIRST_STEP[state])}, ${cardWidth})`);
    await setTheme(theme);
    await waitFor('!!document.querySelector("#effort-proof .care-start")', `${name}: the step`);
    await sleep(120);   // the ResizeObserver's first tick
    const m = await ev(FIRST_MEASURE);
    results.measures.push({ state: 'first-step', cell: state, theme, cardWidth, ...m });
    check(m.cardClientWidth === cardWidth, `${name}: the .qpanel's clientWidth is ${m.cardClientWidth} (want ${cardWidth})`);
    check(m.hostScrollWidth === m.hostClientWidth, `${name}: no sideways scroll`);
    if (state === 'flag-off') {
      check(m.why === null && m.cap === null && m.sizeRows === 1 && /^What /.test(m.fold || ''), `${name}: today's card (no sentence, no cap, the Size row, "${m.fold}")`);
    } else {
      check(m.sizeRows === 0, `${name}: no Size row`);
      check(m.capText === 'fixed after Start', `${name}: the cap reads "${m.capText}"`);
      check(m.narrow === (cardWidth <= 520), `${name}: ${cardWidth <= 520 ? 'narrow' : 'wide'}`);
      if (cardWidth > 520) check(m.cap.left >= m.track.right && Math.abs(m.cap.cy - m.track.cy) <= 4,
        `${name}: the cap beside the track (cap.left ${m.cap.left.toFixed(1)} >= track.right ${m.track.right.toFixed(1)}, centres ${Math.abs(m.cap.cy - m.track.cy).toFixed(1)}px apart)`);
      else check(m.cap.top >= m.track.bottom, `${name}: the cap under the track (cap.top ${m.cap.top.toFixed(1)} >= track.bottom ${m.track.bottom.toFixed(1)})`);
      if (state === 'no-estimate') check(m.why === START_WHY_UNKNOWN && !m.dollar, `${name}: the sentence with no number and no "$" (${m.why})`);
      else check(/^This is a large task, about 16 story criteria\. Worca writes them down first, then builds in about 8 runs\.$/.test(m.why || ''), `${name}: the sentence (${m.why})`);
      check(m.fold === 'Estimate and what Thorough does', `${name}: the fold reads "${m.fold}"`);
      // The fold by real key presses on its native button: Enter opens it, Space shuts it.
      await ev('document.querySelector("#effort-proof .care-fold").focus(); 0');
      await key('Enter');
      const opened = await ev(FOLD_OPEN);
      await key(' ');
      const shut = await ev(FOLD_OPEN);
      check(opened === 'true' && shut === 'false', `${name}: Enter opens the fold (${opened}) and Space shuts it (${shut})`);
      await ev('document.activeElement?.blur?.(); 0');
    }
    firstShots.push([name, state, cardWidth, theme, m]);
    await shot(name);
  } finally {
    if (state === 'flag-off') await ev(`document.documentElement.dataset.flags = ${JSON.stringify(flagsOn)}; 0`);
  }
}

// ---- an edited Story (ui/public/shape/story-edit.mjs): 'story-changing' (a part's pencil clicked, its field focused) and
// 'story-removed-fill' (a removed part, so the head counts it open and "Fill in again" shows), light and dark at a
// 521px card, plus each in light at 360px; each beside its still (E-start-story-edit, E-start-story-removed).
const EDIT_STORY = {
  'story-changing': storyOf('plain', false),
  'story-removed-fill': { ...storyOf('plain', false), revision: 2, parts: storyOf('plain', false).parts.filter((p) => p.id !== 'who'),
    removed: [{ id: 'limits', by: 'refiner' }, { id: 'who', by: 'person' }] },
};
const EDIT_STILL = { 'story-changing': 'E-start-story-edit', 'story-removed-fill': 'E-start-story-removed' };
const EDIT_CELLS = [...THEMES.flatMap((theme) => Object.keys(EDIT_STORY).map((state) => [state, 521, theme])),
  ...Object.keys(EDIT_STORY).map((state) => [state, 360, 'light'])];
const EDIT_MEASURE = `(() => {
  const panel = document.querySelector('#effort-proof .qpanel');
  const story = panel.querySelector('.care-story');
  const box = panel.getBoundingClientRect();
  const inside = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return b.left >= box.left - 0.5 && b.right <= box.right + 0.5; };
  const field = story.querySelector('input');
  const fill = [...story.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Fill in again') || null;
  const headBtn = story.querySelector('button.plan-check-line');
  const onHead = (() => { if (!fill || !headBtn || headBtn.contains(fill)) return false; const a = fill.getBoundingClientRect(); const b = headBtn.getBoundingClientRect(); return a.top < b.bottom && a.bottom > b.top && a.left >= b.right; })();
  return { fillOnHead: onHead, field: !!field, fieldName: field?.getAttribute('aria-label') ?? null, fieldFocused: !!field && document.activeElement === field,
    fieldInside: inside(field), fill: !!fill, fillInside: inside(fill), head: story.querySelector('.plan-fold-text')?.textContent ?? null,
    scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth,
    hostScrollWidth: document.getElementById('effort-proof').scrollWidth, hostClientWidth: document.getElementById('effort-proof').clientWidth };
})()`;
const editShots = [];
await width(WIDE);
for (const [state, cardWidth, theme] of EDIT_CELLS) {
  const name = `${state}-${cardWidth}-${theme}`;
  await ev(`${STORY_MOUNT}(${JSON.stringify(care({ facts: FIRST_FACTS, story: EDIT_STORY[state] }))}, ${cardWidth})`);
  await setTheme(theme);
  await waitFor('!!document.querySelector("#effort-proof .care-story")', `${name}: the Story`);
  await sleep(120);
  if (cardWidth <= 520) {   // the fold is shut on a narrow card: open it so the rows show
    await ev('document.querySelector("#effort-proof .care-story button.plan-check-line")?.click(); 0');
    await sleep(80);
  }
  if (state === 'story-changing') {
    await ev('document.querySelector("#effort-proof .care-story .rd-kv-row button[aria-label^=\'Change: \']").click(); 0');
    await sleep(80);
  }
  const m = await ev(EDIT_MEASURE);
  results.measures.push({ state, theme, cardWidth, ...m });
  if (state === 'story-changing') {
    check(m.field && m.fieldFocused && m.fieldName === 'Who is it for', `${name}: the field is open, focused and named by its label (${m.fieldName})`);
    check(m.fieldInside === true, `${name}: the field stays inside the card`);
  } else {
    check(m.fill && m.fillInside === true, `${name}: "Fill in again" shows inside the card`);
    check(m.fillOnHead === true, `${name}: "Fill in again" sits at the end of the head line, beside the head`);
    check(/· 2 open$/.test(m.head || ''), `${name}: the head counts the open parts (${m.head})`);
  }
  check(m.scrollWidth === m.clientWidth && m.hostScrollWidth === m.hostClientWidth, `${name}: no sideways scroll`);
  editShots.push([name, state, cardWidth, theme]);
  await shot(name);
}

// ---- the accessibility tree: the radiogroup, each radio after Tab, Left and Right; the read-only line.
async function axOf(selector) {
  // The node by a fresh object handle: a DOM nodeId goes stale when the fixture repaints.
  const { result } = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  if (!result.objectId) return null;
  const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  const n = nodes[0];
  const prop = (k) => n.properties?.find((p) => p.name === k)?.value?.value;
  return { role: n.role?.value, name: n.name?.value, description: n.description?.value ?? null, checked: prop('checked') ?? null, focused: prop('focused') ?? false,
    live: prop('live') ?? null };
}
const radioAx = async () => Promise.all(['lean', 'balanced', 'thorough'].map((p) => axOf(`#effort-proof [role="radio"][data-position="${p}"]`)));
await width(WIDE);
await setTheme('light');
await ev(`${MOUNT}('start', ${JSON.stringify(care())}, null)`);
await ev(`(() => { const b = document.createElement('button'); b.id = 'ax-before'; b.className = 'btn btn-sm'; b.textContent = 'before';
  document.querySelector('#effort-proof .qpanel').prepend(b); b.focus(); return true; })()`);
results.ax.group = await axOf('#effort-proof [role="radiogroup"]');
check(results.ax.group?.role === 'radiogroup' && results.ax.group.name === 'Effort', `AX: the radiogroup is named "Effort" (${JSON.stringify(results.ax.group)})`);
check((results.ax.group?.description || '').startsWith('Complex task'), 'AX: the radiogroup is described by the tooltip');
// Tab from the button before the card's controls until a radio holds the focus.
let tabs = 0;
while (tabs < 12 && !(await ev('document.activeElement?.getAttribute("role") === "radio"'))) { await key('Tab'); tabs += 1; }
results.ax.afterTab = await radioAx();
check(await ev('document.activeElement?.dataset.position') === 'thorough', 'Tab lands on the checked radio (Thorough), the one tab stop');
check(results.ax.afterTab.map((r) => r?.name).join(',') === 'Lean,Balanced,Thorough', 'AX: the radios are named Lean, Balanced and Thorough');
check(results.ax.afterTab.every((r) => r?.description), `AX: each radio describes its level (${results.ax.afterTab.map((r) => r?.description).join(' | ')})`);
await key('ArrowLeft');
results.ax.afterLeft = await radioAx();
check(results.ax.afterLeft.map((r) => String(r?.checked)).join(',') === 'false,true,false' && await ev('document.activeElement?.dataset.position') === 'balanced',
  'ArrowLeft checks and focuses Balanced');
await key('ArrowRight');
results.ax.afterRight = await radioAx();
check(results.ax.afterRight.map((r) => String(r?.checked)).join(',') === 'false,false,true', 'ArrowRight checks Thorough again');
await ev(`${MOUNT}('line', ${JSON.stringify(READ_ONLY_INPUT)}, null)`);
results.ax.readOnly = await axOf('#effort-proof .effort-line');
const roTitle = await ev('document.querySelector("#effort-proof .effort-line").getAttribute("title")');
check(['img', 'image'].includes(results.ax.readOnly?.role) && results.ax.readOnly.name === roTitle, `AX: the read-only line is an img named by its tooltip (${results.ax.readOnly?.name})`);
await ev('document.getElementById("effort-proof")?.remove(); 0');

// ---- one live mock run: wf_shape waits at the Start ask (care-1); Left, then "Start shaping"; the stored level.
const started = await (await post('/api/run', { projectDir: proj, prompt: 'Add card payments to checkout', workflowId: 'wf_shape', shape: { perspectives: ['product'] } })).json();
const runId = started.runId;
check(!!runId, `the live mock run started (${JSON.stringify(started).slice(0, 160)})`);
let pq = null;
for (let i = 0; i < 200 && runId; i += 1) {
  pq = runs.get(runId)?.pendingQuestion || null;
  if (pq?.id === 'care-1') break;
  if (pq && pq.kind === 'clarify') await post('/api/answer', { runId, id: pq.id, payload: { answers: [] } });
  await sleep(150);
}
check(pq?.id === 'care-1', `the run waits at the Start ask (${pq?.id || 'none'})`);
const pid = runs.get(runId)?.pipelineId;
if (pq?.id === 'care-1') {
  await open(`${base}/?r=live#running/${runId}`);
  await waitFor('!!document.querySelector(".care-start [role=radiogroup]")', 'the live Start card with the Effort line', 30000);
  const before = await ev('document.querySelector(".care-start [role=radio][aria-checked=true]")?.dataset.position');
  await ev('document.querySelector(".care-start [role=radio][aria-checked=true]").focus(); 0');
  await key('ArrowLeft');
  const after = await ev('document.querySelector(".care-start [role=radio][aria-checked=true]")?.dataset.position');
  await ev('document.querySelector(".care-start .care-go").click(); 0');
  let stored = null;
  for (let i = 0; i < 100 && !stored; i += 1) { stored = careOfPipeline(pid); if (!stored) await sleep(150); }
  results.live = { runId, pipelineId: pid, before, after, stored };
  const want = { lean: null, balanced: 'lean', thorough: 'balanced' }[before];
  check(after === want, `live: Left moves from ${before} to ${after}`);
  check(stored?.position === want, `live: "Start shaping" stores ${stored?.position} (chosenBy ${stored?.chosenBy})`);
  await post('/api/stop', { runId });
}
// ---- sized again after an edit: 'story-sizing' (an injected care-1 with a call in flight, `sizing: true`) at a 521px
// card, light and dark; then 'story-sized' from a live mock run started as a Shaper send is (a thread holding the
// shape-lead message and its proposed card, POST /api/run with askThreadId and askCardId), so Refiner reads the message
// into a story and the route finds the message again. A removal of one kept part is posted; the size frame
// "{rev}.1" follows; no still named: checked against the brief's wording.
const SIZED_MEASURE = `(() => {
  const why = document.querySelector('.care-start .care-why');
  const go = document.querySelector('.care-start .care-go');
  return { why: why?.textContent ?? null, role: why?.getAttribute('role') ?? null, live: why?.getAttribute('aria-live') ?? null,
    goDisabled: go ? go.disabled : null, goAriaDisabled: go ? go.getAttribute('aria-disabled') : null,
    head: document.querySelector('.care-start .care-story .plan-fold-text')?.textContent ?? null };
})()`;
const sizedShots = [];
await width(WIDE);
for (const theme of THEMES) {
  const name = `story-sizing-521-${theme}`;
  await ev(`${STORY_MOUNT}(${JSON.stringify(care({ facts: FIRST_FACTS, story: EDIT_STORY['story-removed-fill'], sizing: true }))}, 521)`);
  await setTheme(theme);
  await waitFor(`document.querySelector('#effort-proof .care-why')?.textContent === ${JSON.stringify(SIZING_AGAIN)}`, `${name}: "Sizing again…"`);
  const m = await ev(SIZED_MEASURE);
  const ax = await axOf('#effort-proof .care-why');
  results.measures.push({ state: 'story-sizing', theme, cardWidth: 521, ...m, ax });
  check(m.why === SIZING_AGAIN, `${name}: the sentence reads "${m.why}"`);
  check(m.role === 'status' && m.live === 'polite', `${name}: a polite live region (role ${m.role}, aria-live ${m.live})`);
  check(ax?.role === 'status' && ax.live === 'polite', `${name}: AX status, live ${ax?.live}, name "${ax?.name ?? ''}"`);
  check(m.goDisabled === false && m.goAriaDisabled === null, `${name}: Start shaping is enabled, no aria-disabled`);
  sizedShots.push([name, 'story-sizing', theme]);
  await shot(name);
}
await ev('document.getElementById("effort-proof")?.remove(); 0');

_setGuideCheckForTest({ pickModel: () => ({ model: 'claude-sonnet-5-5' }) });   // the mock answers each Refiner call
writeProjectSettings({ projectDir: proj }, { 'chat.sourceBranch': 'current' });   // a card that names no branch can start
const thread = createThread({ title: 'Weekly digest', createdBy: null });
appendMessage(thread.id, { role: 'user', text: `${INTENT_LEADS.shape}\n\n${shapeRoleLine('product')}\n\nSend each reviewer a digest of their open reviews`, blocks: [STORY_SWITCH_BLOCK] });
const askCardId = 'card_5c000001';
appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: askCardId, state: 'proposed',
  card: { projectDir: proj, brief: 'Send each reviewer a digest.', workflowId: 'wf_shape', guardrailsId: 'normal',
    shape: { perspectives: ['product'], lead: 'product' } } }] });
const sent = await (await post('/api/run', { prompt: 'Send each reviewer a digest.', projectDir: proj, workflowId: 'wf_shape',
  shape: { perspectives: ['product'], size: 'medium' }, askThreadId: thread.id, askCardId })).json();
const sizedRun = sent.runId;
check(!!sizedRun, `the sized run started from a chat card (${JSON.stringify(sent).slice(0, 160)})`);
let spq = null;
for (let i = 0; i < 200 && sizedRun; i += 1) {
  spq = runs.get(sizedRun)?.pendingQuestion || null;
  if (spq?.id === 'care-1') break;
  if (spq && spq.kind === 'clarify') await post('/api/answer', { runId: sizedRun, id: spq.id, payload: { answers: [] } });
  await sleep(150);
}
const story = spq?.care?.story || null;
check(!!story?.parts?.length, `the sized run's care-1 carries care.story with a kept part (${story ? story.parts.length : 'none'})`);
if (story?.parts?.length) {
  const spid = runs.get(sizedRun).pipelineId;
  await open(`${base}/?r=sized#running/${sizedRun}`);
  await waitFor('!!document.querySelector(".care-start .care-go") && !!document.querySelector(".care-start .care-why")?.textContent', 'the live first step with its sentence', 30000);
  await cdp('Page.bringToFront');
  await ev('document.querySelector(".care-start [role=radio][aria-checked=true]")?.focus(); 0');
  let tabs = 0;
  while (tabs < 30 && !(await ev('document.activeElement?.classList.contains("care-go") || false'))) { await key('Tab'); tabs += 1; }
  check(await ev('document.activeElement?.classList.contains("care-go") || false'), `Tab reaches Start shaping (${tabs} presses)`);
  const rev = story.revision;
  const gone = story.parts[0];
  const res = await post(`/api/shape/pipelines/${encodeURIComponent(spid)}/story`, { revision: rev, action: 'remove', id: gone.id });
  check(res.ok, `the removal of "${gone.label}" is applied (${res.status})`);
  const want = `${rev + 1}.1`;
  let frame = null;
  for (let i = 0; i < 100 && !frame; i += 1) {
    const q = runs.get(sizedRun)?.pendingQuestion;
    if (q?.version === want && q.care?.sizing !== true) frame = q; else await sleep(100);
  }
  check(!!frame, `the size frame ${want} with no sizing follows the removal within 10 s`);
  await waitFor(`(() => { const t = document.querySelector('.care-start .care-why')?.textContent || ''; return t && t !== ${JSON.stringify(SIZING_AGAIN)}
    && /· \\d+ open$/.test(document.querySelector('.care-start .care-story .plan-fold-text')?.textContent || ''); })()`, 'the new sentence on the repainted card', 15000);
  await sleep(300);
  check(await ev('document.activeElement?.classList.contains("care-go") || false'), 'after the repaints document.activeElement is .care-go');
  for (const theme of THEMES) {
    const name = `story-sized-${theme}`;
    await setTheme(theme);
    const m = await ev(SIZED_MEASURE);
    const ax = await axOf('.care-start .care-why');
    results.measures.push({ state: 'story-sized', theme, ...m, ax, frame: frame ? { version: frame.version, size: frame.care?.size } : null });
    check(/^This is a \w+ task, about \d+ story criteria\. Worca writes them down first, then builds in about \d+ runs?\.$/.test(m.why || ''),
      `${name}: the new sentence (${m.why})`);
    check(m.role === 'status' && ax?.live === 'polite', `${name}: a polite live region (AX live ${ax?.live})`);
    check(m.goDisabled === false && m.goAriaDisabled === null, `${name}: Start shaping is enabled, no aria-disabled`);
    sizedShots.push([name, 'story-sized', theme]);
    await shot(name);
  }
}
if (sizedRun) await post('/api/stop', { runId: sizedRun });

// ---- 'story-start-open-field': one press of Start shaping with a changed field open saves the change and starts.
// One live mock run per theme, started from a chat card like 'story-sized'. Its story's size is the mock read's size
// (mockCheck of the same message), so the re-size the change starts returns the size the card shows and cannot cost a
// second press. A pencil is clicked, the field's text replaced, the card shot, then Start clicked once: the run leaves
// care-1 with no .plan-err, and the stored changed part is by the person. Each shot beside E-start-story-edit.
const { mockCheck } = await imp('../src/core/prompt-check/grade.mjs');
const { storySourceOf, storyReceiptLine } = await imp('../src/shared/shape/story.mjs');
const { listMessages } = await imp('../src/core/ask/store.mjs');
const OPEN_FIELD_STILL = { 'story-start-open-field': 'E-start-story-edit' };   // the still of "story on the card"
const openFieldShots = [];
// Slice 13 (R-po-6): after the press, the real feature card's care log row reads the Effort line, then the counts.
const CARE_ROW = 'li[data-key="care"] .chat-rc-log-text';
const storyCardShots = [];
async function readCareRow(name, want) {
  const m = await ev(`(() => { const row = document.querySelector(${JSON.stringify(CARE_ROW)}); const card = row?.closest('.chat-rc');
    const rc = card?.querySelector('.chat-rc-receipt');
    const b = row?.getBoundingClientRect();
    return { text: row?.textContent || '', visible: !!row?.checkVisibility(), top: b ? Math.round(b.top) : null, receiptHidden: !rc || rc.hidden || !rc.checkVisibility(), imgs: card ? card.querySelectorAll('img').length : -1 }; })()`);
  const { result } = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(CARE_ROW)})` });
  // A span has no accessible name of its own: the tree reads its text as StaticText nodes.
  const ax = result.objectId ? (await cdp('Accessibility.queryAXTree', { objectId: result.objectId, role: 'StaticText' })).nodes : [];
  const axText = ax.map((n) => n.name?.value || '').filter(Boolean).join(' ');
  check(m.text.startsWith('Effort: ') && m.text.endsWith(want), `${name}: the care log row reads the Effort line, then the counts (${m.text})`);
  check(m.visible, `${name}: the care log row is visible on the card (top ${m.top})`);
  check(m.receiptHidden, `${name}: the step receipt .chat-rc-receipt stays hidden`);
  check(axText.endsWith(want), `${name}: the accessibility tree names the row with the counts (${axText})`);
  check(m.imgs === 0, `${name}: the card holds no img element (${m.imgs})`);
  return { ...m, ax: axText };
}
for (const theme of THEMES) {
  const name = `story-start-open-field-${theme}`;
  const t = createThread({ title: 'Weekly digest', createdBy: null });
  appendMessage(t.id, { role: 'user', text: `${INTENT_LEADS.shape}\n\n${shapeRoleLine('product')}\n\nSend each reviewer a digest of their open reviews`, blocks: [STORY_SWITCH_BLOCK] });
  const cardId = `card_5c00010${theme === 'light' ? 1 : 2}`;
  appendMessage(t.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: 'proposed',
    card: { projectDir: proj, brief: 'Send each reviewer a digest.', workflowId: 'wf_shape', guardrailsId: 'normal',
      shape: { perspectives: ['product'], lead: 'product' } } }] });
  const started = await (await post('/api/run', { prompt: 'Send each reviewer a digest.', projectDir: proj, workflowId: 'wf_shape',
    shape: { perspectives: ['product'], size: 'medium' }, askThreadId: t.id, askCardId: cardId })).json();
  const runId = started.runId;
  check(!!runId, `${name}: the run started from a chat card`);
  let q = null;
  for (let i = 0; i < 200 && runId; i += 1) {
    q = runs.get(runId)?.pendingQuestion || null;
    if (q?.id === 'care-1') break;
    if (q && q.kind === 'clarify') await post('/api/answer', { runId, id: q.id, payload: { answers: [] } });
    await sleep(150);
  }
  const st = q?.care?.story || null;
  check(!!st?.parts?.length, `${name}: care-1 carries a story with a kept part`);
  if (!st?.parts?.length) { if (runId) await post('/api/stop', { runId }); continue; }
  const source = storySourceOf(listMessages(t.id), cardId);
  const mockSize = mockCheck(source?.text, st.register).size;
  check(st.size === mockSize, `${name}: the story's size before the edit (${st.size}) is the mock read's size (${mockSize})`);
  await width(WIDE);
  // The thread's own feature card answers Start, so the same tab shows its care log row after the press.
  await open(`${base}/?r=open-${theme}#chat/${t.id}`);
  await waitFor('!!document.querySelector(".care-start .care-go") && !!document.querySelector(".care-start .care-story .rd-kv-row[data-fact] button")',
    `${name}: the live first step with its Story`, 30000);
  await cdp('Page.bringToFront');
  await setTheme(theme);
  const part = st.parts[0];
  const typed = 'Only the reviewers on the finance team';
  await ev(`document.querySelector('.care-start .care-story .rd-kv-row[data-fact="${part.id}"] button')?.click(); 0`);
  await waitFor('document.activeElement?.classList.contains("care-story-input") || false', `${name}: the field is open and focused`);
  await cdp('Input.insertText', { text: typed });
  check(await ev(`document.querySelector('.care-start .care-story-input')?.value === ${JSON.stringify(typed)}`), `${name}: the field holds the change`);
  openFieldShots.push([name, theme]);
  await shot(name);
  await ev('document.querySelector(".care-start .care-go")?.click(); 0');
  let left = false;
  for (let i = 0; i < 100 && !left; i += 1) {
    if (runs.get(runId)?.pendingQuestion?.id !== 'care-1') left = true; else await sleep(100);
  }
  check(left, `${name}: one press of Start shaping leaves care-1 within 10 s`);
  const errs = await ev('[...document.querySelectorAll(".plan-err")].map((e) => e.textContent).filter(Boolean)');
  check(errs.length === 0, `${name}: no .plan-err shows (${errs.join(' | ')})`);
  const stored = runs.get(runId)?.orch?._shapeRec?.story || null;
  const changed = stored?.parts?.find((p) => p.id === part.id) || null;
  check(changed?.by === 'person' && changed.text === typed, `${name}: the stored "${part.id}" part is by the person (${changed?.by})`);
  results.measures.push({ state: 'story-start-open-field', theme, left, errs, revision: stored?.revision ?? null, by: changed?.by ?? null });
  const line = storyReceiptLine(stored);
  check(!!line, `${name}: the saved story has counts (${line})`);
  if (line) {
    const want = ` · ${line}`;
    const ends = `(() => { const t = document.querySelector(${JSON.stringify(CARE_ROW)})?.textContent || ''; return t.startsWith('Effort: ') && t.endsWith(${JSON.stringify(want)}); })()`;
    // First the same tab, with no navigation or reload: the card re-reads once the Care is saved.
    await waitFor(ends, `${name}: the same tab's care log row shows the counts within 10 s`, 10000);
    const sameTab = await readCareRow(`${name} same tab`, want);
    // The shot, in the same tab: the welcome dialog of a fresh HOME skipped, the care row in view (after a load the
    // thread keeps its newest message in view).
    await ev(`[...document.querySelectorAll('#welcome-modal button')].find((b) => b.textContent.trim() === 'Skip')?.click(); 0`);
    await ev(`document.querySelector(${JSON.stringify(CARE_ROW)})?.scrollIntoView({ block: 'center' }); 0`);
    await sleep(300);
    storyCardShots.push([`story-card-log-${theme}`, theme]);
    await shot(`story-card-log-${theme}`);
    // Then a fresh load of the thread, at a distinct URL (a same-URL navigate never fires load).
    await open(`${base}/?r=log-${theme}#chat/${t.id}`);
    await setTheme(theme);
    await waitFor(ends, `${name}: the care log row after a load`, 30000);
    const loaded = await readCareRow(`${name} after a load`, want);
    results.measures.push({ state: 'story-card-log', theme, want: line, sameTab, loaded });
  }
  await post('/api/stop', { runId });
}

// ---- the story at Start ('story-receipt', 'story-decisions'): the receipt's counts (the real stepReceipt in the chat
// card's `details.chat-rc-receipt`) and the Decisions tab's Story row (the real paintFeatureDecisions) with its Show
// opened, each read by the accessibility tree in order. No still is named: checked against the brief's wording.
const { storyRecordDetail } = await imp('../src/shared/shape/story.mjs');
const HANDED = { revision: 3, size: 'large', register: 'technical',
  parts: [{ id: 'who', text: STORY_TEXTS.who, by: 'refiner' }, { id: 'what', text: STORY_TEXTS.what, by: 'refiner' },
    { id: 'trigger', text: '<img src=x onerror=alert(1)>', by: 'person' }],
  removed: [{ id: 'done', by: 'person' }] };
const HANDED_LINE = 'Story: 3 parts, 1 changed by you, 1 open';
const HANDED_DETAIL = storyRecordDetail(HANDED);
const HANDED_CELLS = [['story-receipt', WIDE, 'light'], ['story-receipt', WIDE, 'dark'], ['story-receipt', NARROW, 'light'],
  ['story-decisions', WIDE, 'light'], ['story-decisions', WIDE, 'dark'], ['story-decisions', NARROW, 'light']];
const HANDED_MOUNT = `(async (state, story, feature) => {
  document.getElementById('effort-proof')?.remove();
  const host = document.createElement('div');
  host.id = 'effort-proof';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:auto;background:var(--bg);padding:24px 12px;';
  const wrap = document.createElement('div');
  wrap.style.cssText = 'max-width:640px;margin:0 auto;';
  host.appendChild(wrap); document.body.appendChild(host);
  if (state === 'story-receipt') {
    const { stepReceipt } = await import('/shape/step-receipt.mjs');
    const pq = { id: 'care-1', kind: 'care', care: { pick: { position: 'thorough', reason: 'r' }, story } };
    const sec = document.createElement('section'); sec.className = 'chat-rc-q'; sec.setAttribute('aria-label', 'Question');
    const receipt = document.createElement('details'); receipt.className = 'chat-rc-receipt';
    const sum = document.createElement('summary'); sum.textContent = stepReceipt(pq, { care: { position: 'thorough' } }) || '';
    receipt.appendChild(sum); sec.appendChild(receipt); wrap.appendChild(sec);
  } else {
    const { paintFeatureDecisions } = await import('/shape/feature-view.mjs');
    const tab = document.createElement('div'); wrap.appendChild(tab);
    paintFeatureDecisions(document, tab, feature);
    tab.querySelector('[data-fact="story"] .chat-rc-log-show')?.click();
  }
  document.activeElement?.blur?.();
  return true;
})`;
const HANDED_MEASURE = `(() => {
  const host = document.getElementById('effort-proof');
  const receipt = host.querySelector('.chat-rc-receipt summary')?.textContent ?? null;
  const row = host.querySelector('[data-fact="story"]');
  const labels = [...host.querySelectorAll('.plan-check-label')].map((x) => x.textContent);
  const detail = row ? [...row.querySelectorAll('.chat-rc-log-detail li')].map((li) => li.textContent) : [];
  return { receipt, labels, detail, imgs: host.querySelectorAll('img').length, text: host.textContent,
    hostScrollWidth: host.scrollWidth, hostClientWidth: host.clientWidth };
})()`;
const handedFeature = { log: [], ship: { smallRuns: { care: { line: "Effort: Thorough · Worca's pick" },
  story: { line: storyReceiptLine(HANDED), detail: HANDED_DETAIL } } } };
const handedShots = [];
for (const [state, w, theme] of HANDED_CELLS) {
  const name = `${state}-${w}-${theme}`;
  await width(w);
  await ev(`${HANDED_MOUNT}(${JSON.stringify(state)}, ${JSON.stringify(HANDED)}, ${JSON.stringify(handedFeature)})`);
  await setTheme(theme);
  await sleep(120);
  const m = await ev(HANDED_MEASURE);
  results.measures.push({ state, theme, width: w, ...m, text: undefined });
  check(m.imgs === 0, `${name}: 0 img elements`);
  check(m.hostScrollWidth === m.hostClientWidth, `${name}: no sideways scroll`);
  if (state === 'story-receipt') {
    check(m.receipt === `Effort: Thorough · Worca's pick · ${HANDED_LINE}`, `${name}: the receipt reads the Effort line, then "${HANDED_LINE}" (${m.receipt})`);
    check(!/onerror|<img/.test(m.text), `${name}: counts only, no part's text`);
    const ax = await axOf('#effort-proof .chat-rc-receipt summary');
    results.ax[name] = ax;
    check((ax?.name || '').endsWith(HANDED_LINE), `${name}: a screen reader reads the receipt with the story's counts (${ax?.name})`);
  } else {
    check(m.labels[0]?.startsWith('Effort: ') && m.labels[1] === HANDED_LINE, `${name}: the Story row follows Effort (${m.labels.slice(0, 2).join(' | ')})`);
    check(JSON.stringify(m.detail) === JSON.stringify(HANDED_DETAIL), `${name}: Show lists each part with by Refiner or by you, then the open point`);
    check(m.text.includes('<img src=x onerror=alert(1)>'), `${name}: the markup shows as characters`);
    // What a screen reader reads, in tree order: the page's text nodes, from the accessibility tree.
    const { nodes } = await cdp('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const read = [];
    const walk = (n) => {
      if (!n) return;
      if (n.role?.value === 'StaticText' && !n.ignored) read.push(n.name?.value || '');
      for (const c of n.childIds || []) walk(byId.get(c));
    };
    walk(nodes.find((n) => !n.parentId));
    const want = [handedFeature.ship.smallRuns.care.line, HANDED_LINE, ...HANDED_DETAIL];
    const at = want.map((t) => read.indexOf(t));
    results.ax[name] = { at };
    check(at.every((i, k) => i >= 0 && (k === 0 || i > at[k - 1])) && HANDED_DETAIL.some((d) => d.endsWith('by Refiner'))
      && HANDED_DETAIL.some((d) => d.endsWith('by you')),
    `${name}: read in order: Effort, the Story line, then each part with its author in words`);
  }
  handedShots.push([name, state, w, theme]);
  await shot(name);
}

check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each start shot beside its still.
const KNOWN = [
  ['The Then line under the card and the card\'s "…" menu are not drawn (item D, slice s9).', 'outside A–H, today\'s app'],
  ['The fixture card holds the proof\'s sample facts, not the mock\'s email feature.', 'outside A–H, today\'s app'],
  ['The Effort line itself: "Lean", the three-stretch track, "Thorough", the upper arrow and label, the lower arrow and task word, the reason in the tooltip.', 'in A–H, matches'],
];
const md = ['# Effort line proof', '', `Verdict: ${failed ? `FAIL (${failed})` : 'pass'} · ${new Date().toISOString()}`, '',
  '| State | Theme | App shot | Still |', '|---|---|---|---|',
  ...THEMES.flatMap((t) => START_STATES.map(([s]) => `| ${s} | ${t} | effort-start-${s}-${t}.png | ${STILLS ? `${STILLS}/` : ''}B-effort-start-${s}-${t}.png${s === 'narrow' ? ' (390px still; the shot is 360px)' : ''} |`)),
  ...THEMES.flatMap((t) => READ_ONLY.map(([s]) => `| ${s} | ${t} | effort-${s}-${t}.png | (no still: the read-only line is placed in s4) |`)),
  '', '## Story on the card', '', 'Only the Story section is compared: the rest of the step\'s order is a later step\'s.', '',
  '| Shot | Theme | Card clientWidth | Still |', '|---|---|---|---|',
  ...storyShots.map(([n, t, w]) => `| effort-${n}.png | ${t} | ${w} | ${STILLS ? `${STILLS}/` : ''}${n.endsWith('-folded')
    ? `wave6-start-card-light-touch-narrow-folded-dark.png` : w <= 520 ? `D-start-first-step-story-420-${t}.png, wave6-start-card-light-touch-narrow-dark.png`
      : `D-start-first-step-story-${t}.png, wave6-start-card-light-touch-${t}.png`} |`),
  '', `Card head: effort-story-card-head-{light,dark}.png. ${sameScreen
    ? 'Open point for the owner: the card detail "Check the story and start" and the step title "Your turn: check the story and start" show on one screen (one fact twice).'
    : 'The card detail and the step title do not both show on one screen.'}`,
  '', '## The first step', '',
  '| Shot | Card clientWidth | Theme | Still |', '|---|---|---|---|',
  ...firstShots.map(([n, state, w, t]) => `| effort-${n}.png | ${w} | ${t} | ${FIRST_STILL[state] ? `${STILLS ? `${STILLS}/` : ''}${FIRST_STILL[state]}` : '(no still)'} |`),
  '', '## An edited Story', '',
  '| Shot | Card clientWidth | Theme | Still |', '|---|---|---|---|',
  ...editShots.map(([n, state, w, t]) => `| effort-${n}.png | ${w} | ${t} | ${STILLS ? `${STILLS}/` : ''}${EDIT_STILL[state]}-${w <= 520 ? '420-light' : t}.png |`),
  '', '## Sized again', '', 'no still named: checked against the brief\'s wording.', '',
  '| Shot | State | Theme |', '|---|---|---|',
  ...sizedShots.map(([n, state, t]) => `| effort-${n}.png | ${state} | ${t} |`),
  '', '## Start with a changed field open', '', 'Shot with the field open, just before the one press.', '',
  '| Shot | Theme | Still |', '|---|---|---|',
  ...openFieldShots.map(([n, t]) => `| effort-${n}.png | ${t} | ${STILLS ? `${STILLS}/` : ''}${OPEN_FIELD_STILL['story-start-open-field']}-${t}.png |`),
  '', '## The story on the feature card', '', 'The care log row after the one press, in the same tab and after a load.', '',
  '| Shot | Theme | Still |', '|---|---|---|',
  ...storyCardShots.map(([n, t]) => `| effort-${n}.png | ${t} | ${STILLS ? `${STILLS}/` : ''}${OPEN_FIELD_STILL['story-start-open-field']}-${t}.png |`),
  '', '## The story at Start', '', 'no still named: checked against the brief\'s wording.', '',
  '| Shot | State | Width | Theme |', '|---|---|---|---|',
  ...handedShots.map(([n, state, w, t]) => `| effort-${n}.png | ${state} | ${w} | ${t} |`),
  '', 'The sentence and the Effort line\'s upper label, side by side (both state the runs at the picked Effort):', '',
  '| Shot | Sentence | Upper label |', '|---|---|---|',
  ...firstShots.filter(([, state]) => state !== 'flag-off').map(([n, , , , m]) => `| ${n} | ${m.why} | ${m.upper} |`),
  '', '## Differences', '', ...KNOWN.map(([d, mark]) => `- ${d} (${mark})`), '',
  '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'effort-line-proof.md'), md.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(`${failed ? `FAIL ${failed}` : 'PASS'} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
