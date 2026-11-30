#!/usr/bin/env node
// tools/verify-ship-card-cdp.mjs — headless-Chrome proof of the small-runs Ship card on one row grid (R-ux-3, R-ux-5,
// R-ux-6, R-qa-4) on the mock engine with shaperSmallRuns on, at Expert. Seeded marked features (createSliceFeature, the
// seed block of tools/verify-overview-card-cdp.mjs and the shipFeature notes of tools/verify-small-runs-cards-cdp.mjs):
// `ship` (all runs done, 2 confirmed requirements of two roles waiting, 1 long Verifier note), `marking` (the same, for
// the Met / Not met cell, so `ship` stays unanswered), `ready` (nothing to mark, nothing to answer), `roles` (run 4 asks a
// plan question: the open stop and the stop list) and the chat cards of `roles` and `ship`.
// Ship cells, light and dark at 1280px, each beside its F-ship still: to-mark, to-mark-product (the Product lead, set over
// PUT /api/answerer, plain wording), not-met-reason (mark one Met, pick Not met, type a reason), checked-open (the fold
// opened) and narrow (390px). Measures: Create off with aria-disabled, in the Tab order, its aria-description
// "Blocked: …"; after Met the focus stays in the row; the 520px and 560px cards (the host's inline width, the card's
// clientWidth read back) put the control cell under the text, then in the row, in technical and plain wording.
// The 360px R-ux-5 sweep, light and dark: every part built in slices 2 to 12 inside its card and the page never scrolling
// sideways, one row per part in narrow-sweep.md, ending with the Known gap line.
// Run 13, the Requirements tab on the same grid, light and dark, each beside its F-requirements-tab still: reqs-ship
// (`ship`), reqs-building (`roles`, runs in flight), reqs-narrow (360px, technical, its waiting rows) and reqs-plain (the
// Product lead). Measures: each fold head's icon named by the visible role name, no letter box, an all-met fold shut and
// reading "{n} · {n} met · 0 open", no id column in plain, the notes (the run link then its word; a waiting row's words
// with no role) and, at 360px, nothing past the panel or the fold. Slice 15, the Verifier notes answered Accept as it is,
// Fix before shipping or Follow up later: notes-unanswered (two notes, none answered) and notes-all-accepted (both accepted), light and dark at 1280px and
// 360px, each beside its H-notes still; slice 16 adds notes-one-fix-now (the main "Add 1 fix run, then check again", its
// Then line "1 fix run starts and the Verifier checks again.") and notes-fix-run-added ("fix run added", no Change, the
// count line "1 fix run added"), with a keyboard walk that posts the add once. Slice 17 adds notes-two-later-ready (the count line
// "2 follow-ups"), notes-dialog-follow-ups (the Create PR dialog's Follow-ups row) and notes-shipped (the shipped card's
// Verifier notes with their result words). Then a keyboard walk: Tab to Accept as it is, the group's name and each button's
// aria-description, ArrowRight, Enter, the pick pressed with the focus kept on it. The J cells, each beside the
// wave6-verifier-notes still: notes-accept-all (the sentence, "Accept all 3", every note accepted), notes-narrow-keyboard
// (360px: every option 28px with nothing cut, stacked under the text, ArrowDown and a focused option's shot),
// notes-pressed-hover (the pressed ring and a real hover's --hover-on-field) and notes-long-short (a long note clamped to
// two lines with Show, then Hide; a short one with no Show). Writes the PNGs, ship-card-measure.json,
// narrow-sweep.md and ship-card-proof.md to SHOTS_DIR.
// NOT part of `npm test`: it needs Chrome. It writes the verdict "incomplete" first and stops with "timeout" after 30
// minutes. Run: H=$(mktemp -d "$TMPDIR/x.XXXXXX"); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4963 SHOTS_DIR=… STILLS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-ship-card-cdp.mjs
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
const PHONE = 390;        // the narrow Ship shot, as the F-ship-narrow still
const NARROW = 360;       // the R-ux-5 sweep
const CARD_NARROW = 520;  // the control cell under the text at or below this card width
const CARD_WIDE = 560;    // and in the row above it
const TILE_CARD = 420;    // the Overview card at which the tile labels sit above their values
const STILLS = process.env.STILLS_DIR || '';
const T0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}\n`);

let chrome = null; let srv = null; let home = null; let proj = null; let profile = null; let failed = 0;
const results = { startedAt: new Date(T0).toISOString(), verdict: null, shots: [], measures: [], sweep: [], checks: [] };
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
const check = (ok, what) => { results.checks.push({ ok: !!ok, what }); if (ok) log(`ok   ${what}`); else { failed += 1; log(`FAIL ${what}`); } return !!ok; };

// ---- a sandboxed HOME and WORCA_HOME, the mock engine, the flag on, the server in process on VERIFY_PORT (else a free
// port: never the inherited one, which is the host app's).
home = await mkdtemp(path.join(tmpdir(), 'worca-shipcard-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-shipcard-shots-'));
await mkdir(SHOTS, { recursive: true });
logFile = path.join(SHOTS, 'ship-card-measure.json');
writeLog('incomplete');
proj = await mkdtemp(path.join(tmpdir(), 'worca-shipcard-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# ship card proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs } = await imp('../ui/server.mjs');
const { getDb } = await imp('../src/core/db.mjs');
const { projectKey } = await imp('../src/core/store.mjs');
const { writeStoreMeta } = await imp('../src/core/artifacts.mjs');
const { createSliceFeature, recordShapePlan } = await imp('../src/core/shape/features.mjs');
const askStore = await imp('../src/core/ask/store.mjs');
const { normalizeOutline } = await imp('../src/shared/shape/slices.mjs');
const { planStop } = await imp('../src/shared/shape/run-stops.mjs');
srv = server;
let busy = false;
await new Promise((r, rej) => {
  srv.once('error', (err) => { busy = err.code === 'EADDRINUSE'; rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${busy ? 'port already in use' : err.message}`)); });
  srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r);
});
const base = `http://127.0.0.1:${srv.address().port}`;
const post = async (method, url, body) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: HTTP ${r.status} ${await r.text()}`);
};
await post('POST', '/api/settings', { uiLevel: 'expert' });

// ---- the features: 5 runs each; the origin run carries the small-runs marker and Worca's care.
const pkey = projectKey(proj);
writeStoreMeta(pkey, 'project', { key: pkey, name: 'Proof', path: proj });
const now = new Date().toISOString();
const pipeline = (id, status, title, branch) => getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase,
  cycle, started_at, updated_at, total_cost_usd, total_active_ms, branch, prompt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, pkey, 'project', title, status, status, 0, now, now, status === 'done' ? 2.3 : 0, 0, JSON.stringify(branch), 'Let people tag runs. Then filter by tag.');
const TITLES = ['Store tags', 'Run tags', 'Filter by tag', 'Tag chips', 'Export tags'];
const OWNS = [['R-po-1'], ['R-ux-1', 'R-ux-2'], ['R-arch-1'], ['R-ux-3'], ['R-po-2']];
const outlineOf = (confirmed) => normalizeOutline({ why: 'People tag runs and filter the Runs list by tag.', leftOut: [],
  confirmed: confirmed.map(([id, role]) => ({ id, role })),
  slices: TITLES.map((title, i) => ({ id: `s${i + 1}`, title, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`],
    dependsOn: [], estimate: 'medium', requirements: OWNS[i] })) },
{ agreed: [...OWNS.flat().map((id) => ({ id, text: `${id} works` })), ...confirmed.map(([id, , text]) => ({ id, text }))], smallRuns: true }).outline;
// Two roles confirm: Compliance and Design, so the role icons differ.
const MARKS = [['R-comp-1', 'compliance', 'A signed data processing agreement with the email provider is on file and covers every customer field'],
  ['R-ux-4', 'design', 'Emails read well on phones and in dark mode']];
const SHIP_OUTLINE = outlineOf(MARKS);
const SHIP_KINDS = Object.fromEntries(MARKS.map(([id, role]) => [id, { kind: 'confirmed', role }]));
const READY_OUTLINE = outlineOf([]);
const LONG_NOTE = 'CI will be red on the last PR: 2 template tests fail on this branch and pass on main, so the stack waits for a rerun before it can merge';
const NOTE_PAIR = [LONG_NOTE, 'The export has no retry on a timeout'];
// Slice 17: the earlier check of the shipped cell: its accepted note has no row after the latest check, its Later note does.
const EARLY_NOTES = ['The import test takes 40 s', 'Translate the emails'];
const FIX_RUN = 6;   // slice 16: the run a Fix now note's fix run was added as (the "run added, check not yet restarted" state)
// J: three open notes for Accept all (one feature per theme: the click answers them), and a note too long for two lines.
const NOTE_THREE = [...NOTE_PAIR, 'The retry log line has no run id'];
const VERY_LONG_NOTE = `${LONG_NOTE}; the same template tests also time out on a cold cache, so the rerun may need a warm runner first`;
const CARE = { position: 'balanced', chosenBy: 'person', worcaPick: 'thorough', reason: 'Worca picks Thorough: it touches payments',
  facts: { touches: ['payments'], requirements: 3, subsystems: [], screens: false, size: 'small' }, at: now };
