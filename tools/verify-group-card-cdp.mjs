#!/usr/bin/env node
// tools/verify-group-card-cdp.mjs — proves in Chrome that the group page (its card, its line of runs and its Runs rail) is
// laid out and coloured as designed at 1440, 1136 and 390 px, in light and dark.
// Every state of test/fixtures/group-card-states.mjs is built here through the real groupRow and mounted in the page with the
// app's own modules and stylesheet. What needs a real layout: the card's width (at most 1040 px); the action row's buttons
// beside its text, and under it in a narrow card; at 390 px the stats under the headline, cut titles, no time column and the
// short Stop; the numbers a 20-run line keeps at 358 px; nothing sticking out of the card; the colours being the tokens'.
// Run: npm run verify:group-card [-- --out DIR]   (env: VERIFY_PORT, CHROME_BIN, CHROME_NO_SANDBOX)
//   --out DIR  where the PNGs and group-card-measure.json go (default: a new temp folder); the path is printed.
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

const SHOTS = arg('--out') || await mkdtemp(path.join(tmpdir(), 'worca-gcard-shots-'));
await mkdir(SHOTS, { recursive: true });
const home = await proof.tempDir('worca-gcard-home-');
const { base, load } = await startProofServer({ home, env: { WORCA_HOME: path.join(home, '.worca-cc'), WORCA_TEST_ALLOW_HOME_FALLBACK: '1' } });
const { GROUP_CARD_STATES } = await load('test/fixtures/group-card-states.mjs');
await fetch(`${base}/api/onboarding`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ welcomeSeen: true }) });
// The page finds the current member by identity (`mb.model === row.model.current`, as the app's rows have it), which JSON
// drops: `cur` is the member's index, and the page links it again.
const INPUTS = Object.fromEntries(GROUP_CARD_STATES.map((s) => [s.key, { row: s.row, facts: s.facts, now: s.now,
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
  await cdp('Page.navigate', { url: `${base}/?proof=group-card#runs` });
  const end = Date.now() + 20000;
  while (loaded.length === n && Date.now() < end) await sleep(100);
  await sleep(600);
}

// ---- the overlay: a host per width over the app, with /style.css applied, the modules as the server serves them. The
// head buttons (run-page/pr-button.mjs paintPrCta / renderHeadButtons) are stood in by one plain button per groupHead item.
const SETUP = `(async () => {
  document.getElementById('welcome-modal')?.remove();
  const { buildGroupPage, paintGroupPage } = await import('/group-page.mjs');
  window.__gc = { buildGroupPage, paintGroupPage, inputs: ${JSON.stringify(INPUTS)} };
  document.getElementById('gc-proof')?.remove();
  const o = document.createElement('div');
  o.id = 'gc-proof';
  o.style.cssText = 'position:absolute;left:0;top:0;z-index:2147483647;background:var(--bg);color:var(--ink);width:1500px;min-height:1000px';
  document.body.append(o);
  document.documentElement.style.overflow = 'hidden';
  return document.fonts ? document.fonts.ready.then(() => true) : true;
})()`;
check(await ev(SETUP), 'the overlay is mounted with the page modules');

/** Mounts state `key` in a host `w` px wide (a page column: .gpage keeps its own padding). */
const mountExpr = (key, w) => `(() => {
  const { buildGroupPage, paintGroupPage, inputs } = window.__gc;
  const o = document.getElementById('gc-proof');
  o.replaceChildren();
  const host = document.createElement('div');
  host.id = 'gc-host';
  host.style.width = '${w}px';
  const root = buildGroupPage(document);
  host.append(root);
  o.append(host);
  const input = inputs[${JSON.stringify(key)}];
  if (input.cur >= 0) input.row.model.current = input.row.members[input.cur].model;
  const stand = (acts, slot, head) => {
    for (const b of [...acts.querySelectorAll('[data-head]')]) b.remove();
    for (const it of [...(head.before || []), ...(head.after || [])]) {
      const b = document.createElement('button');
      b.className = 'btn btn-sm';
      b.dataset.head = it.id;
      b.textContent = it.label;
      acts.append(b);
    }
  };
  paintGroupPage(root, { row: input.row, project: 'worca', tab: 'runs', now: input.now, facts: input.facts, logs: true },
    { onAction() {}, onTab() {}, mountQuestion() {}, mountDecisions() {}, logsHref: (mb) => mb.href || '#', paintHead: stand,
      at: (iso) => String(iso).slice(11, 16), when: () => '14:02' });
  return true;
})()`;

const MEASURE = `(() => {
  const q = (s) => document.querySelector('#gc-host ' + s);
  const box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const card = q('.gcard');
  const cb = box(card);
  const over = [];
  for (const e of card.querySelectorAll('*')) {
    if (e.closest('[hidden]')) continue;
    const b = e.getBoundingClientRect();
    if (b.width > 0 && (b.right > cb.r + 1 || b.left < cb.l - 1)) over.push(e.className || e.tagName);
  }
  const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0;
  return { card: cb, over, head: box(q('.gcard-head')), hl: box(q('.gcard-hl')), stats: box(q('.gcard-stats')),
    act: box(q('.gcard-act')), text: box(q('.gcard-act-text')), btns: box(q('.gcard-act-btns')), btnCount: card.querySelectorAll('.gcard-act-btns button').length,
    actHidden: q('.gcard-act') ? q('.gcard-act').hidden : true, dot: box(q('.gcard-act .status-dot')),
    nums: [...card.querySelectorAll('.rl-runs-num')].filter((n) => !n.hidden && vis(n)).map((n) => n.textContent),
    stopLong: vis(q('.gpage-stop-long')), stopShort: vis(q('.gpage-stop-short')), stopShortText: q('.gpage-stop-short') && q('.gpage-stop-short').textContent,
    times: [...document.querySelectorAll('#gc-host .gruns-time')].filter(vis).length,
    cut: [...document.querySelectorAll('#gc-host .gruns-title')].filter((a) => getComputedStyle(a).textOverflow === 'ellipsis' && a.scrollWidth > a.clientWidth).length,
    page: box(q('.gpage')) };
})()`;

// ---- every board state at every width and both themes: shot, measured
const m = {};
for (const theme of THEMES) {
  await setTheme(theme);
  for (const w of WIDTHS) {
    for (const s of GROUP_CARD_STATES) {
      await ev(mountExpr(s.key, w));
      await sleep(60);
      const got = await ev(MEASURE);
      if (theme === 'light') m[`${s.key}@${w}`] = got;
      await shoot(`${s.key}-${w}-${theme}`, '#gc-host');
      if (got.over.length) check(false, `${s.key} @${w} ${theme}: nothing sticks out of the card (${got.over.slice(0, 3).join(', ')})`);
    }
  }
}
check(!results.checks.some((c) => !c.ok && /sticks out/.test(c.what)), 'no element overflows its card horizontally (23 states, 3 widths, 2 themes)');
// The action row's dot is round: its 16x22 slot centres it and never sizes it.
{
  const dots = Object.entries(m).filter(([, g]) => !g.actHidden && g.dot);
  const egg = dots.filter(([, g]) => Math.abs(g.dot.w - g.dot.h) > 0.5 || g.dot.w > 16.5);
  check(dots.length > 0 && egg.length === 0, `the action row's dot is as wide as it is tall (${dots.length} rows${egg.length ? `; ${egg[0][0]} is ${egg[0][1].dot.w}x${egg[0][1].dot.h}` : ''})`);
}
await setTheme('light');

// 1440: the card is at most 1040px wide.
check(GROUP_CARD_STATES.every((s) => m[`${s.key}@1440`].card.w <= 1040.5), 'at 1440 the card is at most 1040px wide');
// 1136: the failed sequence's buttons sit on the action row's right, on the row of its text.
{
  const f = m['failed@1136'];
  check(f && f.btnCount >= 2 && !f.actHidden, 'the failed sequence has its action row with buttons');
  check(f && f.btns.r >= f.act.r - 40 && f.btns.t < f.text.b - 1 && Math.abs(f.btns.t - f.text.t) < 40, 'at 1136 the failed state\'s buttons sit on the action row\'s right, beside its text');
}
// A narrow card: the buttons wrap under the text only when they do not fit beside it (no media query). The text's flex basis
// is 260px, the gap 24px, so the failed sequence's three buttons (327px, 32px high) still fit beside it in a 682px card;
// they wrap once the card is under about 675px.
{
  await ev(mountExpr('failed', 778));
  await sleep(80);
  const g = await ev(MEASURE);
  check(Math.abs(g.card.w - 682) <= 2, `a 778px column gives a 682px card (${Math.round(g.card.w)})`);
  check(g.btns.r <= g.act.r + 1 && (g.btns.l >= g.text.r - 1 || g.btns.t >= g.text.b - 1), 'in a 682px card the buttons sit beside the text or under it, never over it');
  await ev(mountExpr('failed', 740));
  await sleep(80);
  const n = await ev(MEASURE);
  check(n.btns.t >= n.text.b - 1 && n.btns.r <= n.act.r + 1, `in a ${Math.round(n.card.w)}px card the buttons wrap under the action row's text`);
}
// 390: the stats under the headline, the titles cut, no time column, Stop short.
{
  const n = m['later-works@390'];
  check(n.stats.t >= n.hl.b - 1, 'at 390 the stats sit under the headline');
  check(n.times === 0, 'at 390 there is no time column');
  check(!n.stopLong && n.stopShort && n.stopShortText === 'Stop', 'at 390 the Stop label is "Stop"');
  check(GROUP_CARD_STATES.some((s) => m[`${s.key}@390`].cut > 0), 'at 390 a member title ends in an ellipsis');
}
// The 20-run line at 358px shows 1, 5, 10, 12, 15 and 20.
{
  await ev(mountExpr('line-20', 358 + 2 * 16 + 2));
  await sleep(80);
  const g = await ev(MEASURE);
  check(JSON.stringify(g.nums) === JSON.stringify(['1', '5', '10', '12', '15', '20']), `the 20-run line at 358px shows 1, 5, 10, 12, 15, 20 (${g.nums.join(' ')})`);
  await shoot('line-20-358-light', '#gc-host');
}
// Tokens: the colours read with getComputedStyle are the tokens' own, in both themes.
for (const theme of THEMES) {
  await setTheme(theme);
  await ev(mountExpr('asks', 1136));
  await sleep(80);
  const t = await ev(`(() => {
    const probe = (prop, token) => { const d = document.createElement('div'); d.style[prop] = 'var(' + token + ')'; document.body.append(d); const v = getComputedStyle(d)[prop]; d.remove(); return v; };
    const read = (sel, prop) => getComputedStyle(document.querySelector('#gc-host ' + sel))[prop];
    return [
      ['.gcard background', read('.gcard', 'backgroundColor'), probe('backgroundColor', '--panel')],
      ['.gcard border', read('.gcard', 'borderTopColor'), probe('borderTopColor', '--line')],
      ['.gcard-title colour', read('.gcard-title', 'color'), probe('color', '--ink')],
      ['.gpage-state-word colour', read('.gpage-state-word', 'color'), probe('color', '--ink')],
      ['.gruns background', read('.gruns', 'backgroundColor'), probe('backgroundColor', '--panel')],
      ['.gruns border', read('.gruns', 'borderTopColor'), probe('borderTopColor', '--line')],
    ];
  })()`);
  for (const [what, got, want] of t) check(got === want, `${theme}: ${what} is its token (${got} vs ${want})`);
  const ask = await ev(`(() => { const a = document.querySelector('#gc-host .gcard-act'); if (!a || a.hidden) return null; const d = document.createElement('div'); d.style.backgroundColor = 'var(--field)'; document.body.append(d); const want = getComputedStyle(d).backgroundColor; d.remove(); return [getComputedStyle(a).backgroundColor, want]; })()`);
  check(ask && ask[0] === ask[1], `${theme}: the action row is --field (${ask && ask.join(' vs ')})`);
}
check(errors.length === 0, `no page exceptions${errors.length ? `: ${errors[0]}` : ''}`);

await writeFile(path.join(SHOTS, 'group-card-measure.json'), JSON.stringify({ ...results, measures: m }, null, 2));
console.log(`shots: ${SHOTS} (${results.shots.length} PNGs)`);
await proof.shutdown();
