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
// Slice 8: then the other run stops of brief D7, one scenario each (RUN_SCENARIOS), light and dark at 1280px and 360px,
// each measured inside the container that draws it: the question stops in the feature page's open stop (`.qpanel`), the
// held and stopped runs in a Chat feature card's controls, the failed run on its stop line. Each shot is paired with its
// D-run-{scenario}-{theme} still (shots/ of the mock) in stop-anatomy-proof.md; nothing compares pixels.
// Slice 9: then the twelve step rows of D7 (STEP_SCENARIOS: Start, Requirements, Prototype, Split), each seeded as run 3's
// pending ask (a Care, a Requirements plan with `smallRuns`, a Prototype and a Split plan with `smallRuns`), on the feature
// page in light and dark at 1280px and 360px; the Split also on the Chat card, the run page and the run panel at 1280px
// light, and once with its ⋯ opened. Per shot: title, primaries, Then, other, the ⋯ items, the off button's AX
// description, every part inside its card and no horizontal scroll; each shot is paired with its still by name.
// Run 10: then the Verifier's two stops (VERIFIER_SCENARIOS): its gap question on the Verifier run's page (gap-fix as
// Worca picks it, gap-ship with the reason still blank, so the main is off with its reason, gap-change), and its halted
// check (a Verifier ticket that failed) in a Chat feature card's controls; and D6, a stopped run's page and run panel,
// whose `.stop-home` line names the stop with one link and no buttons. Light and dark at 1280px and 360px, each paired
// with its D-verifier-* / D-run-stopped / D-stop-on-run-* still; the proof's notes list the recorded differences.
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
const { createSliceFeature, setClashHold } = await imp('../src/core/shape/features.mjs');
const askStore = await imp('../src/core/ask/store.mjs');
const { normalizeOutline } = await imp('../src/shared/shape/slices.mjs');
const { planStop, gateStop } = await imp('../src/shared/shape/run-stops.mjs');
const { describeStop, heldRunStop, stoppedRunStop } = await imp('../src/shared/shape/stop-description.mjs');
const { careStepStop, requirementsStepStop, prototypeStepStop, splitStepStop } = await imp('../src/shared/shape/step-stops.mjs');
const { verifyStop, verifierStoppedStop } = await imp('../src/shared/shape/verifier.mjs');
const { startVerifyCheck } = await imp('../src/core/shape/verifier.mjs');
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
// ---- slice 8: one marked feature per held or stopped scenario, each shown on a Chat feature card (its thread's progress
// card on the feature's first run). Run 1 is done; `states` are runs 2…: done, stopped, a failed ticket, or a ticket
// left scheduled (held: "Ask before each run" is on, and the clash scenario also carries the clash hold).
const CLASH_REASON = 'runs 2 and 3 clash in src/a.mjs';
function seedFeature(name, states, { approveEach = false } = {}) {
  const pid = (n) => `stopa-${name}-${n}`;
  const titles = [1, ...states].map((_, i) => `Charts ${name.replace(/-/g, ' ')} part ${i + 1}`);
  const reqs = titles.map((_, i) => `R-po-${i + 11}`);
  const outline = normalizeOutline({ why: 'Charts open for their viewers.', leftOut: [], slices: titles.map((title, i) => ({ id: `s${i + 1}`,
    title, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [], acceptance: [`ok ${i + 1}`], dependsOn: [], estimate: 'medium', requirements: [reqs[i]] })) },
  { agreed: reqs.map((id, i) => ({ id, text: `${titles[i]} works` })), smallRuns: true }).outline;
  pipeline(pid(1), 'done', titles[0], { source: 'main', feature: `feat/${pid(1)}` });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), pid(1));
  const f = createSliceFeature({ pipelineId: pid(1), projectDir: proj, title: `Charts ${name}`, outline, approveEach,
    perspectives: ['product', 'architect'], workflowId: 'wf_shape', smallRuns: true });
  const ticketOf = (n) => getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(f.id, n).ticket_id;
  states.forEach((state, i) => {
    const n = i + 2;
    if (state === 'done' || state === 'stopped') {
      pipeline(pid(n), state, titles[n - 1], { source: `feat/${pid(n - 1)}`, feature: `feat/${pid(n)}` });
      getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(pid(n), ticketOf(n));
    } else if (state === 'failed') getDb().prepare("UPDATE scheduled_runs SET status = 'failed', fail_reason = 'the run could not start' WHERE id = ?").run(ticketOf(n));
  });
  const thread = askStore.createThread({ title: `Charts ${name}` });
  const cardId = askStore.newAskId('card');
  askStore.appendMessage(thread.id, { role: 'assistant', status: 'done', text: `Charts ${name}.`, blocks: [{ kind: 'card', id: cardId, state: 'tracked',
    card: { type: 'progress', pipelineId: pid(1), runId: pid(1), projectKey: pkey, title: `Charts ${name}`, status: 'done' } }] });
  askStore.linkRun(thread.id, { runId: pid(1), cardId, pipelineId: pid(1), status: 'done' });
  return { feature: f, thread: thread.id, titles, ticketOf };
}
const HELD_CLASH = seedFeature('held-clash', ['done', 'done', 'scheduled'], { approveEach: true });
setClashHold(HELD_CLASH.ticketOf(4), { reason: CLASH_REASON, runs: [2, 3], files: ['src/a.mjs'], at: Date.now() });
const HELD_ASK = seedFeature('held-ask', ['scheduled'], { approveEach: true });
const STOPPED = seedFeature('stopped', ['stopped']);
const FAILED = seedFeature('stopped-failed', ['failed']);
// ---- run 10: the Verifier's halted check (its ticket failed before it ran: the check reads 'halted'), the Verifier's
// gap question on its own live run, and the stopped run of STOPPED as a live run (D6: its page and panel).
const VSTOP = seedFeature('verifier-stopped', ['done']);
const vcheck = startVerifyCheck(VSTOP.feature.id);
if (vcheck) getDb().prepare("UPDATE scheduled_runs SET status = 'failed', fail_reason = 'the check could not start' WHERE id = ?").run(vcheck.ticketId);
const GAPS = verifyStop({ gaps: [{ id: 'R-po-2', why: 'the CI send still prints the token on a retry' }], round: 1,
  texts: { 'R-po-2': `${TITLES[2]} works` } });
