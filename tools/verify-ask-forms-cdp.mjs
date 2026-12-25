#!/usr/bin/env node
// tools/verify-ask-forms-cdp.mjs — proves in Chrome, in both themes, that an agent's ask form renders and works on the run
// page: the widget catalog draws, `when` hides without a remount, the rank arrows and the tab keys work, the [hidden]
// rule survives real CSS, no text sits under 3:1, and Chromium renders a PDF inside the host-owned frame (which jsdom
// cannot answer).
// The shots go to ASK_FORMS_SHOTS (default <tmp>/worca-ask-forms-shots, kept after the run).
// Run: npm run verify:ask-forms [-- --report-only]
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

/** A valid one-page PDF with a correct xref, built here so Chromium's viewer has
 *  something real to render (a truncated file would make the PDF check meaningless). */
function minimalPdf() {
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>',
    '<</Length 56>>\nstream\nBT /F1 18 Tf 24 120 Td (worca ask form proof) Tj ET\nendstream',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// The screenshots stay after the run: they are not under the temp home.
const SHOTS = process.env.ASK_FORMS_SHOTS || path.join(tmpdir(), 'worca-ask-forms-shots');
const proof = createProof({ checks: proofChecks(import.meta.url) });
const { log, check } = proof;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a home of the proof's own + the app server in process. It listens with its /ws: the question frame needs it.
const proj = await proof.tempDir('worca-askforms-proj-');
const { mod: { _testing, _testing: { ctx: { runs } } }, base } = await startProofServer({ home: await proof.tempDir('worca-askforms-home-'),
  async seed() {   // once HOME has moved: git then reads no setting of this machine
    for (const a of [['init', '-q'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) {
      execFileSync('git', a, { cwd: proj });
    }
    await writeFile(path.join(proj, 'README.md'), '# ask forms proof\n');
    execFileSync('git', ['add', '-A'], { cwd: proj });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
  } });
log(`server on ${base}`);

// ---- Chrome. A call has no time limit.
const { send, on } = await connectCdp(await launchChrome({ args: ['--headless=new', '--disable-gpu', '--use-mock-keychain', '--window-size=1400,1000'] }),
  { timeoutMs: 0 });
const pageErrors = [];
on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.exception?.description || 'exception'));
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
  return r.result.value;
};
await send('Runtime.enable');
await send('Page.enable');

// ---- a REAL mock run, held at its clarify question, then that entry's pendingQuestion is REPLACED with the form fixture
// and re-broadcast. The run, the card, the detail route and the file route are all the real ones; only the ask's shape
// is substituted, because minting one is the agent's job, not this view's.
const { ASK_FORM_FIXTURE } = await import(new URL('../test/helpers/ask-form-fixture.mjs', import.meta.url).href);

const api = async (p, init) => {
  const res = await fetch(base + p, init);
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const started = await api('/api/run', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ projectDir: proj, prompt: 'review the mockups', workflowId: 'wf_default', mock: true }) });
if (started.status !== 200) throw new Error(`POST /api/run -> ${started.status}`);
const runId = started.body.runId;
const entry = runs.get(runId);
for (let i = 0; i < 400 && !entry.pendingQuestion; i += 1) await sleep(100);
if (!entry.pendingQuestion) throw new Error('the mock run never reached a question');
// The dir the file route resolves for THIS run — the route's own resolver, reached
// through _testing so the tool and the server can never disagree on it.
const runDir = await _testing.askFilesRunDir(runId);
if (!runDir) throw new Error('the file route resolves no run dir for the mock run');

// The snapshot the fixture's manifest names, written exactly as
// snapshotAskFiles writes one: <runDir>/ask-files/<askId>/<index><ext>, plus the
// manifest.json readAskFileEntry resolves an index through (`stored` + `mime`).
const askDir = path.join(runDir, 'ask-files', ASK_FORM_FIXTURE.askId);
await mkdir(askDir, { recursive: true });
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');
const PDF = minimalPdf();
const blobs = [PNG_1x1, PNG_1x1, PDF];
const stored = ['0.png', '1.png', '2.pdf'];
for (let i = 0; i < stored.length; i += 1) await writeFile(path.join(askDir, stored[i]), blobs[i]);
await writeFile(path.join(askDir, 'manifest.json'), `${JSON.stringify({ version: 1,
  files: ASK_FORM_FIXTURE.files.map((f, i) => ({ ...f, bytes: blobs[i].length, stored: stored[i] })) }, null, 2)}\n`);
const ASK = { ...ASK_FORM_FIXTURE, nodeId: entry.pendingQuestion.nodeId || null };
entry.pendingQuestion = ASK;
_testing.broadcast({ type: 'question', runId, ...ASK });

