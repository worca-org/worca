#!/usr/bin/env node
// tools/verify-story-read-cdp.mjs — headless-Chrome proof of "While Refiner reads" (flag shaperSmallRuns) on the mock
// engine. The server runs in process (ui/server.mjs) with a Refiner runner installed through _setGuideCheckForTest and
// switched by a file in the sandbox: 'hold' (the read stays in flight) or 'throw' (the read fails).
// 1. 'reading': a chat thread holds a sent message and its Shaper card; POST /api/run (wf_shape, askThreadId/askCardId)
//    starts the planning run, whose read is held. The feature's chat card says "Worca is working" with the detail and
//    one quiet Skip: shot at 1280px light and dark and at 420px light, beside C-start-refiner-reads-*.
// 2. 'skipped': Tab reaches Skip, its AX name is read, a press (POST …/story/skip) opens the first step with no Story and
//    no line: shot beside D-start-no-story-*.
// 3. 'not-ready': a second run with the failing runner opens the first step with the line "Story not ready · continue
//    from your message." in a polite live region (role status, aria-live polite): shot at 1280px light and dark and at
//    420px light, beside C-start-story-not-ready-*.
// Writes the PNGs, story-read-measure.json and story-read-proof.md to SHOTS_DIR; a still not found in STILLS_DIR is
// named in the md and the verdict is then "incomplete".
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4957 SHOTS_DIR=… STILLS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-story-read-cdp.mjs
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
const WIDE = 1280;
const NARROW = 420;
// [theme, width, still suffix]: light and dark at 1280px, light at 420px.
const GRID = [['light', WIDE, 'light'], ['dark', WIDE, 'dark'], ['light', NARROW, '420-light']];
const STILLS = process.env.STILLS_DIR || '';
const STORY_NOT_READY = 'Story not ready · continue from your message.';
const READING_DETAIL = 'Refiner reads your message · Worca sizes the feature';
const T0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}\n`);

let chrome = null; let srv = null; let home = null; let proj = null; let profile = null; let failed = 0;
const results = { startedAt: new Date(T0).toISOString(), verdict: null, shots: [], ax: {}, states: {}, checks: [], missingStills: [] };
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
home = await mkdtemp(path.join(tmpdir(), 'worca-story-read-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-story-read-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'story-read-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-story-read-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# story read proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs } = await imp('../ui/server.mjs');
const { addProject } = await imp('../src/core/projects.mjs');
const { writeProjectSettings } = await imp('../src/core/settings-cascade.mjs');
const { createThread, appendMessage } = await imp('../src/core/ask/store.mjs');
const { STORY_SWITCH_BLOCK } = await imp('../src/shared/shape/story.mjs');   // the seeds stand in for a send with the switch on
const { INTENT_LEADS, shapeRoleLine } = await imp('../src/shared/intent-leads.mjs');
const { _setGuideCheckForTest } = await imp('../src/core/prompt-check/grade.mjs');
const { _setStoryReadForTest } = await imp('../src/core/shape/story-read.mjs');
srv = server;

// ---- the launcher's runner: 'hold' never answers (the read stays in flight until Skip), 'throw' fails the call.
const MODE_FILE = path.join(home, 'refiner-mode');
const mode = () => { try { return readFileSync(MODE_FILE, 'utf8').trim(); } catch { return 'hold'; } };
const setMode = (m) => writeFileSync(MODE_FILE, m);
let calls = 0;
_setGuideCheckForTest({
  pickModel: () => ({ model: 'claude-sonnet-5-5' }),
  run: async () => { calls += 1; if (mode() === 'throw') throw new Error('refiner failed (proof)'); return new Promise(() => {}); },
});
_setStoryReadForTest({ timeoutMs: 20 * 60 * 1000 });   // the held read outlasts the shots; the failing one ends at once

await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
try { await addProject({ name: 'Proof', path: proj }); } catch { /* already onboarded */ }
writeProjectSettings({ projectDir: proj }, { 'chat.sourceBranch': 'current' });   // a card that names no branch can start
log(`server ${base}`);

let cards = 0;
/** A thread holding the sent message and the Shaper card proposed for it. */
function seedCard() {
  const thread = createThread({ title: 'Weekly digest', createdBy: null });
  appendMessage(thread.id, { role: 'user', text: `${INTENT_LEADS.shape}\n\n${shapeRoleLine('product')}\n\nSend each reviewer a digest of their open reviews`, blocks: [STORY_SWITCH_BLOCK] });
  const id = `card_5b${String(++cards).padStart(6, '0')}`;
  appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id, state: 'proposed',
    card: { projectDir: proj, brief: 'Send each reviewer a digest.', workflowId: 'wf_shape', guardrailsId: 'normal',
      shape: { perspectives: ['product'], lead: 'product' } } }] });
  return { askThreadId: thread.id, askCardId: id };
}
async function startRun() {
  const link = seedCard();
  const res = await post('/api/run', { prompt: 'Send each reviewer a digest.', projectDir: proj, workflowId: 'wf_shape',
    shape: { perspectives: ['product'] }, ...link });
  const out = await res.json().catch(() => ({}));
  check(res.ok && out.runId, `POST /api/run started a run (${res.status})`);
  return { ...link, runId: out.runId };
}

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-story-read-profile-'));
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
async function until(pred, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(100); }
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
async function key(k) {
  // Enter activates a button only with its text on the keyDown.
  for (const type of ['keyDown', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Tab: 9, Enter: 13 }[k] || 0,
      ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
  }
  await sleep(80);
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `story-read-${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(path.basename(file));
  return file;
}
async function axOf(selector) {
  const { result } = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  if (!result.objectId) return null;
  const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  const n = nodes[0];
  return { role: n.role?.value, name: n.name?.value, description: n.description?.value ?? null };
}
/** Skips the welcome sheet a fresh HOME opens. */
async function skipWelcome() {
  await ev(`(() => { const b = [...document.querySelectorAll('#welcome-modal button')].find((x) => /skip/i.test(x.textContent) && x.offsetParent); if (b) b.click(); return true; })()`);
  await sleep(200);
}
const CARD = '.chat-rc';
/** The chat card's state line, its Skip, and the first step's Story section or line. */
const READ = `(() => {
  const card = document.querySelector(${JSON.stringify(CARD)});
  if (!card) return null;
  const skip = [...card.querySelectorAll('button.chat-rc-skip-read')].filter((b) => b.offsetParent);
  const line = card.querySelector('.care-story-missing');
  return { word: card.querySelector('.chat-rc-status .run-status-word')?.textContent ?? null,
    detail: card.querySelector('.chat-rc-status .run-status-detail')?.textContent ?? null,
    skips: skip.length, skipTitle: skip[0]?.title ?? null, skipClass: skip[0]?.className ?? null,
    start: !!card.querySelector('.care-start'), fold: !!card.querySelector('.care-start .care-story'),
    line: line ? { text: line.textContent, role: line.getAttribute('role'), live: line.getAttribute('aria-live') } : null,
    scrollWidth: document.scrollingElement.scrollWidth, clientWidth: document.scrollingElement.clientWidth };
})()`;
/** Shoots the grid (themes and widths) of one state, each paired with its still. */
const pairs = [];
async function shootGrid(state, still) {
  for (const [theme, w, suffix] of GRID) {
    await width(w);
    await setTheme(theme);
    await ev(`document.querySelector(${JSON.stringify(CARD)})?.scrollIntoView({ block: 'center' }); 0`);
    await sleep(250);
    const m = await ev(READ);
    check(m && m.scrollWidth === m.clientWidth, `${state} ${theme} ${w}px: no sideways scroll`);
    const name = `${state}-${w}-${theme}`;
    await shot(name);
    pairs.push([state, theme, w, `story-read-${name}.png`, `${still}-${suffix}.png`]);
  }
  await width(WIDE);
  await setTheme('light');
}

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('DOM.enable'); await cdp('Accessibility.enable');
await width(WIDE);