const VRUN_ID = 'run-sv000001';
pipeline('sv000001', 'running', 'Verifier · Secrets', { source: 'feat/sa3', feature: 'feat/sa3' });
const liveRun = (runId, pipelineId, status, title, nodeId, pendingQuestion) => {
  const orch = new EventEmitter();
  orch.state = { status, pipelineId, active: [], steps: [{ nodeId, status: status === 'running' ? 'start' : status }], shaping: { approved: null } };
  orch.getState = () => orch.state;
  for (const m of ['pause', 'stop', 'answer']) orch[m] = () => true;
  runs.set(runId, { id: runId, kind: 'run', pipelineId, title, status, events: [], pendingQuestion, projectDir: proj, startedAt: now, orch });
};
liveRun(VRUN_ID, 'sv000001', 'running', 'Verifier · Secrets', 'n_verify',
  { id: 'verify-gaps-1', kind: 'gate', nodeId: 'n_verify', executionId: 'x:n_verify:1', issues: [], stop: GAPS });
const D6_RUN_ID = 'run-stopa-stopped-2';
liveRun(D6_RUN_ID, 'stopa-stopped-2', 'stopped', STOPPED.titles[1], 'n_implement', null);

// The question stops: run 3 of the first feature asks each in turn (its pending question is swapped, then the page reloads).
const QSTOP = (stop, extra) => ({ executionId: `x:${stop.node || 'n_refine'}:2`, nodeId: stop.node || 'n_refine', stop, ...extra });
const REQ = { kind: 'requirement', title: 'Members only is too strict', detail: 'A shared chart link must open for a visitor.', requirements: ['R-po-2'] };
const CHANGE = { ...REQ, proposals: [{ id: 'R-po-2', from: `${TITLES[2]} works`, text: 'Anyone with the link opens the chart', landsAs: 'waiting', landsRun: 3 }] };
const ISSUES = [{ severity: 'major', title: 'Token leaks into the send log', detail: 'The CI send prints the token on a retry.' }];
const changeQ = QSTOP(planStop({ run: 3, concern: CHANGE, node: 'n_refine' }), { id: 'plan-n_refine-2', kind: 'plan', concern: CHANGE,
  plan: { nodeId: 'n_refine', port: 'plan', file: 'plan.md', round: 2, revisable: true } });
const keepQ = QSTOP(planStop({ run: 3, concern: REQ, node: 'n_refine' }), { id: 'plan-n_refine-3', kind: 'plan', concern: REQ,
  plan: { nodeId: 'n_refine', port: 'plan', file: 'plan.md', round: 3, revisable: true } });
const gateQ = QSTOP(gateStop({ run: 3, issues: ISSUES, fixCycles: 3, nodeId: 'n_review' }), { id: 'gate-n_review-1', kind: 'gate', issues: ISSUES });
const title = (f, n) => f.titles[n - 1];
const RUN_SCENARIOS = [
  { name: 'requirement-change', lead: 'architect', pq: changeQ, still: 'D-run-requirement-change' },
  { name: 'requirement-change-product', lead: 'product', pq: changeQ, still: 'D-run-requirement-change-product' },
  { name: 'requirement-no-text', lead: 'architect', pq: keepQ, still: 'D-run-requirement-no-text' },
  { name: 'objection', lead: 'architect', pq: gateQ, still: 'D-run-objection' },
  { name: 'held-clash', lead: 'architect', thread: HELD_CLASH.thread, box: '.chat-rc .chat-rc-factions .shape-feature-held',
    want: (plain) => describeStop(heldRunStop({ index: 4, reason: CLASH_REASON, runs: [2, 3] }), { plain, runTitle: title(HELD_CLASH, 4) }), still: 'D-run-held-clash' },
  { name: 'held-ask', lead: 'architect', thread: HELD_ASK.thread, box: '.chat-rc .chat-rc-factions .shape-feature-held',
    want: (plain) => describeStop(heldRunStop({ index: 2 }), { plain, runTitle: title(HELD_ASK, 2) }), still: null },
  { name: 'stopped', lead: 'architect', thread: STOPPED.thread, box: '.chat-rc .chat-rc-factions .stopa-block',
    want: (plain) => describeStop(stoppedRunStop({ index: 2, state: 'stopped' }, { rest: true }), { plain, runTitle: title(STOPPED, 2) }), still: 'D-run-stopped' },
  { name: 'stopped-failed', lead: 'architect', thread: FAILED.thread, box: '.chat-rc li.chat-rc-stop .chat-rc-stop-body .stopa-block',
    // Run 10 (D10): the failed line paints closed; the proof presses it open first.
    press: '.chat-rc li.chat-rc-stop button.chat-rc-stop-line[aria-expanded="false"]',
    want: (plain) => describeStop(stoppedRunStop({ index: 2, state: 'failed' }, { rest: true }), { plain, runTitle: title(FAILED, 2) }), still: 'D-run-stopped' },
];
const WHY_FIRST = 'Why it can ship as is first';
/** Each gap scenario: the pick pressed on the gap question (none: Worca's pick), and the description it should draw. */
const VERIFIER_SCENARIOS = [
  { name: 'gap-fix', pick: null, still: 'D-verifier-gap-fix', want: () => describeStop(GAPS, { picks: null }) },
  { name: 'gap-ship', pick: 'ship', still: 'D-verifier-gap-ship', want: () => describeStop(GAPS, { picks: { 'R-po-2': { answer: 'ship', text: '' } } }) },
  { name: 'gap-change', pick: 'change', still: 'D-verifier-gap-change',
    want: () => describeStop(GAPS, { picks: { 'R-po-2': { answer: 'change', text: `${TITLES[2]} works` } } }) },
  { name: 'stopped', thread: VSTOP.thread, still: 'D-verifier-stopped', want: () => describeStop(verifierStoppedStop({ state: 'halted' })) },
];
/** D6: the stopped run's page and its run panel. */
const D6_CELLS = [
  { name: 'run-page', hash: `#running/${D6_RUN_ID}`, root: '#run-detail, #hist-detail', still: 'D-stop-on-run-page' },
  { name: 'run-panel', hash: `#chat/new/run/${D6_RUN_ID}`, root: '[data-chat-panel]', still: 'D-stop-on-run-panel' },
];
/** The recorded differences against the stills (plan: "Recorded differences against the stills"). */
const RECORDED_DIFFERENCES = [
  'D-run-stopped: no closed "Run 5 stopped" line above the runs; the stopped stop draws as the controls\' block (a stopped run has no stop line today).',
  'D-verifier-gap-*, D-verifier-stopped: no closed "Verifier · 1 gap found" line; the stop is the open question (or the controls\' block) in its current slot.',
  'D-verifier-gap-ship (reason blank): no Then line while the main button is off; the reason is its tooltip and aria-description.',
  'D-run-stopped, D6 cells: a failed run\'s closed line reads "Run 2 failed", while its opened stop and the run page\'s stop line read "Your turn: run 2 stopped".',
  'D-stop-on-run-page, D-stop-on-run-panel: proven on a stopped run; a run that asks keeps its answer buttons there.',
];
// ---- slice 9: the step stops, each run 3's pending ask in turn; the Chat card surface is a thread tracking run 3.
const STEP_THREAD = askStore.createThread({ title: 'Secrets' });
{
  const cardId = askStore.newAskId('card');
  askStore.appendMessage(STEP_THREAD.id, { role: 'assistant', status: 'done', text: 'Secrets.', blocks: [{ kind: 'card', id: cardId, state: 'tracked',
    card: { type: 'progress', pipelineId: id(3), runId: RUN_ID, projectKey: pkey, title: RUN_TITLE, status: 'running' } }] });
  askStore.linkRun(STEP_THREAD.id, { runId: RUN_ID, cardId, pipelineId: id(3), status: 'running' });
}
const CARE = { size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: Object.fromEntries(['lean', 'balanced', 'thorough'].map((k) => [k, { description: `${k[0].toUpperCase()}${k.slice(1)} effort for this task` }])),
  estimateCap: null, history: {}, names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null };