const REPLAY = JSON.parse(readFileSync(new URL('../test/fixtures/run-replay/wf_default.json', import.meta.url), 'utf8'));
const BUILD = REPLAY.frames[15];
function liveRun(pid, { pendingQuestion = null, slice = null } = {}) {
  const orch = new EventEmitter();
  orch.state = { ...BUILD, stepper: REPLAY.stepper, status: 'running', pipelineId: pid, ...(pendingQuestion ? { active: [], shaping: { approved: { file: 'plan.md' } } } : {}) };
  orch.getState = () => orch.state;
  if (slice) orch.runShape = { slice };
  for (const m of ['pause', 'stop', 'answer']) orch[m] = () => true;
  runs.set(`run-${pid}`, { id: `run-${pid}`, kind: 'run', pipelineId: pid, status: 'running', events: [], pendingQuestion, projectDir: proj, startedAt: now, orch });
}
function seed(tag, title, { all = true, outline = SHIP_OUTLINE, kinds = SHIP_KINDS, notes = [], ask = false, at = null, accepted = false, fixNow = null,
  later = false, shipped = false } = {}) {
  const id = (n) => `${tag}00000${n}`;
  pipeline(id(1), 'done', `${title} · 1/5: ${TITLES[0]}`, { source: 'main', feature: `feat/${tag}1` });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true, care: CARE }), id(1));
  const f = createSliceFeature({ pipelineId: id(1), projectDir: proj, title, outline, perspectives: ['product', 'architect'], workflowId: 'wf_shape',
    smallRuns: true, care: { position: CARE.position, chosenBy: CARE.chosenBy, worcaPick: CARE.worcaPick }, requirementKinds: kinds });
  for (const n of [2, 3, 4, 5]) {
    const status = all ? 'done' : n < 4 ? 'done' : n === 4 ? 'running' : null;
    if (!status) continue;
    pipeline(id(n), status, `${title} · ${n}/5: ${TITLES[n - 1]}`, { source: `feat/${tag}${n - 1}`, feature: `feat/${tag}${n}` });
    const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(f.id, n).ticket_id;
    getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(id(n), t);
  }
  if (!all) liveRun(id(4), ask ? { slice: { feature: f.id, index: 4 },
    pendingQuestion: { id: 'plan-n_refine-1', kind: 'plan', nodeId: 'n_refine', executionId: 'x:n_refine:1',
      plan: { nodeId: 'n_refine', port: 'plan', file: 'plan.md', round: 1, revisable: true }, stop: planStop({ run: 4, node: 'n_refine' }) } } : {});
  if (all) {
    // The Verifier's clean check of the head it ships (with its notes): with the flag on, Ship is ready only then.
    execFileSync('git', ['branch', `feat/${tag}5`], { cwd: proj });
    const o = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(f.id).outline);
    o.verify = { checks: [{ round: 1, state: 'clean', head: { index: 5, pipelineId: id(5) },
      headSha: execFileSync('git', ['rev-parse', `feat/${tag}5`], { cwd: proj, encoding: 'utf8' }).trim(),
      result: { held: [], gaps: [], ...(notes.length ? { findings: notes.map((text, i) => ({ id: `note-${i + 1}`, text })) } : {}) },
      // Slice 15: the check time a note answer names, and the notes accepted (the acknowledgement) for that cell.
      ...(at ? { at } : {}), ...(accepted ? { acks: Object.fromEntries(notes.map((_, i) => [`note-${i + 1}`, { by: null, at }])) } : {}),
      // Slice 16: note 1 on Fix now (its fix run added as run `fixNow.run` when given) and note 2 accepted.
      ...(fixNow ? { noteAnswers: { 'note-1': { answer: 'fix', by: null, at, ...(Number.isInteger(fixNow.run) ? { run: fixNow.run } : {}) } },
        // Slice 22: `fixNow.open` leaves note 2 unanswered.
        ...(fixNow.open ? {} : { acks: { 'note-2': { by: null, at } } }) } : {}) }] };
    // Slice 17: every note on Later (the ready card's count line, the dialog's Follow-ups row).
    if (later) o.verify.checks[0].noteAnswers = Object.fromEntries(notes.map((_, i) => [`note-${i + 1}`, { answer: 'later', by: null, at }]));
    // Slice 17, shipped: an earlier check with one accepted note and one Later note, then the latest check (note 1
    // accepted, note 2 on Later), and the feature shipped stacked.
    if (shipped) {
      const latest = o.verify.checks[0];
      o.verify.checks = [{ ...latest, round: 1, result: { held: [], gaps: [], findings: EARLY_NOTES.map((text, i) => ({ id: `note-${i + 1}`, text })) },
        acks: { 'note-1': { by: null, at } }, noteAnswers: { 'note-2': { answer: 'later', by: null, at } } },
      { ...latest, round: 2, acks: { 'note-1': { by: null, at } }, noteAnswers: { 'note-2': { answer: 'later', by: null, at } } }];
    }
    getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(o), f.id);
    if (shipped) getDb().prepare("UPDATE shape_features SET ship_mode = 'stacked', shipped_at = ? WHERE id = ?").run(now, f.id);
  }
  return f.id;
}
function chatOf(tag, title) {
  const thread = askStore.createThread({ title });
  const cardId = askStore.newAskId('card');
  askStore.appendMessage(thread.id, { role: 'user', text: `Plan ${title.toLowerCase()} as several runs` });
  askStore.appendMessage(thread.id, { role: 'assistant', status: 'done', text: 'Here is the feature:',
    blocks: [{ kind: 'card', id: cardId, state: 'tracked', card: { type: 'progress', pipelineId: `${tag}000001`, runId: `run-${tag}000001`, projectKey: pkey, title, status: 'done' } }] });
  askStore.linkRun(thread.id, { runId: `run-${tag}000001`, cardId, pipelineId: `${tag}000001`, status: 'done' });
  recordShapePlan({ threadId: thread.id, cardId, title });
  return thread.id;
}
// Hex tags: the chat card reads its runs over /api/ask/runs/:id.
const IDS = { ship: seed('ad', 'Email for website X', { notes: [LONG_NOTE] }), marking: seed('ae', 'Email, marking', { notes: [LONG_NOTE] }),
  ready: seed('af', 'Email, ready', { outline: READY_OUTLINE, kinds: {} }), roles: seed('ac', 'Email, run 4 asks', { all: false, ask: true }),
  notes: seed('b1', 'Email, notes', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now }),
  accepted: seed('b2', 'Email, notes accepted', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, accepted: true }),
  walk: seed('b3', 'Email, notes by keyboard', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now }),
  fixNow: seed('b4', 'Email, one Fix now', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, fixNow: {} }),
  fixAdded: seed('b5', 'Email, fix run added', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, fixNow: { run: FIX_RUN } }),
  fixOpen: seed('b9', 'Email, Fix now and one open', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, fixNow: { open: true } }),
  fixWalk: seed('b6', 'Email, Fix now by keyboard', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, fixNow: {} }),
  twoLater: seed('b7', 'Email, two follow-ups', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, later: true }),
  shipped: seed('b8', 'Email, shipped', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_PAIR, at: now, shipped: true }),
  allLight: seed('c1', 'Email, accept all (light)', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_THREE, at: now }),
  allDark: seed('c2', 'Email, accept all (dark)', { outline: READY_OUTLINE, kinds: {}, notes: NOTE_THREE, at: now }),
  longShort: seed('c3', 'Email, a long and a short note', { outline: READY_OUTLINE, kinds: {}, notes: [VERY_LONG_NOTE, NOTE_PAIR[1]], at: now }) };
const CHAT = { ship: chatOf('ad', 'Email for website X'), roles: chatOf('ac', 'Email, run 4 asks') };
log(`server ${base} · features ${Object.entries(IDS).map(([s, id]) => `${s} ${id}`).join(', ')}`);

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-shipcard-profile-'));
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
let loads = 0;
async function open(hash) {
  const n = loaded.length;
  await cdp('Page.navigate', { url: `${base}/?proof=ship${++loads}${hash}` });
  const end = Date.now() + 20000;
  while (loaded.length === n && Date.now() < end) await sleep(100);
  await sleep(600);
  await ev(SKIP_WELCOME);
}
const width = (w, height = 1000) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height, deviceScaleFactor: 1, mobile: false });
async function setTheme(t) {
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(t)};0`);
  await sleep(200);
}
async function key(k) {
  const code = { Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[k] || 0;
  // Enter carries its text: Chrome activates a focused button on the key's keypress only.
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code, ...(k === 'Enter' ? { text: '\r' } : {}) });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
  await sleep(120);
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `ship-card-${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(path.basename(file));
  return file;
}
const SKIP_WELCOME = `(() => { const m = document.getElementById('welcome-modal'); if (!m || m.classList.contains('hidden') || m.hidden) return 0;
  const b = [...m.querySelectorAll('button')].find((x) => /^Skip\\b/.test(x.textContent.trim())); if (b) b.click(); return 1; })()`;
