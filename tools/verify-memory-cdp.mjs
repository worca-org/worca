#!/usr/bin/env node
// tools/verify-memory-cdp.mjs — proves in Chrome that agent memory can be read, edited, deleted, restored and
// defragmented from Settings → Memory and the project page's Memory tab, against a real store and a real mock run.
// It covers the health badge and the host hint, the file list, the deep link, edit + Save (a real PUT into a real store),
// Delete through the app's own confirm modal, the History panel + Restore, a REAL defragment run through the wrapper (the
// stamp, the live control, the History memory chips) and the picker's Memory scope row.
// Run: npm run verify:memory [-- --report-only]
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const proof = createProof({ checks: proofChecks(import.meta.url) });
const { log } = proof;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a one-commit git project + the app server in process. settings.json lives under HOME, which WORCA_HOME does NOT
// cover: the proof's own home keeps the developer's memory caps and defrag thresholds out of check 1's health badge.
const proj = await proof.tempDir('worca-mem-proj-');
const { mod: { _testing: { ctx: { runs } } }, base, load } = await startProofServer({ home: await proof.tempDir('worca-mem-home-'),
  async seed() {   // once HOME has moved: git then reads no setting of this machine
    for (const a of [['init', '-q'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) {
      execFileSync('git', a, { cwd: proj });
    }
    await writeFile(path.join(proj, 'README.md'), '# memory proof\n');
    execFileSync('git', ['add', '-A'], { cwd: proj });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
  } });
// These proofs measure the full UI, so pin the interface mode to Expert (docs/ui-levels.md) —
// a fresh WORCA_HOME would otherwise serve Simple and hide what they measure.
{ const r = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uiLevel: 'expert' }) });
  if (!r.ok) throw new Error(`could not pin the interface mode: HTTP ${r.status}`); }
log(`server ${base} · project ${proj}`);
const api = async (p, opt) => {
  const r = await fetch(base + p, opt);
  const t = await r.text();
  try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; }
};

// ---- seed: the project + three global files + one project file, straight into the store.
// AFTER the server import, so db.mjs has migrated the temp home this proof owns.
const { writeMemory, readMemory, memoryRoot, GLOBAL_SCOPE, projectScope } = await load('src/core/memory-store.mjs');
const { addProject } = await load('src/core/projects.mjs');
const project = (await addProject({ name: 'memproof', path: proj })).find((p) => p.name === 'memproof');
const NOW = '2026-09-09T10:00:00.000Z';
await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'testing', '---\nname: testing\ndescription: How the suite runs\npaths: test/**\n---\nnpm ci before npm test.\n', { source: 'user', now: NOW });
await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'style', 'Terse commit subjects.\n', { source: 'user', now: NOW });
await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'traps', 'grep -P does not exist on macOS.\n', { source: 'user', now: NOW });
await writeMemory(memoryRoot(), projectScope(project.key), 'conventions', 'kebab-case file names.\n', { source: 'user', now: NOW });
log(`seeded 3 global + 1 project file · project ${project.key}`);

// ---- chrome + cdp
const { send: cdp, on } = await connectCdp(await launchChrome({ args: ['--headless=new', '--window-size=1280,900', '--hide-scrollbars',
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] }));
const waitEvent = (name, ms = 15000) => new Promise((res, rej) => {
  const to = setTimeout(() => { off(); rej(new Error(`timeout ${name}`)); }, ms);
  const off = on(name, (params) => { clearTimeout(to); off(); res(params); });
});
const errors = [];
on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text));
on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push((p.args || []).map((a) => a.value || a.description).join(' ')); });
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable');

async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`EVAL: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${expr}`);
  return r.result.value;
}
// Headless Chrome does not tick rAF on its own: arm a marker and force frames.
const kick = () => cdp('Page.captureScreenshot', { format: 'jpeg', quality: 1, clip: { x: 0, y: 0, width: 16, height: 16, scale: 1 } }, 15000).catch(() => null);
async function settle(tag = '') {
  await ev('window.__rafHit=0;requestAnimationFrame(()=>{window.__rafHit=1;});0');
  for (let i = 0; i < 10; i += 1) { if (await ev('window.__rafHit')) return; await kick(); }
  throw new Error(`no animation frame after 10 forced frames (${tag})`);
}

const check = (n, what, ok, detail) => proof.check(`${n}. ${what}`, ok, detail);