const STEP_REQS = Array.from({ length: 16 }, (_, i) => ({ id: i < 4 ? `R-ux-${i + 1}` : `R-po-${i - 3}`, text: `The secret rule ${i + 1} holds` }));
const reqCriteria = (noExample = []) => {
  const items = STEP_REQS.map((r) => ({ id: r.id, label: `${r.id} · ${r.text}`, pass: true, example: noExample.includes(r.id) ? null : `case for ${r.id}` }));
  for (const rid of noExample) items.push({ id: rid, label: `${rid} · no example`, pass: false, code: 'no-example', detail: 'no example yet' });
  return { ok: !noExample.length, passed: STEP_REQS.length, total: items.length, items, criteria: STEP_REQS };
};
const reqAsk = (n, noExample) => ({ id: `req-proof-${n}`, kind: 'plan', nodeId: 'n_requirements', executionId: `x:n_requirements:${n}`,
  plan: { nodeId: 'n_requirements', port: 'plan', file: 'requirements.md', round: 1, revisable: true, smallRuns: true, decisions: [], criteria: reqCriteria(noExample) } });
const SCREEN_REQS = STEP_REQS.slice(0, 2);
const protoAsk = (n, prototype) => ({ id: `proto-proof-${n}`, kind: 'prototype', nodeId: 'n_prototype', executionId: `x:n_prototype:${n}`, prototype });
const OFFER = (primary) => ({ moment: 'offered', offer: { primary, menu: primary === 'skip' ? 'build' : 'skip', review: false }, requirements: SCREEN_REQS, screenIds: SCREEN_REQS.map((r) => r.id) });
const BUILT = { moment: 'built', offer: { primary: 'build', menu: 'skip', review: false }, costUsd: 0, findings: [],
  screens: SCREEN_REQS.map((r, i) => ({ section: `s${i}`, name: `Screen ${i + 1}`, ids: [r.id], pieces: [{ tag: 'h1', text: `Screen ${i + 1}` }] })) };
const REMARK = { moment: 'remark', remark: { id: 'R-ux-2', text: 'show the masked value',
  proposed: { text: 'The send log shows the secret masked', example: 'Retry: the log reads ****', was: 'The send log hides the secret' } } };
const SPLIT_AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((rid) => ({ id: rid, text: `text of ${rid}` }));
const splitOutline = (count, confirmed = []) => ({ why: 'Secrets never leave in a CI send.', agreed: SPLIT_AGREED, leftOut: [], confirmed,
  slices: Array.from({ length: count }, (_, i) => ({ id: `s${i + 1}`, title: `Secrets part ${i + 1}`, goal: `Make part ${i + 1} possible for people`, inScope: ['a'],
    outOfScope: ['b'], acceptance: ['GET /api/x returns 200'], dependsOn: i ? [`s${i}`] : [],
    requirements: count === 1 ? SPLIT_AGREED.map((a) => a.id) : count === 2 ? (i ? ['R-qa-1'] : ['R-po-1', 'R-po-2']) : [SPLIT_AGREED[i].id], estimate: 'medium' })) });