const PAGE = '#group-detail .gpage';
const SHIP = `${PAGE} [data-ship-card="ready"]`;
const quiet = () => ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); document.activeElement?.blur?.(); 0');
async function goShip(id) {
  await ev(`location.hash=${JSON.stringify(`#feature/${id}/requirements`)};0`);
  await waitFor(`!!document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-count`)})`, `#feature/${id}/requirements: the Ship card on the grid`);
  await sleep(400);
}
async function scrollTo(sel) {
  await ev(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (n) n.scrollIntoView({ block: 'start' }); return 0; })()`);
  await sleep(200);
}
/** The Ship card's facts: Create, the rows, the count line and the card inside the viewport. */
const SHIP_MEASURE = (sel) => `(() => {
  const c = document.querySelector(${JSON.stringify(sel)}); if (!c) return null;
  const b = c.querySelector('[data-act="ship-create"]'); const se = document.scrollingElement;
  const cr = c.getBoundingClientRect();
  const inside = (n) => { const r = n.getBoundingClientRect(); return r.left >= cr.left - 1 && r.right <= cr.right + 1; };
  return { title: c.querySelector('.ask-shipcard-stats')?.textContent, count: c.querySelector('.ask-shipcard-count')?.textContent,
    create: b ? { label: b.textContent, ariaDisabled: b.getAttribute('aria-disabled'), disabled: b.hasAttribute('disabled'), tabIndex: b.tabIndex,
      description: b.getAttribute('aria-description'), title: b.getAttribute('title') } : null,
    rows: c.querySelectorAll('.plan-check-row').length, rowsInside: [...c.querySelectorAll('.plan-check-row, .ask-shipcard-ctl')].filter((r) => r.offsetParent).every(inside),
    // Slice 19: each open To mark row (it holds the Met / Not met / Dropped group) has its full text as tooltip.
    openTips: [...c.querySelectorAll('.ask-shipcard-mark')].filter((r) => r.querySelector('.seg'))
      .map((r) => { const label = r.querySelector('.plan-check-label')?.textContent ?? ''; return { label, ok: r.title === label }; }),
    plain: !!c.querySelector('.ask-shipcard-confirmed.is-plain'), cardWidth: c.clientWidth,
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
})()`;

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('DOM.enable'); await cdp('Accessibility.enable');
await width(WIDE);
await open('#runs');
await waitFor('!!document.body', 'the app shell');
check(/\bshaperSmallRuns\b/.test(await ev('document.documentElement.dataset.flags || ""')), 'the page has shaperSmallRuns on');

// ---- off Create: aria-disabled, in the Tab order, its reason as its description; Tab reaches it.
await goShip(IDS.ship);
{
  const m = await ev(SHIP_MEASURE(SHIP));
  results.measures.push({ cell: 'off-create', ...m });
  check(m && m.create && m.create.ariaDisabled === 'true' && !m.create.disabled && m.create.tabIndex >= 0,
    `off Create: aria-disabled, never disabled, tabIndex ${m?.create?.tabIndex} (${JSON.stringify(m?.create)})`);
  check(/^Blocked: /.test(m?.create?.description || '') && m.create.title === m.create.description, `off Create: aria-description "${m?.create?.description}" equals its tooltip`);
  check(m.title === 'Your turn: mark 2 requirements' && m.count === '2 to mark · 1 note to answer', `the title and count line (${m.title} / ${m.count})`);
  check(m.openTips.length === 2 && m.openTips.every((t) => t.ok), `each open To mark row's tooltip is its full text (${JSON.stringify(m.openTips)})`);
  // From the card's last control before the actions row, Tab reaches Create.
  await ev(`(() => { const c = document.querySelector(${JSON.stringify(SHIP)}); const all = [...c.querySelectorAll('button, input')].filter((x) => !x.disabled && x.offsetParent && !x.matches('[data-act="ship-create"]')); all.at(-1).focus(); return 0; })()`);
  let presses = 0;
  while (presses < 6 && !(await ev(`document.activeElement?.dataset?.act === 'ship-create'`))) { await key('Tab'); presses += 1; }
  check(await ev(`document.activeElement?.dataset?.act === 'ship-create'`), `keyboard: Tab reaches the off Create (${presses} presses)`);
}

/** The control cell against the text, at a host width that makes the card `w` px wide. */
async function cardWidth(sel, w) {
  return ev(`(() => {
    const c = document.querySelector(${JSON.stringify(sel)}); const host = c.parentElement;
    host.style.width = '${w}px'; host.style.maxWidth = 'none';
    // The host's own padding: widen it until the card itself reads ${w}px.
    host.style.width = (${w} + ${w} - c.clientWidth) + 'px';
    const row = c.querySelector('.ask-shipcard-confirmed > *');
    const ctl = row.querySelector('.ask-shipcard-ctl').getBoundingClientRect();
    const text = row.querySelector('.plan-check-label').getBoundingClientRect();
    const out = { want: ${w}, cardWidth: c.clientWidth, plain: row.parentElement.classList.contains('is-plain'),
      ctl: { top: ctl.top, left: ctl.left }, text: { bottom: text.bottom, left: text.left, top: text.top } };
    host.style.width = ''; host.style.maxWidth = '';
    return out;
  })()`);
}
async function proveCardWidths(where) {
  for (const w of [CARD_NARROW, CARD_WIDE]) {
    const m = await cardWidth(SHIP, w);
    results.measures.push({ cell: `card-${w}`, where, ...m });
    check(Math.abs(m.cardWidth - w) <= 2, `${where} card ${w}px: the card measures ${m.cardWidth}px`);
    if (w === CARD_NARROW) check(m.ctl.top >= m.text.bottom - 1 && Math.abs(m.ctl.left - m.text.left) <= 1,
      `${where} card ${w}px: the control cell sits under the text, left-aligned (${JSON.stringify(m)})`);
    else check(m.ctl.top < m.text.bottom, `${where} card ${w}px: the control cell stays in the row (${JSON.stringify(m)})`);
  }
}
await width(WIDE); await setTheme('light');
await proveCardWidths('technical');

