#!/usr/bin/env node
// tools/verify-option-mark-cdp.mjs — proves in Chrome that the mark of a pick-one option (`.qopt::before`) is a 16px circle
// that fills only on the picked option, on every card that uses it, in light and dark at 1280px.
// One card of each kind is opened: a run's question in the chat that tracks it, the Runs page's Clarify questions, a
// Requirements question round and the Design sound card. Each is read as it opens and after a pick: a picked mark is an ink
// ring with an ink fill inside its padding, an unpicked one has no fill, no row changes height and exactly the clicked option
// of its group is picked.
// Run: npm run verify:option-mark   (env: SHOTS_DIR, VERIFY_PORT, CHROME_BIN)
//   SHOTS_DIR  where the PNGs and option-mark-measure.json go (default: a new temp folder); the path is printed.
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const THEMES = ['light', 'dark'];
const WIDTH = 1280;
const CLEAR = 'rgba(0, 0, 0, 0)';
const proof = createProof({ checks: proofChecks(import.meta.url), capMs: 20 * 60_000 });
const { log } = proof;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { startedAt: new Date().toISOString(), width: WIDTH, cards: [], shots: [], checks: [] };
const check = (ok, what) => { results.checks.push({ ok: !!ok, what }); proof.check(what, ok); };

// ---- a project and a home of the proof's own, the flags on, no trace of a host this runs on, then the server
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-mark-shots-'));
await mkdir(SHOTS, { recursive: true });
const home = await proof.tempDir('worca-mark-home-');
const proj = await proof.tempDir('worca-mark-proj-');
const { mod, base, load } = await startProofServer({ home,
  env: { WORCA_HOME: path.join(home, '.worca-cc'), WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_FLAGS: 'requirements,design',
    WORCA_HOST_PID: undefined, WORCA_HOST: undefined, WORCA_AGENT_USER: undefined, WORCA_AGENT_HOME: undefined, WORCA_ALLOWED_HOSTS: undefined },
  async seed() {   // once HOME has moved: git then reads no setting of this machine
    for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
    await writeFile(path.join(proj, 'README.md'), '# option mark proof\n');
    execFileSync('git', ['add', '-A'], { cwd: proj });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
    process.chdir(proj);
  } });
const { runs, designBuilds } = mod._testing.ctx;
// Both runs still wait at Clarify at the end: until they have stopped they write into the home that is being removed.
proof.atEnd(async () => {
  for (const r of runs.values()) r.orch?.stop?.();
  designBuilds.pauseAll();
  await designBuilds.settled();
  while ([...runs.values()].some((r) => r.orch && !r.settled)) await sleep(50);
});
const { projectKey } = await load('src/core/store.mjs');
const { addProject } = await load('src/core/projects.mjs');
const askStore = await load('src/core/ask/store.mjs');
const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
const posted = async (res, what) => { const r = await res; if (!r.ok) throw new Error(`${what}: HTTP ${r.status} ${await r.text()}`); return r.json(); };
await posted(post('/api/settings', { uiLevel: 'expert' }), 'pin the interface mode');
await posted(post('/api/onboarding', { welcomeSeen: true, roleDefaultsNoticeSeen: true }), 'skip onboarding');
await addProject({ name: 'Proof', path: proj });
const key = projectKey(proj);

/** A real mock run, which waits at Clarify. */
async function clarifyRun(prompt) {
  const r = await posted(post('/api/run', { projectDir: proj, prompt, workflowId: 'wf_default' }), 'start the mock run');
  const end = Date.now() + 60_000;
  while (runs.get(r.runId)?.pendingQuestion?.questions === undefined) {
    if (Date.now() > end) throw new Error(`the mock run never reached Clarify (${JSON.stringify(runs.get(r.runId)?.pendingQuestion)})`);
    await sleep(200);
  }
  return r;
}