// ---- page helpers ----------------------------------------------------------
async function go(hash, { first = false } = {}) {
  if (first) await cdp('Page.navigate', { url: `${base}/#${hash}` });
  else { await ev(`location.hash=${JSON.stringify(hash)};0`); await cdp('Page.reload', {}); }
  await waitEvent('Page.loadEventFired');
  for (let i = 0; i < 80; i += 1) { if (await ev('!!(window.__np && window.__np.getRun)')) break; await sleep(100); }
  await settle(`load ${hash}`);
}
/** Wait until `expr` is truthy, forcing frames (the app paints from rAF). */
async function until(expr, tag, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    if (await ev(`(()=>{try{return !!(${expr});}catch(e){return false;}})()`)) return true;
    await kick(); await sleep(120);
  }
  throw new Error(`timeout waiting for ${tag}`);
}

const PANE = '.settings-pane[data-tab="memory"]:not(.hidden)';
const EDITED = '---\nname: testing\ndescription: Suite rules (edited)\npaths: test/**\n---\nnpm ci before npm test.\nRun one file at a time.\n';

// ---- (1) the tab, the badge, the seeded rows and the fallback host ---------
// No localStorage hack: with one registered project globalDefragHost() falls back to it,
// so the button is enabled and the hint NAMES the host in visible text.
await go('settings/memory', { first: true });
await until(`document.querySelector('${PANE} .mem-health .badge')`, 'memory pane painted');
const head = await ev(`(()=>{const p=document.querySelector('${PANE}');const b=p.querySelector('.mem-health .badge');return {
  badge:b.textContent,cls:b.className,rows:[...p.querySelectorAll('.mem-row')].map(r=>r.dataset.name),
  hooks:[...p.querySelectorAll('.mem-row-hook')].map(r=>r.textContent),
  title:document.getElementById('topnav-title').textContent,hint:(p.querySelector('.mem-host-hint')||{}).textContent||null,
  defragText:p.querySelector('.mem-defrag').textContent,defragDisabled:p.querySelector('.mem-defrag').disabled,
  runEl:!!p.querySelector('.mem-run'),tab:document.querySelector('#settings-tabs button[data-tab="memory"]').classList.contains('on')};})()`);
check('1', 'the Memory tab is selected and titled, the scope is Healthy, the three seeded files are listed, and Defragment is enabled with a hint naming the fallback host',
  head.tab === true && head.title === 'Settings' && head.badge === 'Healthy' && /\bgreen\b/.test(head.cls)
  && head.rows.join(',') === 'style,testing,traps' && head.hooks.join('|') === 'Terse commit subjects.|How the suite runs|grep -P does not exist on macOS.'
  && head.defragDisabled === false && head.runEl === false
  && head.defragText === 'Defragment' && head.hint === 'Runs on memproof. Pick another project on the New run page.', head);

// ---- (2) the deep link opens the file, read-locked on its name -------------
await go('settings/memory/testing');
await until(`document.querySelector('${PANE} .mem-editor')`, 'editor open');
const ed = await ev(`(()=>{const p=document.querySelector('${PANE}');return {name:p.querySelector('.mem-name').value,ro:p.querySelector('.mem-name').readOnly,
  text:p.querySelector('.mem-text').value,help:!!p.querySelector('.mem-name-help'),
  on:p.querySelector('.mem-row[data-name="testing"]').classList.contains('on'),
  counts:[...p.querySelectorAll('.mem-snap-count')].map(s=>s.textContent),
  ids:[...p.querySelectorAll('.mem-snap')].map(s=>s.dataset.id)};})()`);
check('2', 'the deep link opens testing.md read-locked on its name (no New-file help), with the stored frontmatter in the textarea and its row selected',
  ed.name === 'testing' && ed.ro === true && ed.help === false && ed.on === true
  && ed.text.startsWith('---\nname: testing\n') && ed.text.includes('source: user'), { ...ed, text: ed.text.slice(0, 60) });
check('2b', 'the History panel lists the seeds\' snapshots newest first, each counting its files',
  ed.ids.length === 2 && ed.ids[0] > ed.ids[1] && ed.counts.join('|') === '2 files|1 file', { ids: ed.ids, counts: ed.counts });
