#!/usr/bin/env node
// tools/verify-group-row-cdp.mjs — proves in Chrome that the Runs list draws a group's row (its status ring, its chain mark,
// its second line and its runs on one connector) to the pixel at 1440, 1136 and 390 px, in light and dark.
// Every state of test/fixtures/group-row-states.mjs is built here through the real groupRow and drawn in the page with the
// app's own renderRunsList and stylesheet, closed and, for the working one, open. The marks' sizes and centres, the gaps
// between them, the type of the two lines and the connector's lines are read; nothing may stick out of the column.
// Run: npm run verify:group-row [-- --out DIR]   (env: VERIFY_PORT, CHROME_BIN, CHROME_NO_SANDBOX)
//   --out DIR  where the PNGs and group-row-measure.json go (default: a new temp folder); the path is printed.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { arg, connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const THEMES = ['light', 'dark'];
const WIDTHS = [1440, 1136, 390];
const proof = createProof({ checks: proofChecks(import.meta.url), capMs: 20 * 60_000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { shots: [], checks: [] };
const check = (ok, what) => { results.checks.push({ ok: !!ok, what }); proof.check(what, ok); };

const SHOTS = arg('--out') || await mkdtemp(path.join(tmpdir(), 'worca-grow-shots-'));
await mkdir(SHOTS, { recursive: true });
const home = await proof.tempDir('worca-grow-home-');
const { base, load } = await startProofServer({ home, env: { WORCA_HOME: path.join(home, '.worca-cc'), WORCA_TEST_ALLOW_HOME_FALLBACK: '1' } });
const { GROUP_ROW_STATES } = await load('test/fixtures/group-row-states.mjs');
await fetch(`${base}/api/onboarding`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ welcomeSeen: true }) });
// The page finds the current member by identity (`mb.model === row.model.current`, as the app's rows have it), which JSON
// drops: `cur` is the member's index, and the page links it again.
const INPUTS = Object.fromEntries(GROUP_ROW_STATES.map((s) => [s.key, { row: s.row, now: s.now,
  cur: (s.row.members || []).findIndex((mb) => mb.model === s.row.model.current) }]));

// ---- chrome + cdp
const { send: cdp, on } = await connectCdp(await launchChrome({ args: ['--headless=new', '--window-size=1500,1000', '--hide-scrollbars',
  '--no-first-run', '--no-default-browser-check', '--use-mock-keychain'] }), { timeoutMs: 30_000 });
const errors = []; const loaded = [];
on('Page.loadEventFired', () => loaded.push(Date.now()));
on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => errors.push(d.exception?.description || d.text));
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`EVAL: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${expr.slice(0, 400)}`);
  return r.result.value;
}
async function setTheme(theme) {
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};0`);
  await sleep(150);
}
async function shoot(name, selector) {
  const box = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...box, scale: 1 } });
  const file = path.join(SHOTS, `${name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  results.shots.push(file);
}