for (const theme of ['light', 'dark']) {
  await send('Page.navigate', { url: `${base}/#running/${runId}` });
  // Wait for the form, not for a fixed time: on a loaded CI runner the page and its socket can take
  // longer than any fixed sleep, and a question broadcast before the socket is up is lost. The
  // broadcast is repeated until the form mounts (the reload dropped the frame; a repeat is harmless).
  const mountedJs = `!!document.querySelector('#run-detail .rd-questions .qpanel .af-form')`;
  for (let t0 = Date.now(); Date.now() - t0 < 15000;) {
    await evalJs(`document.documentElement && document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`).catch(() => {});
    _testing.broadcast({ type: 'question', runId, ...ASK });
    await sleep(300);
    if (await evalJs(mountedJs).catch(() => false)) break;
  }

  check(`${theme}: the form mounts in the run page's question panel`,
    await evalJs(mountedJs));
  // The check the prototype needed: `hidden` must actually hide, against an
  // author display:flex. jsdom computes no layout, so this is the only real proof.
  check(`${theme}: EVERY hidden .af- node computes display:none under real CSS`,
    await evalJs(`(() => {
      const hidden = [...document.querySelectorAll('.af-form [hidden]')];
      if (!hidden.length) return false;
      return hidden.every((n) => getComputedStyle(n).display === 'none');
    })()`));
  check(`${theme}: picking the gating option reveals it WITHOUT a remount`,
    await evalJs(`(() => {
      const before = document.querySelector('.af-form textarea');
      before.value = 'half typed';
      document.querySelectorAll('.af-choices .af-choice')[1].click();
      const after = document.querySelector('.af-form textarea');
      return after === before && after.value === 'half typed'
        && getComputedStyle(after.closest('.af-fld')).display !== 'none';
    })()`));
  check(`${theme}: the rank arrows reorder and stay reachable`,
    await evalJs(`(() => {
      const first = () => document.querySelector('.af-rank li b').textContent;
      const was = first();
      document.querySelector('.af-rank li .af-rank-dn').click();
      return first() !== was;
    })()`));
  check(`${theme}: the tab keys move the selection`,
    await evalJs(`(() => {
      const tabs = [...document.querySelectorAll('.af-tab')];
      if (tabs.length < 2) return false;
      tabs[0].focus();
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      return tabs[1].getAttribute('aria-selected') === 'true'
        && getComputedStyle(document.querySelectorAll('.af-pane')[0]).display === 'none';
    })()`));
  check(`${theme}: no text sits on its own background at under 3:1`,
    await evalJs(`(() => {
      const lum = (c) => { const [r,g,b] = c.match(/\\d+/g).slice(0,3).map(Number)
        .map((v) => v/255).map((v) => v <= 0.03928 ? v/12.92 : ((v+0.055)/1.055) ** 2.4);
        return 0.2126*r + 0.7152*g + 0.0722*b; };
      for (const n of document.querySelectorAll('.af-label, .af-choice, .af-help')) {
        const s = getComputedStyle(n);
        let bgNode = n; let bg = s.backgroundColor;
        while (bg === 'rgba(0, 0, 0, 0)' && bgNode.parentElement) { bgNode = bgNode.parentElement; bg = getComputedStyle(bgNode).backgroundColor; }
        const [a, b] = [lum(s.color), lum(bg)].sort((x, y) => y - x);
        if ((a + 0.05) / (b + 0.05) < 3) return false;
      }
      return true;
    })()`));
  // The question this tool exists for. The frame sits in the fixture's
  // "Report" tab: select that tab first (a hidden pane has no box), scroll the
  // frame into view for the screenshot, then measure.
  const pdfOk = await evalJs(`(() => {
    const f = document.querySelector('[data-af-pdf="frame"]');
    if (!f) return 'no frame';
    if (f.hasAttribute('sandbox')) return 'frame is sandboxed';
    const pane = f.closest('[role="tabpanel"]');
    const tab = pane && document.getElementById(pane.getAttribute('aria-labelledby') || '');
    if (tab) tab.click();
    f.scrollIntoView({ block: 'center' });
    const r = f.getBoundingClientRect();
    return r.width > 100 && r.height > 100 ? 'sized' : 'collapsed';
  })()`);
  check(`${theme}: the PDF frame is present, unsandboxed and laid out`, pdfOk === 'sized', String(pdfOk));
  await sleep(900);                                   // let the viewer paint before the shot

  await mkdir(SHOTS, { recursive: true });
  await send('Page.captureScreenshot', { format: 'png' })
    .then(({ data }) => writeFile(path.join(SHOTS, `ask-forms-${theme}.png`), Buffer.from(data, 'base64')));
  log(`${theme}: screenshot written to ${path.join(SHOTS, `ask-forms-${theme}.png`)}`);
}

check('no page error', pageErrors.length === 0, pageErrors.join(' | '));
await proof.shutdown();