const RAW = String.raw`/run[:-][0-9a-f]{8}/.test(t)||/\d{8}-\d{6}-run-/.test(t)`;
const plain = await ev(`(()=>{const p=document.querySelector('${PANE}');
  const els=[...p.querySelectorAll('.mem-snap,.mem-row-meta')];
  return {n:els.length,raw:els.map(e=>e.textContent).filter(t=>${RAW}),
    tips:[...p.querySelectorAll('.mem-snap')].every(s=>s.title===s.dataset.id)};})()`);
check('2c', 'History and file meta show plain words; the raw id is only the tooltip', plain.n > 0 && plain.raw.length === 0 && plain.tips, plain);

// ---- (3) edit + Save -> a real PUT, a repainted hook ----------------------
await ev(`(()=>{const ta=document.querySelector('${PANE} .mem-text');ta.value=${JSON.stringify(EDITED)};return 1;})()`);
await ev(`document.querySelector('${PANE} .mem-save').click();0`);
await until(`document.querySelector('${PANE} .mem-row[data-name="testing"] .mem-row-hook').textContent === 'Suite rules (edited)'`, 'saved hook repainted');
const stored = await readMemory(memoryRoot(), GLOBAL_SCOPE, 'testing');
check('3', 'Save PUT the text: the store holds the new body with source user, and the list hook repainted',
  !!stored && stored.meta.description === 'Suite rules (edited)' && stored.meta.source === 'user'
  && stored.body.includes('Run one file at a time.'), stored && stored.meta);

// ---- (4) Delete through the app's own confirm modal -----------------------
await ev(`document.querySelector('${PANE} .mem-delete').click();0`);
await until(`!document.getElementById('confirm-modal').classList.contains('hidden')`, 'confirm modal');
const copy = await ev(`document.getElementById('confirm-message').textContent`);
await ev(`document.getElementById('confirm-ok').click();0`);
await until(`!document.querySelector('${PANE} .mem-row[data-name="testing"]')`, 'row removed');
// AWAITED before the check: an un-awaited async helper inside `&&` is a truthy Promise, and the
// route-back half of this check could then never fail.
const hashIsList = (await ev('location.hash')) === '#settings/memory';
const goneFromStore = (await readMemory(memoryRoot(), GLOBAL_SCOPE, 'testing')) === null;
check('4', 'Delete asks first (naming the file), then removes it from the store and the list and routes back to the scope',
  /Delete “testing\.md”\?/.test(copy) && goneFromStore && hashIsList, { copy, hashIsList, goneFromStore });

// ---- (5) Restore the NEWEST snapshot that still holds testing.md ----------
const snaps = (await api('/api/memory/global/history')).body.snapshots;
const snap = [...snaps].reverse().find((s) => (s.files || []).includes('testing.md'));
if (!snap) throw new Error(`no snapshot holds testing.md: ${JSON.stringify(snaps)}`);
await ev(`document.querySelector('${PANE} .mem-snap[data-id="${snap.id}"] .mem-restore').click();0`);
await until(`!document.getElementById('confirm-modal').classList.contains('hidden')`, 'restore confirm');
await ev(`document.getElementById('confirm-ok').click();0`);
await until(`document.querySelector('${PANE} .mem-row[data-name="testing"]')`, 'testing.md back');
const rows5 = await ev(`[...document.querySelectorAll('${PANE} .mem-row')].map(r=>r.dataset.name)`);
check('5', 'Restore replaces the scope with that snapshot: testing.md is back in the store next to style and traps',
  !!(await readMemory(memoryRoot(), GLOBAL_SCOPE, 'testing')) && rows5.join(',') === 'style,testing,traps', { snap: snap.id, rows5 });

// ---- (6a) a REAL defragment run through the wrapper -----------------------
const r = await api('/api/memory/global/defragment', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ projectKey: project.key, mock: true }) });
if (r.status !== 200) throw new Error(`POST /api/memory/global/defragment -> ${r.status} ${JSON.stringify(r.body)}`);
const entry = runs.get(r.body.runId);
for (let i = 0; i < 300 && (!entry || !['done', 'error', 'stopped'].includes(String(entry.status))); i += 1) await sleep(200);
// entry.status mirrors the `state` frame and reads 'done' BEFORE _buildResults()/_stampDefrag()
// have run — so the STAMP, not the entry, is what says the run finished its memory work.
let rep = null;
for (let i = 0; i < 150; i += 1) {
  rep = (await api('/api/memory/global')).body;
  if (rep && rep.health && rep.health.lastDefragRunId) break;
  await sleep(200);
}
check('6a', 'the wrapper started one run (200 { runId }) that defragmented the global scope: the stamp names its pipeline, the write counter is reset and no defrag is live any more',
  typeof r.body.runId === 'string' && entry && entry.status === 'done' && rep.health.lastDefragRunId === entry.pipelineId
  && rep.health.writesSinceDefrag === 0 && rep.defragRunId === null,
  { status: r.status, runId: r.body.runId, pipelineId: entry && entry.pipelineId, health: rep && rep.health, defragRunId: rep && rep.defragRunId });