await cdp('Page.enable'); await cdp('Runtime.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
await setTheme('light');
{
  const n = loaded.length;
  await cdp('Page.navigate', { url: `${base}/?proof=group-row#runs` });
  const end = Date.now() + 20000;
  while (loaded.length === n && Date.now() < end) await sleep(100);
  await sleep(600);
}

// ---- the overlay: a host per width over the app, with /style.css applied, the modules as the server serves them. The
// head buttons (run-page/pr-button.mjs paintPrCta / renderHeadButtons) are stood in by one plain button per groupHead item.

const SETUP = `(async () => {
  document.getElementById('welcome-modal')?.remove();
  const { renderRunsList } = await import('/runs-list.mjs');
  window.__gr = { renderRunsList, inputs: ${JSON.stringify(INPUTS)} };
  document.getElementById('gr-proof')?.remove();
  const o = document.createElement('div');
  o.id = 'gr-proof';
  o.style.cssText = 'position:absolute;left:0;top:0;z-index:2147483647;background:var(--panel);color:var(--ink);width:1500px;min-height:1000px';
  document.body.append(o);
  document.documentElement.style.overflow = 'hidden';
  return document.fonts ? document.fonts.ready.then(() => true) : true;
})()`;
check(await ev(SETUP), 'the overlay is mounted with the list module');

// The list column: ~440px at the wide widths, the full width at 390.
const COL = { 1440: 440, 1136: 400, 390: 390 };
const mountExpr = (key, w, open) => `(() => {
  const { renderRunsList, inputs } = window.__gr;
  const o = document.getElementById('gr-proof');
  o.replaceChildren();
  const host = document.createElement('div');
  host.id = 'gr-host';
  host.className = 'runs-list';
  host.style.width = '${w}px';
  const input = inputs[${JSON.stringify(key)}];
  if (input.cur >= 0) input.row.model.current = input.row.members[input.cur].model;
  const row = { ...input.row, memberKeys: new Set(), open: ${open} };   // JSON drops the Set
  const model = { sections: [{ id: 'recent', title: 'Recent', rows: [row], count: 1 }], counts: {}, view: { show: 'all', groupBy: 'none' },
    total: 1, shown: 1, spansProjects: false, now: input.now, orphans: 0 };
  host.append(...renderRunsList(document, model));
  o.append(host);
  return true;
})()`;

const MEASURE = `(() => {
  const host = document.getElementById('gr-host');
  const hb = host.getBoundingClientRect();
  const q = (s, r = host) => r.querySelector(s);
  const box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height, cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2 }; };
  const cs = (e, p) => (e ? getComputedStyle(e)[p] : null);
  const item = q('.runs-item.is-group');
  const a = q(':scope > a.runs-row', item);
  const over = [];
  for (const e of host.querySelectorAll('*')) { const b = e.getBoundingClientRect(); if (b.width > 0 && !e.closest('[hidden]') && (b.right > hb.right + 1 || b.left < hb.left - 1)) over.push(e.className || e.tagName); }
  const sub = q('.runs-row-sub', a); const title = q('.runs-row-title', a); const lead = q('.runs-row-lead', a);
  const oneLine = (e) => !e || e.getBoundingClientRect().height <= parseFloat(getComputedStyle(e).lineHeight) + 1;
  const markOf = (it) => it.querySelector(':scope > .runs-pick > .status-ring, :scope > .runs-pick > .status-dot');
  const mem = [...host.querySelectorAll('.runs-members-tree > .runs-item')];
  const members = mem.map((m, i) => { const before = getComputedStyle(m, '::before'); const after = getComputedStyle(m, '::after');
    return { h: m.querySelector(':scope > a.runs-row').getBoundingClientRect().height, item: box(m), mark: box(markOf(m)), title: box(m.querySelector('.runs-row-title')),
      branch: [before.left, before.width, before.height, before.borderLeftWidth, before.borderBottomWidth], trunk: after.content !== 'none', last: i === mem.length - 1 }; });
  return { host: hb, over, title: box(title), sub: box(sub), ring: box(markOf(item)), isRing: !!q(':scope > .runs-pick > .status-ring', item), expand: box(q('.runs-expand', item)), more: box(q(':scope > .runs-row-tail .runs-more', item)),
    mark: box(q('.runs-chain-mark', title)), markFirst: !!title && title.firstElementChild === q('.runs-chain-mark', title), markColor: cs(q('.runs-chain-mark', title), 'color'), rowPad: [cs(a, 'paddingTop'), cs(a, 'paddingBottom')],
    ink2: (() => { const d = document.createElement('div'); d.style.color = 'var(--ink-2)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })(),
    titleFont: [cs(title, 'fontSize'), cs(title, 'fontWeight')], subFont: cs(sub, 'fontSize'), subInk: [cs(sub, 'fontWeight'), cs(sub, 'color')], leadFont: [cs(lead, 'fontWeight'), cs(lead, 'color')], inkColor: (() => { const d = document.createElement('div'); d.style.color = 'var(--ink)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })(),
    titleOne: oneLine(title), subOne: oneLine(sub), hasSub: !!sub, bars: host.querySelectorAll('.runs-row-runs, .rl-runs, .runs-row-prog, .runs-stage, .run-prog').length,
    members, memCount: mem.length };
})()`;

const near = (x, y, tol) => x != null && y != null && Math.abs(x - y) <= tol;
const m = {};
for (const theme of THEMES) {
  await setTheme(theme);
  for (const w of WIDTHS) {
    for (const key of Object.keys(INPUTS)) {
      const open = key === 'open';
      await ev(mountExpr(key, COL[w], open));
      await sleep(40);
      const r = await ev(MEASURE);
      m[`${theme}/${w}/${key}`] = r;
      const tag = `${theme} ${w} ${key}`;
      check(r.over.length === 0, `${tag}: nothing sticks out of the column${r.over.length ? ` (${r.over[0]})` : ''}`);
      check(r.titleOne && r.subOne, `${tag}: the title and the second line are one line each`);
      check(r.titleFont[0] === '13px' && r.titleFont[1] === '500', `${tag}: title 13px / 500, as a single row (${r.titleFont})`);
      check(r.rowPad[0] === '8px' && r.rowPad[1] === '8px', `${tag}: the row's own 8px padding (${r.rowPad})`);
      check(!!r.mark && r.markFirst && r.mark.w === 13 && r.mark.h === 13 && r.markColor === r.ink2, `${tag}: a 13px chain mark in --ink-2 leads the title (${r.mark && r.mark.w})`);
      check(!!r.mark && near(r.mark.cy, r.title.cy, 1.5), `${tag}: the chain mark sits on the title line (${r.mark && r.mark.cy} vs ${r.title && r.title.cy})`);
      check(!!r.ring && r.ring.w === 16 && r.ring.h === 16, `${tag}: the status mark is 16px (${r.ring && r.ring.w})`);
      check(near(r.ring && r.ring.cy, r.title && r.title.cy, 0.5), `${tag}: the status mark sits on the title line's centre (${r.ring && r.ring.cy} vs ${r.title && r.title.cy})`);
      check(!!r.mark && !!r.ring && near(r.mark.l - r.ring.r, 6, 0.5), `${tag}: the chain mark comes right after the status mark (${r.mark && r.ring && r.mark.l - r.ring.r})`);
      check(near(r.expand && r.expand.cy, r.title && r.title.cy, 1) && near(r.more && r.more.cy, r.title && r.title.cy, 1), `${tag}: ⌄ and ⋯ sit on the title centre`);
      check(r.bars === 0, `${tag}: no line of runs and no bar`);
      if (open) {
        check(!r.hasSub && r.isRing, `${tag}: open and working, the row is its ring and its title alone`);
        check(r.memCount === 5 && r.members.every((x) => x.h === 28), `${tag}: five runs, 28px each (${r.members.map((x) => x.h)})`);
        check(r.members.every((x) => x.mark && x.mark.w === 14 && x.mark.h === 14 && near(x.mark.l - x.item.l, 30, 0.5)), `${tag}: a 14px mark 30px in (${r.members[0].mark && r.members[0].mark.l - r.members[0].item.l})`);
        check(r.members.every((x) => near(x.title.l - x.mark.r, 8, 0.5)), `${tag}: 8px between the mark and the name (${r.members[0].title.l - r.members[0].mark.r})`);
        check(r.members.every((x) => near(x.mark.cy, x.title.cy, 0.5)), `${tag}: each mark on its name's centre`);
        check(r.members.every((x) => x.branch.join(' ') === '13px 10px 13px 1px 1px'), `${tag}: a 1px branch 13px in, 10px wide, to each run (${r.members[0].branch})`);
        check(r.members.every((x) => near(x.mark.cy - (x.item.t + 13.5), 0, 1)), `${tag}: the branch ends on the mark's centre (${r.members[0].mark.cy - r.members[0].item.t})`);
        check(r.members.every((x) => x.trunk === !x.last), `${tag}: the trunk goes on past every run but the last`);
      } else {
        check(r.hasSub && r.subFont === '12px', `${tag}: second line 12px (${r.subFont})`);
        check(r.leadFont[0] === r.subInk[0] && r.leadFont[1] === r.subInk[1] && r.leadFont[1] !== r.inkColor, `${tag}: lead words are plain second line text (${r.leadFont})`);
      }
    }
    if (theme === 'light' || w === 1440) { for (const key of ['later-works', 'asks', 'failed', 'ready', 'in-review', 'merged', 'open']) { await ev(mountExpr(key, COL[w], key === 'open')); await shoot(`group-row-${theme}-${w}-${key}`, '#gr-host'); } }
  }
}
check(errors.length === 0, `no page exceptions${errors.length ? `: ${errors[0]}` : ''}`);

await writeFile(path.join(SHOTS, 'group-row-measure.json'), JSON.stringify({ ...results, measures: m }, null, 2));
console.log(`shots: ${SHOTS} (${results.shots.length} PNGs)`);
await proof.shutdown();