// ---- the Ship cells, light and dark.
async function cell(name, id, prepare, w = WIDE, { keepFocus = false } = {}) {
  for (const theme of THEMES) {
    await width(w); await setTheme(theme);
    await goShip(id);
    if (prepare) await prepare();
    // A blur on an open reason field saves it (a real blur commits): the reason cell keeps its focus.
    if (keepFocus) await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); 0'); else await quiet();
    await scrollTo(SHIP);
    const m = await ev(SHIP_MEASURE(SHIP));
    results.measures.push({ cell: name, theme, width: w, ...m });
    check(m && m.scrollWidth <= m.clientWidth && m.rowsInside, `${name} ${theme} ${w}px: no sideways scroll, every row inside the card`);
    await shot(`${name}-${theme}`);
  }
}
await cell('to-mark', IDS.ship);
await cell('checked-open', IDS.ship, async () => {
  await ev(`(() => { const b = document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-owned .plan-check-line`)}); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return 0; })()`);
  await sleep(200);
});
await cell('narrow', IDS.ship, null, PHONE);
await cell('not-met-reason', IDS.marking, async () => {
  const first = MARKS[0][0]; const second = MARKS[1][0];
  if (await ev(`!!document.querySelector('[data-act="ship-mark-${first}-met"]')`)) {
    await ev(`(() => { const b = document.querySelector('[data-act="ship-mark-${first}-met"]'); b.focus(); b.click(); return 0; })()`);
    await waitFor(`!!document.querySelector('[data-act="ship-mark-${first}-change"]')`, 'Met by you with Change after Met', 10000);
    const row = await ev(`(() => { const a = document.activeElement; const r = a?.closest('.ask-shipcard-mark'); return { act: a?.dataset?.act || a?.tagName, inRow: !!r && r.contains(a) && r !== a }; })()`);
    results.measures.push({ cell: 'after-met', ...row });
    check(row.inRow, `after Met the activeElement is inside that row (${row.act})`);
  }
  await ev(`(() => { document.querySelector('[data-act="ship-mark-${second}-not-met"]')?.click(); return 0; })()`);
  await waitFor(`!!document.querySelector('[data-act="ship-mark-${second}-text"]')`, 'the reason field open', 10000);
  await ev(`(() => { const i = document.querySelector('[data-act="ship-mark-${second}-text"]'); i.value = 'The dark mode preview is not built yet'; i.dispatchEvent(new Event('input', { bubbles: true })); return 0; })()`);
}, WIDE, { keepFocus: true });

// ---- Slice 15: the Verifier notes, unanswered and all accepted, light and dark at 1280px and 360px.
const NOTE_CELLS = ['notes-unanswered', 'notes-all-accepted', 'notes-one-fix-now', 'notes-fix-run-added', 'notes-two-later-ready', 'notes-dialog-follow-ups',
  'notes-shipped', 'notes-fix-and-open'];
/** Each note row's control cell (the answer group, or its words and Change) inside the card and the row. */
const NOTES_MEASURE = `(() => {
  const c = document.querySelector(${JSON.stringify(SHIP)}); if (!c) return null;
  const cr = c.getBoundingClientRect();
  return [...c.querySelectorAll('.ask-shipcard-notes > .plan-check-row')].map((r) => {
    const g = r.querySelector('[role="group"]'); const ctl = r.querySelector('.ask-shipcard-ctl').getBoundingClientRect();
    const gr = g ? g.getBoundingClientRect() : ctl;
    const answers = g ? [...g.querySelectorAll('button')] : [];
    return { group: g ? g.getAttribute('aria-label') : null, by: r.querySelector('.ask-shipcard-by')?.textContent || null,
      byTitle: r.querySelector('.ask-shipcard-by')?.getAttribute('title') || null,
      labels: answers.map((b) => b.textContent), pressed: answers.map((b) => b.getAttribute('aria-pressed')),
      buttons: [...r.querySelectorAll('button')].map((b) => b.dataset.act).filter((a) => a.startsWith('ship-answer-')),   // Show aside
      inside: gr.left >= cr.left - 1 && gr.right <= cr.right + 1 && ctl.right <= cr.right + 1 };
  });
})()`;
/** Slice 16: the Ship card's main button while a fix run is to add. */
const FIX_MEASURE = `(() => {
  const c = document.querySelector(${JSON.stringify(SHIP)}); const b = c?.querySelector('[data-act="ship-fix-runs"]'); if (!b) return null;
  return { label: b.textContent, primary: b.classList.contains('btn-primary'), ariaDisabled: b.getAttribute('aria-disabled'), icon: !!b.querySelector('svg'),
    then: c.querySelector('.stopa-then')?.textContent || null };
})()`;
async function noteCell(name, id, w) {
  for (const theme of THEMES) {
    await width(w); await setTheme(theme);
    await goShip(id); await quiet(); await scrollTo(`${SHIP} .ask-shipcard-notes`);
    const m = await ev(SHIP_MEASURE(SHIP));
    const rows = await ev(NOTES_MEASURE);
    results.measures.push({ cell: name, theme, width: w, ...m, notes: rows });
    const at = `${name} ${theme} ${w}px`;
    check(m && m.scrollWidth <= m.clientWidth && m.rowsInside, `${at}: no sideways scroll (scrollWidth ${m?.scrollWidth} <= ${m?.clientWidth}), every row inside the card`);
    check(rows && rows.length === 2 && rows.every((r) => r.inside), `${at}: each note's controls stay inside the card (${JSON.stringify(rows)})`);
    if (!rows || rows.length !== 2) { await shot(`${name}-${w}-${theme}`); continue; }
    if (name === 'notes-one-fix-now') {
      const main = await ev(FIX_MEASURE);
      results.measures.push({ cell: `${name}-main`, theme, width: w, ...main });
      check(rows[0].by === 'fix run to add' && rows[0].pressed.join() === 'false,true,false' && m.count === '1 fix run to add',
        `${at}: note 1 reads "fix run to add" with Fix before shipping pressed, and the count line "1 fix run to add" (${JSON.stringify(rows[0])} · ${m.count})`);
      check(main && main.label === 'Add 1 fix run, then check again' && main.primary && main.ariaDisabled == null && !main.icon,
        `${at}: the main is the primary "Add 1 fix run, then check again" (ship-fix-runs), on, with no PR icon (${JSON.stringify(main)})`);
      check(main && main.then === 'Then: 1 fix run starts and the Verifier checks again.', `${at}: its Then line (${main?.then})`);
    } else if (name === 'notes-fix-run-added') {
      check(rows[0].by === 'fix run added' && rows[0].byTitle === `Fix run ${FIX_RUN}` && rows[0].buttons.length === 0,
        `${at}: note 1 reads "fix run added", "Fix run ${FIX_RUN}" in its tooltip, with no Change (${JSON.stringify(rows[0])})`);
      check(m.count === '1 fix run added' && m.create?.ariaDisabled == null, `${at}: the count line "1 fix run added" and Create on (${m.count})`);
    } else if (name === 'notes-fix-and-open') {
      // Slice 22: the status head's "Answer 1 note" lands on note 2's Accept, not on Fix now note 1's Change.
      check(rows[0].by === 'fix run to add' && rows[1].group === 'Note 2, what happens to it', `${at}: note 1 reads "fix run to add", note 2 has its answer group (${JSON.stringify(rows)})`);
      await ev(`location.hash=${JSON.stringify(`#feature/${id}`)};0`);
      const main = `[...document.querySelectorAll('${PAGE} .gpage-card .rd-head-acts [data-act="next-main"]')].find((b) => b.textContent === 'Answer 1 note')`;
      const pressable = await waitFor(`!!(${main})`, `${at}: the head's "Answer 1 note"`, 10000);
      check(pressable, `${at}: the status head offers "Answer 1 note"`);
      if (pressable) {
        await ev(`(${main}).click();0`);
        const landed = await waitFor(`document.activeElement?.dataset?.act === 'ship-answer-note-2-accept'`, `${at}: the focus on note 2's Accept`, 10000);
        const act = await ev('document.activeElement?.dataset?.act || document.activeElement?.tagName || null');
        check(landed, `${at}: "Answer 1 note" focuses ship-answer-note-2-accept (activeElement ${act})`);
      }
      await scrollTo(`${SHIP} .ask-shipcard-notes`);
    } else if (name === 'notes-unanswered') {
      check(rows.every((r, i) => r.group === `Note ${i + 1}, what happens to it` && r.buttons.join() === ['accept', 'fix', 'later'].map((v) => `ship-answer-note-${i + 1}-${v}`).join()
        && r.labels.join() === 'Accept as it is,Fix before shipping,Follow up later' && r.pressed.join() === 'false,false,false'),
        `${at}: each note has its group "Note {i}, what happens to it" with its three answers, none pressed`);
      const lead = await ev(`document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-sect-lead`)})?.textContent ?? null`);
      check(lead === 'The Verifier left 2 notes. Say what happens to each before you ship.', `${at}: the sentence under the label (${lead})`);
    } else {
      // No fix run is added: each note keeps its group with Accept as it is pressed, and reads one quiet word.
      check(rows.every((r, i) => r.by === 'accepted' && r.buttons.join() === ['accept', 'fix', 'later'].map((v) => `ship-answer-note-${i + 1}-${v}`).join()
        && r.pressed.join() === 'true,false,false') && m.create?.ariaDisabled == null,
        `${at}: each note reads "accepted" with Accept as it is pressed, and Create is on (${JSON.stringify(rows)})`);
    }
    await shot(`${name}-${w}-${theme}`);
  }
}
for (const w of [WIDE, NARROW]) {
  await noteCell('notes-unanswered', IDS.notes, w);
  await noteCell('notes-all-accepted', IDS.accepted, w);
  await noteCell('notes-one-fix-now', IDS.fixNow, w);
  await noteCell('notes-fix-run-added', IDS.fixAdded, w);
  await noteCell('notes-fix-and-open', IDS.fixOpen, w);
}

// Slice 17: two notes on Later on the ready card ("2 follow-ups"), the Create PR dialog's Follow-ups row, and the shipped
// card's Verifier notes (outcome words; the earlier check's accepted note has no row). Each beside its H-notes still.
const SHIPPED = `${PAGE} [data-ship-card="applied"]`;
const FOLLOW_UPS_ROW = `(() => {
  const z = document.querySelector('#shipit-modal .shipit-follow-ups'); if (!z || !z.offsetParent) return null;
  const label = z.querySelector('.shipit-zone-label'); const se = document.scrollingElement;
  const d = document.querySelector('#shipit-modal .modal, #shipit-modal [role="dialog"]') || document.getElementById('shipit-modal');
  return { texts: [...z.children].map((c) => c.textContent), labelledBy: z.getAttribute('aria-labelledby'), labelId: label?.id || null,
    controls: z.querySelectorAll('button, input, select, textarea, a[href]').length,
    beforeAfter: !!(z.compareDocumentPosition(document.querySelector('#shipit-modal .shipit-after')) & Node.DOCUMENT_POSITION_FOLLOWING),
    scrollWidth: Math.max(se.scrollWidth, d.scrollWidth), clientWidth: Math.max(se.clientWidth, d.clientWidth) };
})()`;
const SHIPPED_NOTES = `(() => {
  const c = document.querySelector(${JSON.stringify(SHIPPED)}); if (!c) return null; const se = document.scrollingElement;
  const head = [...c.querySelectorAll('.ask-shipcard-sect-head')].find((n) => n.textContent.trim().startsWith('Verifier notes'));
  const rows = [...c.querySelectorAll('.ask-shipcard-notes > .plan-check-row')].map((r) => ({ text: r.querySelector('.plan-check-label')?.textContent,
    outcome: r.querySelector('.plan-check-detail')?.textContent ?? null, mark: r.querySelector('.plan-check-mark')?.getAttribute('aria-label') }));
  const focusable = [...c.querySelectorAll('button, a[href], input')].filter((b) => b.offsetParent).map((b) => b.dataset.act || b.textContent.trim());
  return { head: head?.textContent.replace(/\\s+/g, ' ').trim() || null, rows, focusable, scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
})()`;
for (const w of [WIDE, NARROW]) {
  for (const theme of THEMES) {
    await width(w); await setTheme(theme);
    // notes-two-later-ready: the count line.
    await goShip(IDS.twoLater); await quiet(); await scrollTo(`${SHIP} .ask-shipcard-notes`);
    const m = await ev(SHIP_MEASURE(SHIP));
    results.measures.push({ cell: 'notes-two-later-ready', theme, width: w, ...m });
    const at = (cell) => `${cell} ${theme} ${w}px`;
    check(m && m.count === '2 follow-ups', `${at('notes-two-later-ready')}: the count line reads "2 follow-ups" (${m?.count})`);
    check(m && m.scrollWidth <= m.clientWidth && m.rowsInside, `${at('notes-two-later-ready')}: no sideways scroll (scrollWidth ${m?.scrollWidth} <= ${m?.clientWidth})`);
    await shot(`notes-two-later-ready-${w}-${theme}`);
    // notes-dialog-follow-ups: Create PR opens the dialog; its row has a label and a sentence, no control.
    await ev(`document.querySelector(${JSON.stringify(`${SHIP} [data-act="ship-create"]`)})?.click();0`);
    await waitFor(`!!${FOLLOW_UPS_ROW}`, `${at('notes-dialog-follow-ups')}: the dialog's Follow-ups row`);
    await ev(`document.querySelector('#shipit-modal .shipit-follow-ups')?.scrollIntoView({ block: 'center' });0`); await sleep(200);
    const row = await ev(FOLLOW_UPS_ROW);
    results.measures.push({ cell: 'notes-dialog-follow-ups', theme, width: w, ...row });
    check(row && row.texts.join(' · ') === 'Follow-ups · 2 follow-ups are listed in the pull request',
      `${at('notes-dialog-follow-ups')}: the row reads "Follow-ups · 2 follow-ups are listed in the pull request" (${row?.texts?.join(' · ')})`);
    check(row && row.labelledBy === row.labelId && row.labelId && row.controls === 0 && row.beforeAfter,
      `${at('notes-dialog-follow-ups')}: named by its label (a screen reader reads "Follow-ups, 2 follow-ups are listed in the pull request"), no control, before After it opens`);
    check(row && row.scrollWidth <= row.clientWidth, `${at('notes-dialog-follow-ups')}: no sideways scroll (scrollWidth ${row?.scrollWidth} <= ${row?.clientWidth})`);
    await shot(`notes-dialog-follow-ups-${w}-${theme}`);
    await ev(`document.querySelector('#shipit-modal .shipit-cancel')?.click();0`); await sleep(300);
    // notes-shipped: the latest notes with their outcomes, then the earlier follow-up; the earlier accepted note is absent.
    await ev(`location.hash=${JSON.stringify(`#feature/${IDS.shipped}/requirements`)};0`);
    await waitFor(`!!document.querySelector(${JSON.stringify(`${SHIPPED} .ask-shipcard-notes`)})`, `${at('notes-shipped')}: the shipped card's Verifier notes`);
    await sleep(400); await quiet(); await scrollTo(`${SHIPPED} .ask-shipcard-notes`);
    const sh = await ev(SHIPPED_NOTES);
    results.measures.push({ cell: 'notes-shipped', theme, width: w, ...sh });
    check(sh && JSON.stringify(sh.rows.map((r) => [r.text, r.outcome])) === JSON.stringify([[LONG_NOTE, 'accepted'], [NOTE_PAIR[1], 'follow-up'], [EARLY_NOTES[1], 'follow-up']]),
      `${at('notes-shipped')}: the rows read accepted, follow-up, then the earlier follow-up (${JSON.stringify(sh?.rows)})`);
    check(sh && !sh.rows.some((r) => r.text === EARLY_NOTES[0]), `${at('notes-shipped')}: the earlier check's accepted note has no row`);
    check(sh && /^Verifier notes 3$/.test(sh.head || ''), `${at('notes-shipped')}: the section head counts its rows (${sh?.head})`);
    check(sh && sh.focusable.every((a) => a === 'ship-view-prs' || /^ship-note-.*-more$/.test(a)),
      `${at('notes-shipped')}: Tab reaches only each Show and View PRs (${sh?.focusable?.join(', ')})`);
    check(sh && sh.scrollWidth <= sh.clientWidth, `${at('notes-shipped')}: no sideways scroll (scrollWidth ${sh?.scrollWidth} <= ${sh?.clientWidth})`);
    await shot(`notes-shipped-${w}-${theme}`);
  }
}
// The keyboard: Tab reaches note 1's Accept as it is; its group is named, each button carries its aria-description;
// ArrowRight moves the focus to Fix before shipping, Enter answers it, the pick reads pressed and the focus stays on it
// (no Change while no fix run of the check is added).
await width(WIDE); await setTheme('light');
await goShip(IDS.walk); await quiet();
{
  const ACCEPT1 = 'ship-answer-note-1-accept';
  await ev(`(() => { const all = [...document.querySelectorAll('button, input, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent);
    const i = all.findIndex((x) => x.dataset?.act === ${JSON.stringify(ACCEPT1)}); all[i - 1].focus(); return 0; })()`);
  await key('Tab');
  const at = await ev(`(() => { const a = document.activeElement; const g = a?.closest('[role="group"]');
    return { act: a?.dataset?.act || a?.tagName, group: g?.getAttribute('aria-label') || null,
      descriptions: g ? [...g.querySelectorAll('button')].map((b) => b.getAttribute('aria-description')) : [] }; })()`);
  results.measures.push({ cell: 'notes-keyboard', ...at });
  check(at.act === ACCEPT1, `keyboard: Tab reaches note 1's Accept (${at.act})`);
  check(at.group === 'Note 1, what happens to it', `keyboard: the group's accessible name is "Note 1, what happens to it" (${at.group})`);
  check(at.descriptions.join(' | ') === 'Nothing is built. The note stays on record. | One fix run is added before shipping; the Verifier checks again. | Listed as a follow-up in the pull request.',
    `keyboard: each button's aria-description (${at.descriptions.join(' | ')})`);
  await key('ArrowRight');
  const moved = await ev('document.activeElement?.dataset?.act || document.activeElement?.tagName');
  check(moved === 'ship-answer-note-1-fix', `keyboard: ArrowRight moves the focus to Fix before shipping (${moved})`);
  await key('Enter');
  await waitFor(`document.querySelector('[data-act="ship-answer-note-1-fix"]')?.getAttribute('aria-pressed') === 'true'`, 'Fix before shipping pressed after Enter', 10000);
  const after = await ev(`(() => { const a = document.activeElement; const c = document.querySelector(${JSON.stringify(SHIP)});
    return { act: a?.dataset?.act || a?.tagName, pressed: a?.getAttribute?.('aria-pressed') ?? null, err: c?.querySelector('.ask-card-err')?.textContent || '',
      by: c?.querySelector('.ask-shipcard-notes .ask-shipcard-by')?.textContent || null, change: !!c?.querySelector('[data-act="ship-answer-note-1-change"]') }; })()`);
  results.measures.push({ cell: 'notes-keyboard-after', ...after });
  check(after.act === 'ship-answer-note-1-fix' && after.pressed === 'true' && after.by === 'fix run to add' && !after.change,
    `keyboard: after Enter the pick is pressed, the focus stays on it, the row reads "fix run to add" and no -change button is drawn (${JSON.stringify(after)})`);
}