// ---- 1. 'reading': the held read.
setMode('hold');
const first = await startRun();
await until(() => runs.get(first.runId)?.orch?.state?.shaping?.storyReading === true, 'the run marked as reading', 30000);
await open(`${base}/?proof=story-read#chat/${first.askThreadId}`);
await skipWelcome();
check(/\bshaperSmallRuns\b/.test(await ev('document.documentElement.dataset.flags || ""')), 'the page has shaperSmallRuns on');
await waitFor(`!!document.querySelector('${CARD} button.chat-rc-skip-read')`, 'the chat card with Skip', 30000);
const reading = await ev(READ);
results.states['reading'] = reading;
check(reading?.word === 'Worca is working', `reading: the word "Worca is working" (${reading?.word})`);
check(reading?.detail === READING_DETAIL, `reading: the detail "${READING_DETAIL}" (${reading?.detail})`);
check(reading?.skips === 1 && /\bbtn-quiet\b/.test(reading.skipClass || ''), 'reading: one quiet Skip');
check(reading?.skipTitle === 'Continue from your message alone, this once', `reading: Skip's tooltip (${reading?.skipTitle})`);
await shootGrid('reading', 'C-start-refiner-reads');

// ---- 2. 'skipped': Tab to Skip, read its AX name, press it (POST …/story/skip).
// Tab from the state line's start: a focusable mark (tabindex -1, out of the Tab order) at the head of the line.
await ev(`(() => { const st = document.querySelector('${CARD} .chat-rc-status'); const m = document.createElement('span');
  m.id = 'tab-from'; m.tabIndex = -1; st.prepend(m); m.focus(); return document.activeElement === m; })()`);