// ---- (6b) the live control, rendered deterministically inside the page -----
const live = await ev(`(async()=>{const m=await import('/memory-view.mjs');const rep=await (await fetch('/api/memory/global')).json();
  const el=m.renderHealthCard({...rep,defragRunId:'proof-run'},{doc:document});const b=el.querySelector('.mem-defrag');
  return {runId:b.dataset.runId,disabled:b.disabled,text:b.textContent,run:!!el.querySelector('.mem-run'),hint:!!el.querySelector('.mem-host-hint')};})()`);
check('6b', 'while a defragment run is live the SAME button opens it: data-run-id, enabled, "Open run", and no second control',
  live.runId === 'proof-run' && live.disabled === false && live.text === 'Open run' && live.run === false && live.hint === false, live);

// ---- (6c) and the real card is back to an enabled Defragment --------------
await go('settings/memory');
await until(`document.querySelector('${PANE} .mem-health .badge')`, 'memory pane repainted');
const after6 = await ev(`(()=>{const p=document.querySelector('${PANE}');const b=p.querySelector('.mem-defrag');return {
  disabled:b.disabled,runId:b.dataset.runId||null,text:b.textContent,run:!!p.querySelector('.mem-run'),
  rows:[...p.querySelectorAll('.mem-row')].map(x=>x.dataset.name)};})()`);
check('6c', 'after the run the button is an enabled Defragment again, and the merged scope lost the file the mock emptied',
  after6.disabled === false && after6.runId === null && after6.text === 'Defragment' && after6.run === false
  && after6.rows.join(',') === 'style,traps', after6);

// ---- (6d) the defragmented file and the newest snapshot name the run (page reloaded on #settings/memory) ----
const hist6 = await api('/api/history');
const rec6 = (hist6.body.pipelines || []).find((p) => p.id === entry.pipelineId);
if (!rec6) throw new Error(`pipeline ${entry.pipelineId} is not in /api/history`);
const href6 = `#history/${rec6.projectKey}/${rec6.id}`;
await until(`document.querySelector('${PANE} .mem-row[data-name="style"] .mem-row-meta a[href="${href6}"]')`, 'style.md names its run');
const named = await ev(`(()=>{const p=document.querySelector('${PANE}');const a=p.querySelector('.mem-row[data-name="style"] .mem-row-meta a');
  const s=p.querySelector('.mem-snap .mem-snap-src a');
  return {text:a.textContent,href:a.getAttribute('href'),snapHref:s&&s.getAttribute('href'),
    leak:[...p.querySelectorAll('.mem-snap,.mem-row-meta')].some(e=>e.textContent.includes(${JSON.stringify(entry.pipelineId)}))};})()`);
check('6d', 'the defragmented file and the newest snapshot name the defrag run by its title, linked to its History page',
  named.text === (String(rec6.title || '').trim() || 'a run') && named.href === href6 && named.snapHref === href6 && named.leak === false,
  { ...named, title: rec6.title });

// ---- (6e-6g) Defragment ▾: the menu, with real input (page still on #settings/memory) ----------------
const press = async (x, y) => {
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};
const centre = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;e.scrollIntoView({block:'center'});
  const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
const CARET = `${PANE} .mem-defrag-split .mem-defrag-more`;
const MENU = `${PANE} .mem-defrag-split .mem-defrag-menu`;
let at = await centre(CARET);
await press(at.x, at.y);
await until(`document.querySelector('${MENU}')`, 'the Defragment menu');
await settle('menu open');
const m6e = await ev(`(()=>{const c=document.querySelector('${CARET}').getBoundingClientRect();const m=document.querySelector('${MENU}');
  const r=m.getBoundingClientRect();const it=m.querySelector('.menu-item');const ir=it.getBoundingClientRect();
  const hit=document.elementFromPoint(ir.left+ir.width/2,ir.top+ir.height/2);
  return {below:r.top>=c.bottom-1,inside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,
    hit:!!hit&&it.contains(hit),label:it.textContent,expanded:document.querySelector('${CARET}').getAttribute('aria-expanded')};})()`);