// ---- J1–J7: the notes say what you decide, each cell beside the wave6-verifier-notes still.
const J_CELLS = ['notes-accept-all', 'notes-narrow-keyboard', 'notes-pressed-hover', 'notes-long-short'];
const ACCEPT_ALL = `${SHIP} [data-act="ship-notes-accept-all"]`;
const NOTE_WORDS = `[...document.querySelectorAll(${JSON.stringify(`${SHIP} .ask-shipcard-notes > .plan-check-row`)})].map((r) => r.querySelector('.ask-shipcard-by')?.textContent ?? null)`;
for (const theme of THEMES) {
  // notes-accept-all: the sentence, "Accept all 3" beside the count, then every note accepted and the focus in note 1's group.
  const id = theme === 'light' ? IDS.allLight : IDS.allDark;
  const at = `notes-accept-all ${theme} ${WIDE}px`;
  await width(WIDE); await setTheme(theme);
  await goShip(id); await quiet(); await scrollTo(`${SHIP} .ask-shipcard-notes`);
  const before = await ev(`(() => { const b = document.querySelector(${JSON.stringify(ACCEPT_ALL)});
    return { lead: document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-sect-lead`)})?.textContent ?? null, label: b?.textContent ?? null, title: b?.title ?? null,
      count: b?.parentElement?.querySelector('.ask-shipcard-sect-count')?.textContent ?? null }; })()`);
  results.measures.push({ cell: 'notes-accept-all-before', theme, ...before });
  check(before.lead === 'The Verifier left 3 notes. Say what happens to each before you ship.' && before.label === 'Accept all 3' && before.count === '3 left',
    `${at}: the sentence, "Accept all 3" and "3 left" (${JSON.stringify(before)})`);
  await shot(`notes-accept-all-before-${theme}`);
  await ev(`(() => { const b = document.querySelector(${JSON.stringify(ACCEPT_ALL)}); b?.focus(); b?.click(); return 0; })()`);
  await waitFor(`!document.querySelector(${JSON.stringify(ACCEPT_ALL)}) && ${NOTE_WORDS}.every((w) => w === 'accepted')`, `${at}: every note accepted`, 15000);
  const after = await ev(`(() => { const a = document.activeElement; const first = document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-notes > .plan-check-row`)});
    return { words: ${NOTE_WORDS}, focusInFirst: !!first?.querySelector('[role="group"]')?.contains(a), act: a?.dataset?.act || a?.tagName,
      err: document.querySelector(${JSON.stringify(`${SHIP} .ask-card-err`)})?.textContent || '' }; })()`);
  results.measures.push({ cell: 'notes-accept-all-after', theme, ...after });
  check(after.words.join() === 'accepted,accepted,accepted' && after.focusInFirst && !after.err,
    `${at}: each note reads "accepted", Accept all is gone and the focus is in note 1's group (${JSON.stringify(after)})`);
  await shot(`notes-accept-all-${theme}`);

  // notes-pressed-hover: the pressed ring and a real hover, read as computed styles against a probe of the same tokens.
  await goShip(IDS.accepted); await quiet(); await scrollTo(`${SHIP} .ask-shipcard-notes`);
  const PRESSED = `${SHIP} [data-act="ship-answer-note-1-accept"]`;
  const HOVERED = `${SHIP} [data-act="ship-answer-note-1-fix"]`;
  const { root } = await cdp('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: HOVERED });
  if (nodeId) { await cdp('CSS.enable'); await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] }); }
  await sleep(250);
  const looks = await ev(`(() => { const p = document.querySelector(${JSON.stringify(PRESSED)}); const h = document.querySelector(${JSON.stringify(HOVERED)});
    const probe = document.createElement('div'); probe.style.cssText = 'background:var(--hover-on-field);box-shadow:inset 0 0 0 1px var(--ink-3)';
    p.closest('.ask-shipcard').appendChild(probe); const want = getComputedStyle(probe); const out = { ring: want.boxShadow, hover: want.backgroundColor,
      pressedShadow: p ? getComputedStyle(p).boxShadow : null, pressedAria: p?.getAttribute('aria-pressed'), hoveredBg: h ? getComputedStyle(h).backgroundColor : null };
    probe.remove(); return out; })()`);
  results.measures.push({ cell: 'notes-pressed-hover', theme, ...looks });
  check(looks.pressedAria === 'true' && looks.pressedShadow === looks.ring, `notes-pressed-hover ${theme}: the pressed answer has the inset --ink-3 ring (${looks.pressedShadow} = ${looks.ring})`);
  check(!!nodeId && looks.hoveredBg === looks.hover, `notes-pressed-hover ${theme}: the hovered answer takes --hover-on-field (${looks.hoveredBg} = ${looks.hover})`);
  await shot(`notes-pressed-hover-${theme}`);
  if (nodeId) await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });

  // notes-long-short, at 1280px and 360px: the long note draws 2 lines with Show, Show opens it whole and reads Hide; the
  // short note draws no Show.
  for (const w of [WIDE, NARROW]) {
    const where = `notes-long-short ${theme} ${w}px`;
    await width(w); await goShip(IDS.longShort); await quiet(); await scrollTo(`${SHIP} .ask-shipcard-notes`);
    await sleep(300);
    const LONG_SHORT = `(() => [...document.querySelectorAll(${JSON.stringify(`${SHIP} .ask-shipcard-notes > .plan-check-row`)})].map((r) => {
      const l = r.querySelector('.plan-check-label'); const cs = getComputedStyle(l); const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      const more = r.querySelector('[data-act$="-more"]');
      return { clientHeight: l.clientHeight, scrollHeight: l.scrollHeight, lineHeight: line, lines: Math.round(l.clientHeight / line), title: l.title, more: more ? more.textContent.trim() : null,
        labelWidth: l.clientWidth, rowWidth: r.clientWidth };
    }))()`;
    const rows = await ev(LONG_SHORT);
    results.measures.push({ cell: 'notes-long-short', theme, width: w, rows });
    check(rows.length === 2 && rows[0].lines === 2 && rows[0].scrollHeight > rows[0].clientHeight && /^Show/.test(rows[0].more || '') && rows[0].title === VERY_LONG_NOTE,
      `${where}: the long note draws 2 lines (clientHeight ≈ 2 × lineHeight) with Show and its whole text as tooltip (${JSON.stringify(rows[0])})`);
    check(rows[1] && rows[1].more === null, `${where}: the short note draws no Show (${JSON.stringify(rows[1])})`);
    if (w === WIDE) check(rows.every((r) => r.labelWidth >= r.rowWidth * 0.5), `${where}: each note's text takes at least half its row's width (${JSON.stringify(rows.map((r) => [r.labelWidth, r.rowWidth]))})`);
    await shot(`notes-long-short-${w}-${theme}`);
    await ev(`document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-notes > .plan-check-row [data-act$="-more"]`)})?.click();0`);
    await sleep(250);
    const open = (await ev(LONG_SHORT))[0];
    check(/^Hide/.test(open?.more || '') && open.scrollHeight <= open.clientHeight + 1 && open.lines > 2, `${where}: Show opens the note whole and reads Hide (${JSON.stringify(open)})`);
    // Hide closes it again, so the next width starts clamped (the page keeps a note's Show open across a same-page visit).
    await ev(`document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-notes > .plan-check-row [data-act$="-more"]`)})?.click();0`);
    await sleep(250);
  }

  // notes-narrow-keyboard: at 360px every option is 28px with its label whole, the options stack under the note's text,
  // nothing scrolls sideways, and ArrowDown moves the focus; one shot of the focused option.
  await width(NARROW); await goShip(IDS.notes); await quiet(); await scrollTo(`${SHIP} .ask-shipcard-notes`);
  const narrow = await ev(`(() => { const sect = document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-notes`)}).closest('.ask-shipcard-sect');
    const rows = [...sect.querySelectorAll('.ask-shipcard-notes > .plan-check-row')];
    const buttons = [...sect.querySelectorAll('.ask-shipcard-pick button')].map((b) => { const r = b.getBoundingClientRect(); return { height: r.height, whole: b.scrollWidth <= b.clientWidth }; });
    const stacked = rows.every((r) => { const t = r.querySelector('.plan-check-label').getBoundingClientRect(); const bs = [...r.querySelectorAll('.ask-shipcard-pick button')].map((b) => b.getBoundingClientRect());
      return bs.length === 3 && bs[0].top >= t.bottom - 1 && bs[1].top >= bs[0].bottom - 1 && bs[2].top >= bs[1].bottom - 1; });
    return { buttons, stacked, sectFits: sect.scrollWidth <= sect.clientWidth, pageFits: document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth }; })()`);
  results.measures.push({ cell: 'notes-narrow-keyboard', theme, width: NARROW, ...narrow });
  check(narrow.buttons.length === 6 && narrow.buttons.every((b) => b.height === 28 && b.whole), `notes-narrow-keyboard ${theme}: each option's height is 28 with its label whole (${JSON.stringify(narrow.buttons)})`);
  check(narrow.stacked, `notes-narrow-keyboard ${theme}: the three options stack under the note's text`);
  check(narrow.sectFits && narrow.pageFits, `notes-narrow-keyboard ${theme}: the notes section and the page do not scroll sideways (${JSON.stringify(narrow)})`);
  await ev(`document.querySelector(${JSON.stringify(`${SHIP} [data-act="ship-answer-note-1-accept"]`)}).focus();0`);
  await key('ArrowDown');
  const down = await ev('document.activeElement?.dataset?.act || document.activeElement?.tagName');
  check(down === 'ship-answer-note-1-fix', `notes-narrow-keyboard ${theme}: ArrowDown moves the focus to Fix before shipping (${down})`);
  await shot(`notes-narrow-keyboard-${theme}`);
}
await width(WIDE);