// 1. The chat question card: a mock run waiting at Clarify, tracked by a chat, and its question as its own card there,
// the row the server posts when a followed run asks.
const tracked = await clarifyRun('Add a saved charts list');
const trackedPipeline = runs.get(tracked.runId).pipelineId;
const trackedQuestion = runs.get(tracked.runId).pendingQuestion;
const thread = askStore.createThread({ title: 'Charts' });
const cardId = askStore.newAskId('card');
askStore.appendMessage(thread.id, { role: 'user', text: 'Add a saved charts list' });
askStore.appendMessage(thread.id, { role: 'assistant', status: 'done', text: 'Here is the run:',
  blocks: [{ kind: 'card', id: cardId, state: 'tracked', card: { type: 'progress', pipelineId: trackedPipeline, runId: tracked.runId, projectKey: key, title: 'Charts', status: 'running' } }] });
askStore.linkRun(thread.id, { runId: tracked.runId, cardId, pipelineId: trackedPipeline, status: 'running' });
askStore.appendMessage(thread.id, { role: 'assistant', status: 'done', text: '',
  blocks: [{ kind: 'card', id: askStore.newAskId('card'), state: 'proposed',
    card: { type: 'run-question', run: trackedPipeline, runId: tracked.runId, questionId: String(trackedQuestion.id ?? ''), step: 'Clarify',
      questionKind: 'question', summary: 'Clarify asks' } }] });

// 2. The Runs page's Clarify questions: a real mock run, which waits at Clarify.
const started = await clarifyRun('Add a saved charts page');

// 3. A Requirements question round: a new feature, whose first mock round asks two questions.
const req = await posted(post('/api/requirements', { scopeType: 'project', scopeKey: key, title: 'Cancel an order', description: 'Customers cancel before it ships' }), 'start the requirements feature');
{ const end = Date.now() + 60_000;
  while (!(await (await fetch(`${base}/api/requirements/${req.feature.seq}`)).json()).feature?.pending) {
    if (Date.now() > end) throw new Error('the requirements round never asked');
    await sleep(300);
  } }

// 4. The Design sound card, opened by the video design's gear (no model turn).
const design = await posted(post('/api/design', { kind: 'video', title: 'Kiln' }), 'create the video design');
const sound = await posted(post(`/api/design/${design.design.id}/sound/ask`, {}), 'open the sound card');

const CARDS = [
  { user: 'chat-question', hash: `#chat/${thread.id}`, tiles: '.chat-run-q .qpanel .qopt' },
  { user: 'runs-clarify', hash: `#running/${started.runId}`, tiles: '#run-detail .qpanel .qopt' },
  { user: 'requirements-round', hash: `#requirements/feature/${req.feature.seq}`, tiles: '#requirements-host .qpanel .qopt' },
  { user: 'design-sound', hash: `#chat/${design.threadId}`, tiles: `.dsc-card-host[data-design-card="${sound.cardId}"] section.chat-q:not(.is-answered) .qopt` },
];
log(`server ${base} · ${CARDS.length} cards seeded`);