let tabs = 0;
const focusTrail = [];
while (tabs < 20 && !(await ev('document.activeElement?.classList.contains("chat-rc-skip-read") || false'))) {
  await key('Tab'); tabs += 1;
  focusTrail.push(await ev('(() => { const a = document.activeElement; return a ? `${a.tagName}.${a.className}` : null; })()'));
}
results.ax.focusTrail = focusTrail;
check(await ev('document.activeElement?.classList.contains("chat-rc-skip-read") || false'), `Tab reaches Skip (${tabs} presses)`);
results.ax.skip = await axOf(`${CARD} button.chat-rc-skip-read`);
check(results.ax.skip?.role === 'button' && results.ax.skip.name === 'Skip', `AX: Skip is a button named "Skip" (${JSON.stringify(results.ax.skip)})`);
await key('Enter');
await ev(`document.getElementById('tab-from')?.remove(); 0`);
await waitFor(`!!document.querySelector('${CARD} .care-start')`, 'the first step after Skip', 20000);
await sleep(400);
const skipped = await ev(READ);
results.ax.focusAfterSkip = await ev('(() => { const a = document.activeElement; return a ? `${a.tagName}.${a.className}` : null; })()');
results.states['skipped'] = { ...skipped, stored: runs.get(first.runId)?.orch?._shapeRec?.storyRead ?? null };
check(skipped?.skips === 0, 'skipped: the Skip is gone');
check(skipped?.start && !skipped.fold && !skipped.line, 'skipped: the first step opens with no Story and no line');
check(calls === 1, `skipped: one Refiner call (${calls})`);
check(await ev('document.activeElement?.classList.contains("care-go") || document.activeElement?.classList.contains("stopa-main") || false'),
  'skipped: the focus moves to the step\'s main control');
await shootGrid('skipped', 'D-start-no-story');
await post('/api/stop', { runId: first.runId });

// ---- 3. 'not-ready': the failing runner.
setMode('throw');
const second = await startRun();
await until(() => runs.get(second.runId)?.pendingQuestion?.kind === 'care', 'the first step after the failed read', 30000);
// A screen reader announces a live region's changes, not the text it was inserted with. Observe from document start
// (open() waits for load, after the card is drawn): each "Story not ready" line keeps its own text sequence.
const OBSERVE = `(() => {
  window.__notReady = [];
  const seen = new WeakMap();
  const track = (n) => {
    if (seen.has(n)) return;
    const seq = [n.textContent];
    seen.set(n, seq);
    window.__notReady.push({ el: n, seq });
  };
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches('.care-story-missing')) track(n);
      n.querySelectorAll('.care-story-missing').forEach(track);
    }
    for (const { el, seq } of window.__notReady) if (el.textContent !== seq.at(-1)) seq.push(el.textContent);
  }).observe(document, { childList: true, subtree: true, characterData: true });
})()`;
const { identifier: observeId } = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVE });
await open(`${base}/?proof=story-read-2#chat/${second.askThreadId}`);
await skipWelcome();
await waitFor(`document.querySelector('${CARD} .care-story-missing')?.textContent === ${JSON.stringify(STORY_NOT_READY)}`,
  'the "Story not ready" line, written', 30000);
const notReady = await ev(READ);
const notReadySeq = await ev(`(() => { const el = document.querySelector('${CARD} .care-story-missing');
  return (window.__notReady || []).find((x) => x.el === el)?.seq || null; })()`);
results.states['not-ready-seq'] = notReadySeq;
await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: observeId });
check(notReadySeq?.[0] === '' && notReadySeq.at(-1) === STORY_NOT_READY,
  `not-ready: the live region is connected empty, then written, so it is announced (${JSON.stringify(notReadySeq)})`);
results.states['not-ready'] = notReady;
check(notReady?.line?.text === STORY_NOT_READY, `not-ready: the line reads "${STORY_NOT_READY}" (${notReady?.line?.text})`);
check(notReady?.line?.role === 'status' && notReady.line.live === 'polite', 'not-ready: the line is a polite live region (role status, aria-live polite)');
check(!notReady?.fold, 'not-ready: no Story fold');
results.ax.line = await axOf(`${CARD} .care-story-missing`);
check(results.ax.line?.role === 'status', `AX: the line is a status (${JSON.stringify(results.ax.line)})`);
await shootGrid('not-ready', 'C-start-story-not-ready');
await post('/api/stop', { runId: second.runId });
check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each shot beside its still. A still not found makes the verdict incomplete.
const stillPath = (s) => (STILLS ? path.join(STILLS, s) : s);
for (const [, , , , still] of pairs) if (!STILLS || !existsSync(stillPath(still))) results.missingStills.push(still);
const verdict = failed ? 'fail' : results.missingStills.length ? 'incomplete' : 'pass';
const md = ['# While Refiner reads proof', '', `Verdict: ${verdict}${failed ? ` (${failed} failed)` : ''} · ${new Date().toISOString()}`, '',
  '| State | Theme | Width | App shot | Still |', '|---|---|---|---|---|',
  ...pairs.map(([s, t, w, shotName, still]) => `| ${s} | ${t} | ${w} | ${shotName} | ${stillPath(still)} |`),
  '', ...(results.missingStills.length ? ['## Stills not found', '', ...results.missingStills.map((s) => `- ${stillPath(s)}`), ''] : []),
  '## Differences', '',
  '- The sample thread is the proof\'s own message, not the mock\'s email feature (outside A to I, today\'s app).',
  '- The skipped step is shot beside D-start-no-story; the step\'s new order is a later step\'s (outside this slice).', '',
  '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'story-read-proof.md'), md.join('\n'));
writeLog(verdict);
log(`${verdict.toUpperCase()} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