// Slice 16: Tab reaches the "Add 1 fix run" main; Enter posts the add once (one run more on the feature).
await width(WIDE); await setTheme('light');
await goShip(IDS.fixWalk); await quiet();
{
  const FIX = 'ship-fix-runs';
  await ev(`(() => { const all = [...document.querySelectorAll('button, input, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent);
    const i = all.findIndex((x) => x.dataset?.act === ${JSON.stringify(FIX)}); all[i - 1].focus(); return 0; })()`);
  await key('Tab');
  const at = await ev(`document.activeElement?.dataset?.act || document.activeElement?.tagName`);
  check(at === FIX, `keyboard: Tab reaches "Add 1 fix run, then check again" (${at})`);
  const before = await ev(`(async () => (await (await fetch('/api/shape/features/${IDS.fixWalk}')).json()).slices.length)()`);
  await key('Enter');
  await sleep(1500);
  const after = await ev(`(async () => (await (await fetch('/api/shape/features/${IDS.fixWalk}')).json()).slices.length)()`);
  results.measures.push({ cell: 'fix-keyboard', act: at, slicesBefore: before, slicesAfter: after });
  check(after === before + 1, `keyboard: Enter posts the add once: one run more (${before} → ${after})`);
}

// ---- Run 13: the Requirements tab's folds and rows on the Ship grid (technical wording here; plain after the Product lead).
const REQS = `${PAGE} .gpage-requirements .shape-feature-reqs`;
/** A fresh load, so each cell starts with the folds as drawn (an earlier cell opened them all). */
async function goReqs(id, theme) {
  await open(`#feature/${id}/requirements`); await setTheme(theme);
  await waitFor(`!!document.querySelector(${JSON.stringify(`${REQS}.is-grid .shape-role-fold-head`)})`, `#feature/${id}/requirements: the Requirements tab on the grid`);
  await sleep(400);
}
/** The tab's heads as drawn (before any fold is opened): icon name against the visible name, open state, summary. */
const REQS_HEADS = `(() => {
  const box = document.querySelector(${JSON.stringify(REQS)}); if (!box) return null;
  const heads = [...box.querySelectorAll('.shape-role-fold-head')].map((h) => {
    const ic = h.querySelector(':scope > .plan-check-icon');
    return { role: h.dataset.role, name: h.querySelector('.shape-role-fold-name > :first-child')?.textContent || '',
      icon: ic ? { role: ic.getAttribute('role'), label: ic.getAttribute('aria-label'), title: ic.getAttribute('title') } : null,
      met: !!h.querySelector(':scope > .plan-check-mark.ok'), expanded: h.getAttribute('aria-expanded'),
      summary: h.querySelector('.plan-fold-text')?.textContent || '' };
  });
  return { heads, letterBoxes: box.querySelectorAll('.shape-role-fold-ic').length, plain: box.classList.contains('is-plain') };
})()`;
/** The tab's rows, every fold opened: ids, notes, the first cell after the icon column against the head name's x, and
 *  what passes the panel or the fold. */