// ---- chrome + cdp
const { send: cdp, on } = await connectCdp(await launchChrome({ args: ['--headless=new', `--window-size=${WIDTH},1000`, '--hide-scrollbars',
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain'] }));
const errors = [];
on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => errors.push(d.exception?.description || d.text));
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`EVAL: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${expr}`);
  return r.result.value;
}
async function waitFor(expr, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ev(expr)) return true; await sleep(150); }
  check(false, `waiting for ${what}`);
  return false;
}
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `option-mark-${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(file);
}
/** Closes a first-visit dialog that still opens, for up to 1.5 s. */
async function skipWelcome() {
  const end = Date.now() + 1500;
  while (Date.now() < end) {
    await ev(`(() => { for (const b of document.querySelectorAll('button')) {
      if (b.offsetParent && /^(skip|got it)$/i.test(b.textContent.trim()) && b.closest('dialog, [role=dialog], .viewer-modal, .modal, #welcome-modal')) b.click(); } })()`);
    await sleep(250);
  }
}
/** The first question's tiles: each row's height and picked state, and its mark as drawn, beside the theme's --ink. */
const MARKS = (sel) => `(() => {
  const first = [...document.querySelectorAll(${JSON.stringify(sel)})].find((t) => t.offsetParent);
  if (!first) return null;
  const probe = document.body.appendChild(document.createElement('i'));
  probe.style.color = 'var(--ink)';
  const ink = getComputedStyle(probe).color;
  probe.remove();
  return [...first.parentElement.querySelectorAll(':scope > .qopt')].map((t) => {
    const b = getComputedStyle(t, '::before');
    return { picked: t.classList.contains('sel'), pressed: t.getAttribute('aria-pressed'), row: Math.round(t.getBoundingClientRect().height * 10) / 10,
      radius: b.borderTopLeftRadius, width: b.width, height: b.height, ring: b.borderTopColor, fill: b.backgroundColor, clip: b.backgroundClip,
      padding: b.paddingTop, mask: b.maskImage, image: b.backgroundImage, ink };
  });
})()`;
function judge(tiles, what) {
  check(tiles.every((m) => m.radius === '50%' && m.width === '16px' && m.height === '16px'), `${what}: every mark is a 16px circle (${JSON.stringify(tiles.map((m) => [m.radius, m.width, m.height]))})`);
  check(tiles.every((m) => m.mask === 'none' && m.image === 'none' && m.clip === 'content-box' && m.padding === '3px'), `${what}: no mask or image; the fill stays inside the 3px padding`);
  for (const m of tiles) {
    if (m.picked) check(m.fill === m.ink && m.ring === m.ink && m.pressed === 'true', `${what}: the picked mark is an ink ring with an ink dot (${m.ring}, ${m.fill}, ink ${m.ink})`);
    else check(m.fill === CLEAR && m.ring !== m.ink && m.pressed === 'false', `${what}: an unpicked mark has no fill (${m.ring}, ${m.fill})`);
  }
}

await cdp('Page.enable'); await cdp('Runtime.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 1000, deviceScaleFactor: 2, mobile: false });
let turn = 0;
for (const theme of THEMES) {
  await posted(post('/api/settings', { theme }), `set the ${theme} theme`);
  for (const { user, hash, tiles } of CARDS) {
    const at = `${user}, ${theme}`;
    turn += 1;
    await cdp('Page.navigate', { url: `${base}/?m=${turn}${hash}` });
    await sleep(600);
    await skipWelcome();
    await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};0`);
    if (!(await waitFor(`[...document.querySelectorAll(${JSON.stringify(tiles)})].some((t) => t.offsetParent)`, `the tiles (${at})`))) { await shot(`${user}-${theme}-missing`); continue; }
    await skipWelcome();
    await ev(`[...document.querySelectorAll(${JSON.stringify(tiles)})].find((t) => t.offsetParent).parentElement.scrollIntoView({ block: 'center' });0`);
    await sleep(500);
    const before = await ev(MARKS(tiles));
    check(before.length >= 2 && before.filter((m) => m.picked).length <= 1, `${at}: at most one tile picked as it opens`);
    judge(before, `${at}, as it opens`);
    await shot(`${user}-${theme}-unpicked`);
    const target = before.findIndex((m) => !m.picked);
    await ev(`[...[...document.querySelectorAll(${JSON.stringify(tiles)})].find((t) => t.offsetParent).parentElement.querySelectorAll(':scope > .qopt')][${target}].click();0`);
    // The pointer is elsewhere (a script click), so the row shows its picked state, not hover; the transition settles.
    await sleep(500);
    const after = await ev(MARKS(tiles));
    check(after.every((m, i) => m.picked === (i === target)), `${at}: exactly the clicked tile is picked (${JSON.stringify(after.map((m) => m.picked))})`);
    judge(after, `${at}, picked`);
    check(before.every((t, i) => t.row === after[i].row), `${at}: no row changes height (${JSON.stringify([before.map((t) => t.row), after.map((t) => t.row)])})`);
    results.cards.push({ user, theme, before, after });
    await shot(`${user}-${theme}-picked`);
  }
}
check(errors.length === 0, `no page errors${errors.length ? ` — ${errors.slice(0, 3).join(' | ')}` : ''}`);
const logFile = path.join(SHOTS, 'option-mark-measure.json');
await writeFile(logFile, `${JSON.stringify(results, null, 2)}\n`);
console.log(`shots: ${SHOTS} (${results.shots.length} PNGs)`);
await proof.shutdown();