check('6e', 'a click on Defragment ▾ opens its one-item menu (Schedule…) below the caret and inside the viewport, and its item is what a click there hits',
  m6e.below && m6e.inside && m6e.hit && /^Schedule…/.test(m6e.label) && m6e.expanded === 'true', m6e);

await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await settle('menu escape');
const esc = await ev(`({menu:!!document.querySelector('${MENU}'),focus:document.activeElement===document.querySelector('${CARET}')})`);
at = await centre(CARET);
await press(at.x, at.y);
await until(`document.querySelector('${MENU}')`, 'the menu again');
const badge = await centre(`${PANE} .mem-health .badge`);
await press(badge.x, badge.y);
await settle('outside click');
const outside = await ev(`!document.querySelector('${MENU}')`);
check('6f', 'Escape closes the menu and hands the focus to the caret; a click on the badge closes a reopened menu',
  esc.menu === false && esc.focus === true && outside === true, { esc, outside });

at = await centre(CARET);
await press(at.x, at.y);
await until(`document.querySelector('${MENU} .menu-item')`, 'the menu for Schedule…');
const item = await centre(`${MENU} .menu-item`);
await press(item.x, item.y);
await until(`document.getElementById('schedule-dialog')`, 'the New schedule dialog');
await until(`document.getElementById('sx-ns-workflow') && document.getElementById('sx-ns-workflow').value === 'wf_memory_defrag'`, 'the defragment preset');
const dlg = await ev(`(()=>{const d=document.getElementById('schedule-dialog');return {hash:location.hash,wf:d.querySelector('#sx-ns-workflow').value,
  scope:[...d.querySelectorAll('.sx-ns-scopes [aria-pressed="true"]')].map(b=>b.dataset.scope).join(','),task:d.querySelector('#sx-ns-task').hidden};})()`);
const cancel = await centre('#schedule-dialog .sx-ns-cancel');
await press(cancel.x, cancel.y);
await until(`!document.getElementById('schedule-dialog')`, 'the dialog closed');
await settle('dialog closed');
const back = await ev(`({hash:location.hash,focus:document.activeElement===document.querySelector('${CARET}')})`);
check('6g', 'Schedule… opens the New schedule dialog over Settings › Memory on Memory defragment (Global, no task); Cancel stays on #settings/memory with the focus on the caret',
  dlg.hash === '#settings/memory' && dlg.wf === 'wf_memory_defrag' && dlg.scope === 'global' && dlg.task === true
  && back.hash === '#settings/memory' && back.focus === true, { dlg, back });

// ---- (7) the project page's Memory tab + its deep link -------------------
await go(`projects/${project.key}/memory/conventions`);
await until(`document.querySelector('#proj-detail .pd-sec-memory .mem-editor')`, 'project page open on the file');
const pr = await ev(`(()=>{const d=document.querySelector('#proj-detail');return {
  open:document.getElementById('proj-shell').classList.contains('detail-open'),
  title:d.querySelector('.pd-title').textContent.trim(),
  tab:d.querySelector('.pd-tab.active').dataset.sec,
  name:d.querySelector('.mem-name').value,rows:[...d.querySelectorAll('.mem-row')].map(r=>r.dataset.name),
  hint:!!d.querySelector('.mem-host-hint'),defragDisabled:d.querySelector('.mem-defrag').disabled,
  expander:!!document.querySelector('#projects-list .proj-mem-head')};})()`);
check('7', 'the project page is open on its Memory tab with conventions.md in the editor, lists only that scope, its Defragment needs no host project, and the list has no expander',
  pr.open === true && pr.title === 'memproof' && pr.tab === 'memory' && pr.name === 'conventions' && pr.rows.join(',') === 'conventions'
  && pr.defragDisabled === false && pr.hint === false && pr.expander === false, pr);