const OPEN_OBJECTION = { id: 'f2', severity: 'major', section: 'split', fix: 'Too many runs for one send check', status: 'open', ids: [] };
const splitAsk = (n, outline, open = []) => ({ id: `split-proof-${n}`, kind: 'plan', nodeId: 'n_plan', executionId: `x:n_plan:${n}`,
  plan: { nodeId: 'n_plan', port: 'plan', round: 1, revisable: true, outline, smallRuns: true, care: 'balanced', runSize: 3,
    requirements: SPLIT_AGREED.map((a) => ({ ...a, example: `example of ${a.id}`, role: 'Product' })),
    challenge: { roles: [{ key: 'devil', label: 'Challenger', findings: open }], challenger: true, rounds: 1, open: open.length } } });
const NO_EXAMPLE = '1 requirement has no example yet: ask for changes';
// `want` is the shared description of the same input; the Requirements Then names the prototype only with Design on, so
// either Then is accepted there (`thenAny`).
const STEP_SCENARIOS = [
  { name: 'start', pq: { id: 'care-proof-1', kind: 'care', nodeId: 'n_care', executionId: 'x:n_care:1', care: CARE }, still: 'B-effort-start-worca-pick',
    want: careStepStop({ care: CARE }) },
  { name: 'requirements', pq: reqAsk(1, []), still: 'D-requirements-agree', thenAny: true,
    want: requirementsStepStop({ agreed: 16, failing: 0, revisable: true, prototypeNext: true }) },
  { name: 'requirements', lead: 'product', pq: reqAsk(2, []), still: 'D-requirements-agree-product', thenAny: true,
    want: requirementsStepStop({ agreed: 16, failing: 0, revisable: true, prototypeNext: true }) },
  { name: 'requirements-fix', pq: reqAsk(3, ['R-po-1']), still: 'D-requirements-no-example', offOther: NO_EXAMPLE,
    want: requirementsStepStop({ agreed: 15, failing: 1, revisable: true, agreeOff: NO_EXAMPLE }) },
  { name: 'prototype-offered', pq: protoAsk(1, OFFER('build')), still: 'D-prototype-offered', menu: ['Stop'], want: prototypeStepStop(OFFER('build')) },
  { name: 'prototype-offered-lean', pq: protoAsk(2, OFFER('skip')), still: 'D-prototype-offered-lean', menu: ['Stop'], want: prototypeStepStop(OFFER('skip')) },
  { name: 'prototype-failed', pq: protoAsk(3, { moment: 'failed', findings: [{ role: 'design', text: 'the build timed out', objection: false }] }),
    still: 'D-prototype-failed', want: prototypeStepStop({ moment: 'failed' }) },
  { name: 'prototype-built', pq: protoAsk(4, BUILT), still: 'D-prototype-built', menu: ['Stop'], want: prototypeStepStop(BUILT) },
  { name: 'prototype-remark', pq: protoAsk(5, REMARK), still: 'D-prototype-change', menu: ['Stop'], want: prototypeStepStop(REMARK) },
  { name: 'prototype-remark', lead: 'product', pq: protoAsk(6, REMARK), still: 'D-prototype-change', menu: ['Stop'], want: prototypeStepStop(REMARK) },
  { name: 'split', pq: splitAsk(1, splitOutline(4)), still: 'D-split-approve', menu: ['Don\'t split (plan it as one)', 'Stop'],
    surfaces: ['chat-card', 'run-page', 'run-panel'], openMenu: true, want: splitStepStop({ n: 4, revisable: true }) },
  { name: 'split-objections', more: true, pq: splitAsk(2, splitOutline(4), [OPEN_OBJECTION]), still: 'D-split-objections',
    want: splitStepStop({ n: 4, objections: 1, revisable: true }) },
  { name: 'split-refused', more: true, pq: splitAsk(3, splitOutline(2, [{ id: 'R-sec-1', role: 'Legal' }])), still: 'D-split-refused',
    want: splitStepStop({ n: 2, refused: true, revisable: true }) },
  { name: 'split-one', more: true, pq: splitAsk(4, splitOutline(1)), still: 'D-split-one-run', want: splitStepStop({ n: 1, revisable: true }) },
];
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
// ---- slice 8: the other run stops, each in the container that draws it.
const BOX = (sc) => (sc.box ? `(() => { ${VIS} return vis(document.querySelectorAll(${JSON.stringify(sc.box)}))[0] || null; })()`
  : `(() => { const r = ${rowIn('feature-page')}; return r ? r.closest('.qpanel') : null; })()`);
const MEASURE_BOX = (sc) => `(() => { ${VIS}
  const box = ${BOX(sc)};
  const row = box.querySelector('.stopa-actions');
  const r = box.getBoundingClientRect();
  // Every part inside the block, and the block inside its card (a Chat card or the page) and the viewport.
  const card = (box.closest('.chat-rc') || box).getBoundingClientRect();
  const left = Math.max(r.left, card.left, 0); const right = Math.min(r.right, card.right, window.innerWidth);
  const parts = [box, box.querySelector('.ask-mcard-title'), ...box.querySelectorAll('.stopa-actions > *')].filter(Boolean);
  const out = parts.filter((p) => { const q = p.getBoundingClientRect(); return q.left < Math.max(card.left, 0) - 1 || q.right > Math.min(card.right, window.innerWidth) + 1
    || (p !== box && (q.left < left - 1 || q.right > right + 1)); }).map((p) => p.className || p.tagName);
  const se = document.scrollingElement;
  return { title: box.querySelector('.ask-mcard-title')?.textContent || null,
    primaries: vis(box.querySelectorAll('.btn-primary')).map((b) => b.textContent),
    order: row ? [...row.children].map((c) => [...c.classList].find((x) => x.startsWith('stopa-')) || c.tagName.toLowerCase()) : [],
    other: box.querySelector('.stopa-other')?.textContent || null, then: box.querySelector('.stopa-then')?.textContent || null,
    tiles: box.querySelectorAll('.qopt').length, outside: out, scrollWidth: se.scrollWidth, clientWidth: se.clientWidth }; })()`;