const REQS_ROWS = `(() => {
  const box = document.querySelector(${JSON.stringify(REQS)}); if (!box) return null;
  for (const h of box.querySelectorAll('.shape-role-fold-head[aria-expanded="false"]')) h.click();
  const se = document.scrollingElement; const panel = box.getBoundingClientRect();
  const folds = [...box.querySelectorAll('.shape-role-fold')].map((f) => {
    const fr = f.getBoundingClientRect();
    const nameX = Math.round(f.querySelector('.shape-role-fold-name').getBoundingClientRect().left);
    const rows = [...f.querySelectorAll('.plan-checks > .plan-check-row')].filter((r) => r.offsetParent).map((r) => {
      const first = r.querySelector(':scope > .plan-check-icon')?.nextElementSibling;
      const note = r.querySelector(':scope > .plan-check-detail'); const nr = note ? note.getBoundingClientRect() : null;
      const a = note ? note.querySelector('a.rd-fact-link') : null;
      return { key: r.dataset.key, ids: r.querySelectorAll('.plan-check-id').length, firstX: first ? Math.round(first.getBoundingClientRect().left) : null,
        note: note ? note.textContent : null, link: a ? a.textContent : null, linkFirst: !!a && note.firstElementChild === a,
        noteInside: !nr || (nr.left >= fr.left - 1 && nr.right <= fr.right + 1), fits: r.scrollWidth <= r.clientWidth };
    });
    return { role: f.querySelector('.shape-role-fold-head').dataset.role, nameX, inside: fr.left >= panel.left - 1 && fr.right <= panel.right + 1, rows };
  });
  return { folds, scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
})()`;
const ALL_MET = /^(\d+) · \1 met · 0 open$/;
async function reqsCell(name, id, w = WIDE) {
  for (const theme of THEMES) {
    await width(w);
    await goReqs(id, theme); await quiet();
    await scrollTo(REQS);
    const h = await ev(REQS_HEADS);
    await shot(`${name}-${theme}`);
    const r = await ev(REQS_ROWS);
    results.measures.push({ cell: name, theme, width: w, heads: h, rows: r });
    const at = `${name} ${theme} ${w}px`;
    if (!check(h && r && h.heads.length > 0, `${at}: the Requirements tab's folds`)) continue;
    check(h.heads.every((x) => x.icon && x.icon.role === 'img' && x.icon.label === x.name && x.icon.title === x.name),
      `${at}: every head's icon is an image whose aria-label and title equal the visible name (${h.heads.map((x) => `${x.name}=${x.icon?.label}`).join(', ')})`);
    check(h.letterBoxes === 0, `${at}: no .shape-role-fold-ic letter box`);
    const met = h.heads.filter((x) => x.met);
    check(met.every((x) => x.expanded === 'false' && ALL_MET.test(x.summary)), `${at}: each all-met fold is shut and reads "{n} · {n} met · 0 open" (${met.map((x) => `${x.name} ${x.expanded} "${x.summary}"`).join(', ') || 'none'})`);
    check(h.heads.every((x) => / · \d+ open$/.test(x.summary)), `${at}: every summary ends with its open count (${h.heads.map((x) => x.summary).join(' | ')})`);
    const rows = r.folds.flatMap((f) => f.rows);
    check(rows.every((x) => x.ids === (h.plain ? 0 : 1)), `${at}: ${h.plain ? 'plain: no .plan-check-id' : 'technical: one .plan-check-id per row'}`);
    check(r.folds.every((f) => f.rows.every((x) => x.firstX != null && Math.abs(x.firstX - f.nameX) <= 1)),
      `${at}: the first cell after the icon column starts at the head name's x (${r.folds.map((f) => `${f.role} ${f.nameX}/${f.rows.map((x) => x.firstX).join(',')}`).join('; ')})`);
    check(rows.filter((x) => x.link).every((x) => x.linkFirst && /^run \d+$/.test(x.link) && x.note.startsWith(`${x.link} `) && !x.note.startsWith(`${x.link} ·`)),
      `${at}: a run's note is the run link then its word, no dot (${rows.filter((x) => x.link).map((x) => x.note).join(' | ') || 'no linked note'})`);
    const waiting = rows.filter((x) => /^waiting for you to confirm/.test(x.note || ''));
    check(waiting.every((x) => x.note === 'waiting for you to confirm'), `${at}: a waiting row names no role (${waiting.map((x) => x.note).join(' | ') || 'none'})`);
    if (w === NARROW) {
      check(waiting.length > 0, `${at}: the cell has a waiting row, so the longest note is measured`);
      check(r.scrollWidth <= r.clientWidth, `${at}: the page does not scroll sideways (scrollWidth ${r.scrollWidth} <= clientWidth ${r.clientWidth})`);
      check(r.folds.every((f) => f.inside) && rows.every((x) => x.fits && x.noteInside),
        `${at}: every fold inside the panel, every row's scrollWidth within its clientWidth, every plan-check-detail inside its fold`);
    }
  }
}
await reqsCell('reqs-ship', IDS.ship);
await reqsCell('reqs-building', IDS.roles);
await reqsCell('reqs-narrow', IDS.ship, NARROW);

// ---- the 360px R-ux-5 sweep (technical wording first; the plain Ship card after the Product lead below).
const INSIDE = `(sel, cardSel) => {
  const n = document.querySelector(sel); if (!n || !n.offsetParent) return { found: false };
  const c = cardSel ? n.closest(cardSel) || document.querySelector(cardSel) : null;
  const r = n.getBoundingClientRect(); const se = document.scrollingElement;
  const cr = c ? c.getBoundingClientRect() : { left: 0, right: se.clientWidth };
  return { found: true, inside: r.left >= cr.left - 1 && r.right <= cr.right + 1, left: Math.round(r.left), right: Math.round(r.right),
    cardLeft: Math.round(cr.left), cardRight: Math.round(cr.right), scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
}`;
async function part(name, page, theme, sel, cardSel, extra = null) {
  const m = await ev(`(${INSIDE})(${JSON.stringify(sel)}, ${JSON.stringify(cardSel)})`);
  const more = extra ? await ev(extra) : null;
  const pass = !!m.found && m.inside && m.scrollWidth <= m.clientWidth && (!more || more.pass !== false);
  const measure = m.found ? `${m.left}–${m.right} in ${m.cardLeft}–${m.cardRight}; scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth}${more ? `; ${more.what}` : ''}` : 'not found';
  results.sweep.push({ part: name, page, theme, measure, pass });
  check(pass, `360 ${theme} ${name}: ${measure}`);
}
// The Start card's Effort picker: the real renderCareStart in a .qpanel over the app (tools/verify-effort-line-cdp.mjs).
const START_MOUNT = `(async () => {
  const { renderCareStart } = await import('/shape/proposal.mjs');
  document.getElementById('ship-proof-start')?.remove();
  const host = document.createElement('div'); host.id = 'ship-proof-start';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:auto;background:var(--bg);padding:24px 0;';
  const wrap = document.createElement('div'); wrap.style.cssText = 'max-width:640px;margin:0 auto;padding:0 12px;';
  const panel = document.createElement('div'); panel.className = 'qpanel';
  wrap.appendChild(panel); host.appendChild(wrap); document.body.appendChild(host);
  const care = { size: 'large', facts: { touches: ['payments'], requirements: 8, subsystems: [], screens: false, size: 'large' },
    pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' }, estimateCap: null, history: {},
    positions: { lean: { description: 'One fix cycle.', estimate: null }, balanced: { description: 'Two fix cycles.', estimate: null }, thorough: { description: 'Three fix cycles.', estimate: null } },
    names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null };
  renderCareStart(document, { id: 'care-1', kind: 'care', care }, { submit: () => true }).render(panel);
  return true;
})()`;
const HEAD = `(() => { const b = document.querySelector('${PAGE} .gpage-card [data-act="next-main"]'); const d = document.querySelector('${PAGE} .gpage-card .run-status-detail');
  if (!b || !d) return { pass: false, what: 'no head main or detail line' };
  const bt = b.getBoundingClientRect().top; const db = d.getBoundingClientRect().bottom;
  return { pass: bt >= db - 1, what: 'main top ' + Math.round(bt) + ' >= detail bottom ' + Math.round(db) }; })()`;
const EFFORT_LABELS = `(() => { const c = document.querySelector('${PAGE} .gpage-card').getBoundingClientRect();
  const ls = [...document.querySelectorAll('${PAGE} .gpage-card .effort-line :is(.effort-label, .effort-word, .effort-end)')].filter((n) => n.offsetParent);
  const out = ls.filter((n) => { const r = n.getBoundingClientRect(); return r.left < c.left - 1 || r.right > c.right + 1; });
  return { pass: out.length === 0, what: ls.length + ' Effort labels, ' + out.length + ' outside' }; })()`;
const TABS = `(() => { const t = document.querySelector('${PAGE} .gpage-tabs'); return { pass: true, what: 'strip scrollWidth ' + t.scrollWidth + ' (own width ' + t.clientWidth + ')' }; })()`;
const SHIP_ROWS = (sel) => `(() => { const c = document.querySelector(${JSON.stringify(sel)}); if (!c) return { pass: false, what: 'no card' };
  const cr = c.getBoundingClientRect(); const rows = [...c.querySelectorAll('.plan-check-row, .ask-shipcard-ctl')].filter((r) => r.offsetParent);
  const out = rows.filter((r) => { const x = r.getBoundingClientRect(); return x.left < cr.left - 1 || x.right > cr.right + 1; });
  const name = (n) => { const r = n.getBoundingClientRect(); return (n.closest('[data-act]') ? '' : '') + n.className.split(' ').at(-1) + ' ' + Math.round(r.left) + '–' + Math.round(r.right) + ' ' + (n.textContent || '').trim().slice(0, 24); };
  return { pass: out.length === 0, what: rows.length + ' rows, ' + out.length + ' outside' + (out.length ? ' (' + out.map(name).join('; ') + ')' : '') }; })()`;
/** The Overview card at a set width (the viewport offset measured at 360px): tiles 2 × 2 and roles in one column at 520,
 *  the label rows' labels above their values at 420. */