// ---- (7b) the pills are hash-first ------------------------------------------
await ev(`document.getElementById('pd-tab-overview').click();0`);
await until(`location.hash === '#projects/${project.key}'`, 'the Overview route');
const ov = await ev(`(()=>{const d=document.querySelector('#proj-detail');return {
  tab:d.querySelector('.pd-tab.active').dataset.sec,
  path:d.querySelector('.pd-header .pd-path').textContent,
  branchCard:!!d.querySelector('.pd-sec[data-sec="overview"]:not([hidden]) .pd-ov-card-branch'),
  memoryHidden:d.querySelector('.pd-sec[data-sec="memory"]').hidden};})()`);
check('7b', 'clicking Overview routes to #projects/<key>, lights its pill, hides the Memory section and shows the Overview cards under the project path',
  ov.tab === 'overview' && ov.path === project.path && ov.branchCard === true && ov.memoryHidden === true, ov);

// ---- (8) the picker's Memory scope row ------------------------------------
await go('new');
await until(`document.getElementById('workflowSelect') && [...document.getElementById('workflowSelect').options].some(o=>o.value==='wf_memory_defrag')`, 'picker lists the defrag workflow');
const pick = await ev(`(()=>{const sel=document.getElementById('workflowSelect');const row=document.getElementById('memory-scope-row');
  const before=row.hidden;sel.value='wf_memory_defrag';sel.dispatchEvent(new Event('change'));return {before,after:row.hidden};})()`);
await until(`document.getElementById('memory-scope-row').hidden === false`, 'scope row shown');
const pick2 = await ev(`(()=>{const sel=document.getElementById('workflowSelect');sel.value='wf_default';sel.dispatchEvent(new Event('change'));
  return document.getElementById('memory-scope-row').hidden;})()`);
await until(`document.getElementById('memory-scope-row').hidden === true`, 'scope row hidden again');
check('8', 'the Memory scope row is hidden for Default, shown for Memory defragment, and hidden again',
  pick.before === true && pick.after === false && pick2 === true, { pick, pick2 });

// ---- (9) the run's Memory tab rows are live links ------------------------------------
const hist = await api('/api/history');
const rec = (hist.body.pipelines || []).find((p) => p.id === entry.pipelineId);
if (!rec) throw new Error(`pipeline ${entry.pipelineId} is not in /api/history`);
await go(`history/${rec.projectKey}/${rec.id}`);
// This run has results, so the detail opens on Diff, and the Memory tab (Advanced; this proof pins Expert) is a LAZY
// body: click its pill, whose id the tab engine mints as `hd-tab-<key>`. The mock defragment merged testing.md into
// style.md and emptied testing.md (src/core/engines/mock.mjs mockMemoryDefrag).
const MEM_ROWS = `#hist-detail .hd-sec[data-sec="memory"] .rmem-row`;
await until(`document.getElementById('hd-tab-memory')`, 'the Memory tab');
await ev(`document.getElementById('hd-tab-memory').click();0`);
await until(`document.querySelector('${MEM_ROWS}')`, 'the Memory tab rows');
const rows9 = await ev(`[...document.querySelectorAll('${MEM_ROWS}')].map((r) => [r.tagName, r.querySelector('.rmem-path').textContent,
  (r.querySelector('.rmem-state') || {}).textContent || ''].join(' '))`);
await ev(`(()=>{const r=[...document.querySelectorAll('${MEM_ROWS}')].find((x)=>x.tagName==='A'&&x.querySelector('.rmem-path').textContent==='global/style.md'
  &&(x.querySelector('.rmem-state')||{}).textContent==='updated');
  if(!r)throw new Error('no updated global/style.md row');r.click();return 1;})()`);
await until(`location.hash.indexOf('#settings/memory/') === 0`, 'the row routed to the file');
await until(`document.querySelector('${PANE} .mem-editor')`, 'the row opened the editor');
const hash9 = await ev('location.hash');
const name9 = await ev(`document.querySelector('${PANE} .mem-name').value`);
check('9', 'the History run lists its memory changes in its Memory tab — the updated global/style.md row is a link that opens the file in Settings → Memory, the removed global/testing.md row is no link',
  rows9.includes('A global/style.md updated') && rows9.includes('DIV global/testing.md removed')
  && hash9 === '#settings/memory/style' && name9 === 'style', { rows9, hash9, name9 });

check('console', 'no page errors or exceptions', errors.length === 0, errors.slice(0, 5));
await proof.shutdown();