const runShots = [];
let lead = 'product';
for (const sc of RUN_SCENARIOS) {
  if (sc.pq) runs.get(RUN_ID).pendingQuestion = sc.pq;
  if (sc.lead !== lead) { await send('PUT', '/api/answerer', { lead: sc.lead }); lead = sc.lead; }
  const plain = sc.lead === 'product';
  const want = sc.pq ? describeStop(sc.pq.stop, { plain, runTitle: RUN_TITLE }) : sc.want(plain);
  for (const theme of THEMES) {
    for (const w of WIDTHS) {
      await width(w);
      const where = `scenario ${sc.name} ${theme} ${w}px`;
      turn += 1;
      if (sc.pq) {
        if (!(await reach('feature-page', theme))) { await shot(`stop-anatomy-run-${sc.name}-${theme}-${w}-missing.png`); continue; }
      } else {
        await open(`${base}/?s=${turn}#chat/${sc.thread}`);
        await ev(SKIP_WELCOME);
        await setTheme(theme);
      }
      if (sc.press && await waitFor(`(() => { ${VIS} return vis(document.querySelectorAll(${JSON.stringify(sc.press)})).length > 0; })()`, `${where}: the closed line`)) {
        await ev(`(() => { ${VIS} vis(document.querySelectorAll(${JSON.stringify(sc.press)}))[0].click(); return 0; })()`);
      }
      if (!(await waitFor(`(() => { const b = ${BOX(sc)}; return !!b && b.querySelector('.ask-mcard-title')?.textContent === ${JSON.stringify(want.title)}; })()`,
        `${where}: the ${plain ? 'plain' : 'technical'} title in its container`, 20000))) { await shot(`stop-anatomy-run-${sc.name}-${theme}-${w}-missing.png`); continue; }
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE_BOX(sc));
      results.measures.push({ scenario: sc.name, theme, width: w, ...m });
      check(m.primaries.length === 1 && m.primaries[0] === want.main.label, `${where}: exactly one visible primary, the main (${JSON.stringify(m.primaries)})`);
      check(m.other === (want.other ? want.other.label : null), `${where}: the other button (${m.other})`);
      check(m.then === (want.then ? `Then: ${want.then}` : null), `${where}: the Then line (${m.then})`);
      check(m.tiles === 0, `${where}: no option tiles (${m.tiles})`);
      check(m.outside.length === 0, `${where}: every part inside its container and its card (${m.outside.join(', ')})`);
      if (w === 360) check(m.scrollWidth <= m.clientWidth, `${where}: no horizontal scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      if (plain) {
        const words = [m.title, want.main.label, m.then, m.other].filter(Boolean).join(' | ');
        check(!/\brun \d/i.test(words) && !/R-[a-z]+-\d/.test(words), `${where}: no run number and no requirement id (${words})`);
      }
      await ev(`(() => { ${BOX(sc)}?.scrollIntoView({ block: 'center' }); return 0; })()`);
      await sleep(200);
      runShots.push({ sc, theme, w, file: await shot(`stop-anatomy-run-${sc.name}-${theme}-${w}.png`) });
    }
  }
}
// ---- run 10: the Verifier's stops. The gap question on the Verifier run's page: its block is the step card that holds
// the gaps panel; the halted check in the Chat feature card's controls.
const VBOX = (sc) => (sc.thread ? `(() => { ${VIS} return vis(document.querySelectorAll('.chat-rc .chat-rc-factions .stopa-block'))[0] || null; })()`
  : `(() => { ${VIS} const g = vis(document.querySelectorAll('#run-detail .qpanel[data-kind="gaps"]'))[0]; let b = g;
    while (b && !b.querySelector('.ask-mcard-title')) b = b.parentElement; return b || null; })()`);
const MEASURE_VBOX = (sc) => `(() => { ${VIS}
  const box = ${VBOX(sc)}; const main = box.querySelector('.stopa-main'); const se = document.scrollingElement;
  return { title: box.querySelector('.ask-mcard-title')?.textContent || null, primaries: vis(box.querySelectorAll('.btn-primary')).map((b) => b.textContent),
    main: main ? { label: main.textContent, off: main.getAttribute('aria-disabled') === 'true', disabled: main.disabled, tab: main.tabIndex,
      title: main.getAttribute('title'), desc: main.getAttribute('aria-description') } : null,
    then: box.querySelector('.stopa-then')?.textContent || null, others: box.querySelectorAll('.stopa-other').length,
    visibleReason: ${JSON.stringify(WHY_FIRST)} && box.textContent.includes(${JSON.stringify(WHY_FIRST)}),
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth }; })()`;
const verifierShots = [];
if (lead !== 'architect') { await send('PUT', '/api/answerer', { lead: 'architect' }); lead = 'architect'; }
check(!!vcheck, 'the halted Verifier check is seeded (startVerifyCheck, then its ticket failed)');
for (const sc of VERIFIER_SCENARIOS) {
  const want = sc.want();
  for (const theme of THEMES) {
    for (const w of WIDTHS) {
      await width(w);
      const where = `verifier ${sc.name} ${theme} ${w}px`;
      turn += 1;
      await open(`${base}/?s=${turn}${sc.thread ? `#chat/${sc.thread}` : `#running/${VRUN_ID}`}`);
      await ev(SKIP_WELCOME);
      await setTheme(theme);
      if (!(await waitFor(`!!${VBOX(sc)}`, `${where}: the stop`))) { await shot(`stop-anatomy-verifier-${sc.name}-${theme}-${w}-missing.png`); continue; }
      if (sc.pick) await ev(`(() => { const t = ${VBOX(sc)}.querySelector('.qopt[data-value="${sc.pick}"]'); if (t) t.click(); return 0; })()`);
      if (!(await waitFor(`(${VBOX(sc)})?.querySelector('.stopa-main')?.textContent === ${JSON.stringify(want.main.label)}`, `${where}: the main "${want.main.label}"`))) {
        await shot(`stop-anatomy-verifier-${sc.name}-${theme}-${w}-missing.png`); continue;
      }
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE_VBOX(sc));
      results.measures.push({ scenario: `verifier-${sc.name}`, theme, width: w, ...m });
      check(m.title === want.title, `${where}: the title (${m.title})`);
      check(m.primaries.length === 1 && m.primaries[0] === want.main.label, `${where}: exactly one visible primary, the main (${JSON.stringify(m.primaries)})`);
      check(m.others === 0, `${where}: no other button`);
      check(m.then === (want.then ? `Then: ${want.then}` : null), `${where}: the Then line (${m.then})`);
      if (want.offReason) {
        check(m.main.off && !m.main.disabled && m.main.tab >= 0 && m.main.title === want.offReason && m.main.desc === want.offReason,
          `${where}: the off main is aria-disabled, reachable, with "${want.offReason}" as tooltip and aria-description`);
        check(!m.visibleReason, `${where}: no visible reason line`);
      } else check(!m.main.off && !m.main.disabled, `${where}: the main is on`);
      if (w === 360) check(m.scrollWidth <= m.clientWidth, `${where}: no horizontal scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      await ev(`(() => { ${VBOX(sc)}?.scrollIntoView({ block: 'center' }); return 0; })()`);
      await sleep(200);
      verifierShots.push({ name: `verifier ${sc.name}`, theme, w, still: sc.still, file: await shot(`stop-anatomy-verifier-${sc.name}-${theme}-${w}.png`) });
    }
  }
}
// ---- run 10 (D6): a stopped run's page and panel name the stop once, with one link and no buttons.
const D6_TITLE = describeStop(stoppedRunStop({ index: 2, state: 'stopped' }), { runTitle: STOPPED.titles[1] }).title;
// The root is the one holding a visible line: a full-screen panel is fixed, so the root itself has no offsetParent.
const D6_ROOT = (cell) => `[...document.querySelectorAll(${JSON.stringify(cell.root)})].find((r) => vis(r.querySelectorAll('.stop-home')).length)`;
const D6_LINE = (cell) => `(() => { ${VIS} const root = ${D6_ROOT(cell)};
  return root ? vis(root.querySelectorAll('.stop-home'))[0] || null : null; })()`;