async function overviewCard(theme, id) {
  await width(NARROW); await sleep(300);
  const offset = NARROW - await ev(`Math.round(document.querySelector('${PAGE} .gpage-card').getBoundingClientRect().width)`);
  for (const card of [CARD_NARROW, TILE_CARD]) {
    await width(card + offset); await sleep(300);
    const m = await ev(`(() => { const c = document.querySelector('${PAGE} .gpage-card');
      const tiles = [...c.querySelectorAll('.gpage-tiles .rd-stats > div')].map((t) => t.getBoundingClientRect());
      const roles = [...c.querySelectorAll('button.ov-role')].map((b) => Math.round(b.getBoundingClientRect().left));
      const above = [...c.querySelectorAll(':scope > .gpage-labels > .rd-kv-row:not([hidden])')].map((r) =>
        r.querySelector('.rd-kv-k').getBoundingClientRect().bottom <= r.querySelector('.rd-kv-v').getBoundingClientRect().top + 1);
      return { card: Math.round(c.getBoundingClientRect().width), rows: new Set(tiles.map((t) => Math.round(t.top))).size,
        cols: new Set(tiles.map((t) => Math.round(t.left))).size, roleCols: new Set(roles).size, roles: roles.length, above }; })()`);
    const pass = card === CARD_NARROW ? m.rows === 2 && m.cols === 2 && (m.roles === 0 || m.roleCols === 1) : m.above.length > 0 && m.above.every(Boolean);
    const what = card === CARD_NARROW ? `card ${m.card}px: tiles ${m.rows} × ${m.cols}, roles in ${m.roleCols} column(s)` : `card ${m.card}px: labels above values ${JSON.stringify(m.above)}`;
    results.sweep.push({ part: card === CARD_NARROW ? 'Overview tiles and roles (520px card)' : 'Overview tile labels (420px card)', page: `#feature/${id}`, theme, measure: what, pass });
    check(pass, `${theme} ${what}`);
  }
  await width(NARROW); await sleep(200);
}
async function sweep(theme) {
  await width(NARROW); await setTheme(theme);
  // The Start card's Effort picker.
  await ev(START_MOUNT); await sleep(300);
  await part('Start card Effort picker', 'Start card (fixture)', theme, '#ship-proof-start .effort-line.is-picker', '.qpanel');
  await ev(`document.getElementById('ship-proof-start')?.remove(); 0`);
  // The Overview card of the feature at Ship: Effort line, tiles, roles, the status head, the tab strip.
  await ev(`location.hash=${JSON.stringify(`#feature/${IDS.ship}`)};0`);
  await waitFor(`!!document.querySelector('${PAGE} .gpage-card [data-act="next-main"]')`, `#feature/${IDS.ship}: the Overview card`);
  await quiet(); await ev('window.scrollTo(0, 0); 0');
  await part('Overview card', `#feature/${IDS.ship}`, theme, `${PAGE} .gpage-card`, null);
  await part('read-only Effort line', `#feature/${IDS.ship}`, theme, `${PAGE} .gpage-card .effort-line`, '.gpage-card', EFFORT_LABELS);
  await part('Overview tiles', `#feature/${IDS.ship}`, theme, `${PAGE} .gpage-card .gpage-tiles`, '.gpage-card');
  await part('Overview roles', `#feature/${IDS.ship}`, theme, `${PAGE} .gpage-card button.ov-role`, '.gpage-card');
  await part('status head', `#feature/${IDS.ship}`, theme, `${PAGE} .gpage-card [data-act="next-main"]`, '.gpage-card', HEAD);
  await part('feature tab strip', `#feature/${IDS.ship}`, theme, `${PAGE} .gpage-tabs`, null, TABS);
  if (theme === 'light') await overviewCard(theme, IDS.ship);
  // The open stop and the stop list (run 4's plan question).
  await ev(`location.hash=${JSON.stringify(`#feature/${IDS.roles}`)};0`);
  await waitFor(`!!document.querySelector('${PAGE} ol.chat-rc-stops')`, `#feature/${IDS.roles}: the stop list`);
  await quiet(); await scrollTo(`${PAGE} ol.chat-rc-stops`);
  await part('stop list', `#feature/${IDS.roles}`, theme, `${PAGE} ol.chat-rc-stops`, '.gpage');
  await ev(`(() => { const b = document.querySelector('${PAGE} ol.chat-rc-stops .chat-rc-stop-line button, ${PAGE} ol.chat-rc-stops button'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return 0; })()`);
  await sleep(400);
  await part('open stop', `#feature/${IDS.roles}`, theme, `${PAGE} ol.chat-rc-stops .chat-rc-stop-line`, '.gpage');
  // The chat card's stop and its Ship card.
  await open(`#chat/${CHAT.roles}`); await setTheme(theme);
  if (await waitFor(`!!document.querySelector('.chat-rc .chat-rc-stops')`, 'the chat card\'s stop', 15000)) {
    await scrollTo('.chat-rc .chat-rc-stops');
    await part('chat card stop', `#chat/${CHAT.roles}`, theme, '.chat-rc .chat-rc-stops', '.chat-rc');
  }
  await open(`#chat/${CHAT.ship}`); await setTheme(theme);
  if (await waitFor(`!!document.querySelector('.chat-rc-ship [data-ship-card]')`, 'the chat card\'s Ship card', 15000)) {
    await scrollTo('.chat-rc-ship');
    await part('chat card Ship card', `#chat/${CHAT.ship}`, theme, '.chat-rc-ship [data-ship-card]', '.chat-rc', SHIP_ROWS('.chat-rc-ship [data-ship-card]'));
  }
  // The Runs list feature row.
  await ev('location.hash="#runs";0');
  await sleep(400);
  // The slide layout reopens the last feature page over the list: go back to the list first.
  await ev(`(() => { const b = [...document.querySelectorAll('.runs-shell.pane-open :is(.rd-back, .hd-back, .gpage-back)')].find((x) => x.offsetParent); if (b) b.click(); return 0; })()`);
  await sleep(400);
  if (await waitFor(`!!document.querySelector('.runs-item[data-row-key="chain:${IDS.ship}"]')`, 'the Runs list feature row', 15000)) {
    await scrollTo(`.runs-item[data-row-key="chain:${IDS.ship}"]`);
    await part('Runs list feature row', '#runs', theme, `.runs-item[data-row-key="chain:${IDS.ship}"]`, null);
  }
  // The Ship card: to mark, with the reason field open, and ready.
  for (const [name, id, prep] of [['Ship card to mark', IDS.ship, null],
    ['Ship card reason open', IDS.ship, `(() => { document.querySelector('${SHIP} [data-act="ship-mark-${MARKS[1][0]}-dropped"]')?.click(); return 0; })()`],
    ['Ship card ready', IDS.ready, null]]) {
    await goShip(id);
    if (prep) { await ev(prep); await sleep(300); }
    await quiet(); await scrollTo(SHIP);
    await part(name, `#feature/${id}/requirements`, theme, SHIP, null, SHIP_ROWS(SHIP));
    if (prep) await ev(`(() => { const i = document.querySelector('${SHIP} [data-act="ship-mark-${MARKS[1][0]}-text"]'); if (i) i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 0; })()`);
  }
}
for (const theme of THEMES) await sweep(theme);

// ---- the Product lead last, then a reload: plain wording (no id column) for the to-mark-product cell, its card
// widths and the plain Ship card at 360px.
await post('PUT', '/api/answerer', { lead: 'product' });
await width(WIDE); await setTheme('light');
await open(`#feature/${IDS.ship}/requirements`);
await waitFor(`!!document.querySelector(${JSON.stringify(`${SHIP} .ask-shipcard-confirmed.is-plain`)})`, 'the plain Ship card (is-plain)', 20000);
await proveCardWidths('plain');
await cell('to-mark-product', IDS.ship);
for (const theme of THEMES) {
  await width(NARROW); await setTheme(theme);
  await goShip(IDS.ship); await quiet(); await scrollTo(SHIP);
  await part('Ship card to mark (plain)', `#feature/${IDS.ship}/requirements`, theme, SHIP, null, SHIP_ROWS(SHIP));
}
await reqsCell('reqs-plain', IDS.ship);
check(errors.length === 0, `no page exceptions (${errors.slice(0, 3).join(' | ')})`);

// ---- the proof: each shot beside its still, and the sweep.
const still = (name, theme) => `${STILLS ? `${STILLS}/` : ''}F-ship-${name}-${theme}.png`;
const shotRows = ['to-mark', 'to-mark-product', 'not-met-reason', 'checked-open', 'narrow']
  .flatMap((name) => THEMES.map((theme) => `| ${name} | ${theme} | ${name === 'narrow' ? PHONE : WIDE} | ship-card-${name}-${theme}.png | ${still(name, theme)} |`));
// Slice 22: the mock draws Fix now beside an open note only in its one-fix-now still.
const STILL_OF = { 'notes-fix-and-open': 'notes-one-fix-now' };
const noteStill = (cell, theme, name = STILL_OF[cell] || cell) => `${STILLS ? `${STILLS}/` : ''}H-notes-${name.replace(/^notes-/, '')}-${theme}.png`;
const noteRows = NOTE_CELLS.flatMap((name) => [WIDE, NARROW].flatMap((w) => THEMES.map((theme) => `| ${name} | ${theme} | ${w} | ship-card-${name}-${w}-${theme}.png | ${noteStill(name, theme)} |`)));
const jRows = J_CELLS.flatMap((name) => THEMES.map((theme) => `| ${name} | ${theme} | ${name === 'notes-narrow-keyboard' ? NARROW : name === 'notes-long-short' ? `${WIDE}, ${NARROW}` : WIDE} | ship-card-${name}${name === 'notes-long-short' ? `-${WIDE}` : ''}-${theme}.png | ${STILLS ? `${STILLS}/` : ''}wave6-verifier-notes-${theme}.png |`));
const reqStill = (name, theme) => `${STILLS ? `${STILLS}/` : ''}F-requirements-tab-${name === 'reqs-building' ? 'building' : 'ship'}-${theme}.png`;
const reqRows = ['reqs-ship', 'reqs-building', 'reqs-plain', 'reqs-narrow']
  .flatMap((name) => THEMES.map((theme) => `| ${name} | ${theme} | ${name === 'reqs-narrow' ? NARROW : WIDE} | ship-card-${name}-${theme}.png | ${reqStill(name, theme)} |`));
const md = ['# Ship card proof', '', `Verdict: ${failed ? `FAIL (${failed})` : 'pass'} · ${new Date().toISOString()} · Expert`, '',
  '| Cell | Theme | Width | App shot | Still |', '|---|---|---|---|---|', ...shotRows, ...noteRows, ...jRows, ...reqRows, '',
  '## Recorded differences from the F-requirements-tab stills', '',
  '- The comparison is of parts, order, words and layout, not of the mock\'s sample content (its feature, names and numbers).',
  '- Every fold summary ends with its open count, "· 0 open" included (the acceptance); the still leaves it out on an all-met role.',
  '- The notes line up on their right edge (each row is its own grid, no subgrid); the still lines them up on the left.', '',
  '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'ship-card-proof.md'), md.join('\n'));
const sweepMd = ['# 360px sweep (R-ux-5)', '', '| Part | Page | Theme | Measure | Pass |', '|---|---|---|---|---|',
  ...results.sweep.map((s) => `| ${s.part} | ${s.page} | ${s.theme} | ${s.measure} | ${s.pass ? 'pass' : 'FAIL'} |`), '',
  'Known gap: a plain-lead Ship card blocked by an unowned requirement shows the server\'s reason as Create\'s tooltip, and that reason names the requirement id (plan Decision 4).', ''];
await writeFile(path.join(SHOTS, 'narrow-sweep.md'), sweepMd.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(`${failed ? `FAIL ${failed}` : 'PASS'} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