const MEASURE_D6 = (cell) => `(() => { ${VIS} const root = ${D6_ROOT(cell)};
  const lines = vis(root.querySelectorAll('.stop-home')); const line = lines[0]; const se = document.scrollingElement;
  const links = [...line.querySelectorAll('a.rd-fact-link')];
  return { lines: lines.length, text: line.textContent, links: links.map((a) => ({ href: a.getAttribute('href'), text: a.textContent })),
    buttons: line.querySelectorAll('button, input, textarea, select').length,
    controls: root.querySelectorAll('.stopa-actions, .stopa-main, .stopa-other, .qopt').length,
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth }; })()`;
for (const cell of D6_CELLS) {
  for (const theme of THEMES) {
    for (const w of WIDTHS) {
      await width(w);
      const where = `D6 ${cell.name} ${theme} ${w}px`;
      turn += 1;
      await open(`${base}/?s=${turn}${cell.hash}`);
      await ev(SKIP_WELCOME);
      await setTheme(theme);
      // A settled run's page can redirect to its saved page: the stop line is then in its Details › Overview.
      if (!(await ev(`!!${D6_LINE(cell)}`)) && /^#history\//.test(await ev('location.hash'))) {
        await sleep(1500);
        if (!(await ev(`!!${D6_LINE(cell)}`))) await ev(`(() => { if (!/\/details/.test(location.hash)) location.hash += '/details/overview'; return 0; })()`);
      }
      if (!(await waitFor(`!!${D6_LINE(cell)}`, `${where}: the stop line`))) { await shot(`stop-anatomy-d6-${cell.name}-${theme}-${w}-missing.png`); continue; }
      await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); document.activeElement?.blur?.(); 0');
      await sleep(300);
      const m = await ev(MEASURE_D6(cell));
      results.measures.push({ scenario: `d6-${cell.name}`, theme, width: w, ...m });
      check(m.lines === 1 && m.text.includes(D6_TITLE), `${where}: one .stop-home naming "${D6_TITLE}" (${m.text})`);
      check(m.links.length === 1 && m.links[0].href === `#chat/${STOPPED.thread}`, `${where}: one rd-fact-link to the feature's card (${JSON.stringify(m.links)})`);
      check(m.buttons === 0 && m.controls === 0, `${where}: no buttons and no answer controls (${m.buttons}, ${m.controls})`);
      if (w === 360) check(m.scrollWidth <= m.clientWidth, `${where}: no horizontal scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
      await ev(`(() => { ${D6_LINE(cell)}?.scrollIntoView({ block: 'center' }); return 0; })()`);
      await sleep(200);
      verifierShots.push({ name: `D6 ${cell.name}`, theme, w, still: cell.still, file: await shot(`stop-anatomy-d6-${cell.name}-${theme}-${w}.png`) });
    }
  }
}
// ---- slice 9: the step stops, in the card that draws them.
const STEP_ROOT = { 'feature-page': '#group-detail .gpage', 'chat-card': '.chat-rc', 'run-page': '#run-detail .rd-questions',
  'run-panel': '[data-chat-panel] .crp-host > .rd' };
const STEP_HASH = { 'feature-page': `#feature/${feature.id}`, 'chat-card': `#chat/${STEP_THREAD.id}`, 'run-page': `#running/${RUN_ID}`, 'run-panel': `#chat/new/run/${RUN_ID}` };
const stepRow = (surface) => `(() => { ${VIS} const roots = vis(document.querySelectorAll(${JSON.stringify(STEP_ROOT[surface])}));
  for (const r of roots) { const row = vis(r.querySelectorAll('.qpanel .stopa-actions'))[0]; if (row) return row; } return null; })()`;
const MEASURE_STEP = (surface) => `(() => { ${VIS}
  const row = ${stepRow(surface)};
  const panel = row.closest('.qpanel');
  const card = (panel.closest('.chat-rc') || panel).getBoundingClientRect();
  const parts = [panel.querySelector('.ask-mcard-title'), ...row.children].filter(Boolean);
  const outside = parts.filter((p) => { const q = p.getBoundingClientRect(); return q.left < Math.max(card.left, 0) - 1 || q.right > Math.min(card.right, window.innerWidth) + 1; })
    .map((p) => p.className || p.tagName);
  const off = [...row.querySelectorAll('[aria-disabled="true"]')].map((b) => ({ text: b.textContent, title: b.title, desc: b.getAttribute('aria-description') }));
  const se = document.scrollingElement;
  return { title: panel.querySelector('.ask-mcard-title')?.textContent || null, primaries: vis(panel.querySelectorAll('.btn-primary')).map((b) => b.textContent),
    main: row.querySelector('.stopa-main')?.textContent || null, other: row.querySelector('.stopa-other')?.textContent || null,
    then: row.querySelector('.stopa-then')?.textContent || null, more: !!row.querySelector('.plan-more'), off, outside,
    scrollWidth: se.scrollWidth, clientWidth: se.clientWidth }; })()`;
const OPEN_MORE = (surface) => `(() => { const b = (${stepRow(surface)})?.querySelector('.plan-more'); if (!b) return null; b.click();
  return [...document.querySelectorAll('.wfv-menu .wfv-menu-item')].map((x) => x.textContent); })()`;
async function axOf(surface, sel) {
  const { result } = await cdp('Runtime.evaluate', { expression: `(${stepRow(surface)})?.querySelector(${JSON.stringify(sel)})` });
  if (!result.objectId) return null;
  const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  return { role: nodes[0].role?.value, name: nodes[0].name?.value, description: nodes[0].description?.value ?? null };
}
/** Run 13: the Requirements step's role fold heads in the open ask: each head's icon is an image named and titled by the
 *  visible role name, no letter box; at 360px the wrapped summary starts under the name, at its x. */
const STEP_FOLDS = (surface) => `(() => {
  const panel = (${stepRow(surface)})?.closest('.qpanel'); if (!panel) return null;
  const heads = [...panel.querySelectorAll('.shape-role-fold-head')].filter((h) => h.offsetParent).map((h) => {
    const ic = h.querySelector(':scope > .plan-check-icon'); const name = h.querySelector('.shape-role-fold-name > :first-child');
    const nr = name.getBoundingClientRect(); const sum = h.querySelector('.plan-fold-text'); const sr = sum.getBoundingClientRect();
    return { name: name.textContent, img: !!ic && ic.getAttribute('role') === 'img', label: ic ? ic.getAttribute('aria-label') : null, title: ic ? ic.getAttribute('title') : null,
      nameX: Math.round(nr.left), nameBottom: Math.round(nr.bottom), summaryX: Math.round(sr.left + parseFloat(getComputedStyle(sum).paddingLeft)), summaryTop: Math.round(sr.top) };
  });
  return { heads, letterBoxes: panel.querySelectorAll('.shape-role-fold-ic').length };
})()`;
const stepShots = [];
for (const sc of STEP_SCENARIOS) {
  runs.get(RUN_ID).pendingQuestion = sc.pq;
  const leadOf = sc.lead || 'architect';
  if (leadOf !== lead) { await send('PUT', '/api/answerer', { lead: leadOf }); lead = leadOf; }
  const plain = leadOf === 'product';
  const want = describeStop(sc.want, { plain });
  const label = `${sc.name}${plain ? '-product' : ''}`;
  const grid = [...THEMES.flatMap((theme) => WIDTHS.map((w) => ({ surface: 'feature-page', theme, w }))),
    ...(sc.surfaces || []).map((surface) => ({ surface, theme: 'light', w: 1280 })), ...(sc.openMenu ? [{ surface: 'feature-page', theme: 'light', w: 1280, menu: true }] : [])];
  for (const { surface, theme, w, menu } of grid) {
    await width(w);
    const where = `step ${label} ${surface} ${theme} ${w}px${menu ? ' ⋯' : ''}`;
    turn += 1;
    await open(`${base}/?s=${turn}${STEP_HASH[surface]}`);
    await ev(SKIP_WELCOME);
    await setTheme(theme);
    // The feature page and the Chat card list run 3's ask as a closed line: open it, as for the run stops.
    if (surface === 'feature-page' || surface === 'chat-card') {
      const LINE = 'li.chat-rc-stop[data-run="3"] button.chat-rc-stop-line';
      await waitFor(`(() => { ${VIS} return vis(document.querySelectorAll(${JSON.stringify(STEP_ROOT[surface])})).some((r) =>
        vis(r.querySelectorAll('.qpanel .stopa-actions')).length > 0 || vis(r.querySelectorAll(${JSON.stringify(LINE)})).length > 0); })()`,
      `${where}: the ask or its line`);
      await ev(`(() => { ${VIS} const r = vis(document.querySelectorAll(${JSON.stringify(STEP_ROOT[surface])}))[0];
        if (!r || vis(r.querySelectorAll('.qpanel .stopa-actions')).length) return 0;
        const b = vis(r.querySelectorAll(${JSON.stringify(LINE)}))[0]; if (b) b.click(); return b ? 1 : 0; })()`);
    }
    const name = `stop-anatomy-step-${label}-${surface}-${theme}-${w}${menu ? '-menu' : ''}`;
    if (!(await waitFor(`(() => { const r = ${stepRow(surface)}; return !!r && r.closest('.qpanel').querySelector('.ask-mcard-title')?.textContent === ${JSON.stringify(want.title)}; })()`,
      `${where}: the title in its card`, 20000))) { await shot(`${name}-missing.png`); continue; }
    await ev('document.querySelectorAll(".toast-x").forEach((x) => x.click()); window.scrollTo(0, 0); document.activeElement?.blur?.(); 0');
    await sleep(300);
    const m = await ev(MEASURE_STEP(surface));
    // The ask sits below the fold on a long page: bring its card into view before the ⋯ opens and the shot.
    await ev(`(() => { (${stepRow(surface)})?.closest('.qpanel')?.scrollIntoView({ block: 'center' }); return 0; })()`);
    await sleep(200);
    const items = sc.menu || menu ? await ev(OPEN_MORE(surface)) : null;
    const offAx = sc.offOther ? await axOf(surface, '.stopa-other') : null;
    results.measures.push({ step: label, surface, theme, width: w, ...m, menu: items, offAx });
    check(m.primaries.length === (want.main ? 1 : 0) && (!want.main || m.primaries[0] === want.main.label), `${where}: the one main (${JSON.stringify(m.primaries)})`);
    check(m.other === (want.other ? want.other.label : null), `${where}: the other button (${m.other})`);
    check(sc.thenAny ? /^Then: the (prototype is offered|runs are proposed)\. A requirement can still change later\.$/.test(m.then || '')
      : m.then === (want.then ? `Then: ${want.then}` : null), `${where}: the Then line (${m.then})`);
    if (sc.menu) check(JSON.stringify(items) === JSON.stringify(sc.menu), `${where}: the ⋯ items (${JSON.stringify(items)})`);
    else if (!menu) check(m.more === !!sc.more, `${where}: ${sc.more ? 'its ⋯ closes the row' : 'no ⋯'}`);
    if (sc.offOther) check(offAx && offAx.description === sc.offOther && m.off.length === 1 && m.off[0].title === sc.offOther,
      `${where}: the off Agree says why as tooltip and AX description (${JSON.stringify(offAx)})`);
    check(m.outside.length === 0, `${where}: inside its card (${m.outside.join(', ')})`);
    if (w === 360) check(m.scrollWidth <= m.clientWidth, `${where}: no horizontal scroll (scrollWidth ${m.scrollWidth} <= clientWidth ${m.clientWidth})`);
    if (plain) check(!/R-[a-z]+-\d/.test([m.title, m.main, m.other].join(' ')), `${where}: no requirement id in plain`);
    if (sc.name === 'requirements' && surface === 'feature-page') {
      const folds = await ev(STEP_FOLDS(surface));
      results.measures.push({ step: label, surface, theme, width: w, folds });
      check(folds && folds.heads.length > 0 && folds.heads.every((x) => x.img && x.label === x.name && x.title === x.name),
        `${where}: every role fold head's icon is an image named by the role (${(folds?.heads || []).map((x) => `${x.name}=${x.label}`).join(', ')})`);
      check(folds && folds.letterBoxes === 0, `${where}: no .shape-role-fold-ic letter box`);
      if (w === 360 && theme === 'light') check(folds && folds.heads.every((x) => x.summaryTop >= x.nameBottom - 1 && Math.abs(x.summaryX - x.nameX) <= 1),
        `${where}: the wrapped summary sits under the name, at its x (${(folds?.heads || []).map((x) => `${x.name} ${x.nameX}/${x.summaryX}`).join(', ')})`);
    }
    await sleep(200);
    stepShots.push({ label, surface, theme, w, still: sc.still, file: await shot(`${name}.png`) });
    if (items) await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); 0');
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
  'not for the words. The run page and run panel stills show D6 (a stopped run naming its stop): run 10 proves it on a',
  'stopped run below; a run that asks keeps its answer buttons.', '',
  '| Surface | Wording | Theme | Width | App shot | Still |', '|---|---|---|---|---|---|', ...rows,
  '', '## The other run stops (slice 8)', '',
  'Each scenario beside its D-run still. Differences seen: the mock draws the held and the stopped run as stop lines above',
  'the runs; this slice keeps their places (the held run in the feature controls, the stopped run in the controls\' footer,',
  'a failed run on its stop line). The mock\'s sample content (its feature, names and numbers) is not built. held-ask has',
  'no still to pair; stopped-failed reuses the stopped still.', '',
  '| Scenario | Theme | Width | App shot | Still |', '|---|---|---|---|---|',
  ...runShots.map(({ sc, theme, w, file }) => `| ${sc.name} | ${theme} | ${w} | ${path.basename(file)} | ${sc.still ? `${STILLS ? `${STILLS}/` : ''}${sc.still}-${theme}.png` : 'no still to pair'} |`),
  '', '## The Verifier stops and the stopped run\'s page (run 10)', '',
  'Each shot beside its still. Recorded differences:', '', ...RECORDED_DIFFERENCES.map((d) => `- ${d}`), '',
  '| Scenario | Theme | Width | App shot | Still |', '|---|---|---|---|---|',
  ...verifierShots.map((x) => `| ${x.name} | ${x.theme} | ${x.w} | ${path.basename(x.file)} | ${STILLS ? `${STILLS}/` : ''}${x.still}-${x.theme}.png |`),
  '', '## The step stops (slice 9)', '',
  'Each step row beside its still, light and dark (the Start still is one per theme). The mock\'s sample content, its',
  'screen count before a build and its visible reason line are not built; a follow-up is never a ticket.', '',
  '| Step | Surface | Theme | Width | App shot | Still |', '|---|---|---|---|---|---|',
  ...stepShots.map((x) => `| ${x.label} | ${x.surface} | ${x.theme} | ${x.w} | ${path.basename(x.file)} | ${STILLS ? `${STILLS}/` : ''}${x.still}-${x.theme}.png |`),
  '', '## Checks', '', ...results.checks.map((c) => `- ${c.ok ? 'ok' : 'FAIL'} ${c.what}`), ''];
await writeFile(path.join(SHOTS, 'stop-anatomy-proof.md'), md.join('\n'));
writeLog(failed ? 'fail' : 'pass');
log(`${failed ? `FAIL ${failed}` : 'PASS'} · ${results.shots.length} shots in ${SHOTS}`);
await shutdown(failed ? 1 : 0);
