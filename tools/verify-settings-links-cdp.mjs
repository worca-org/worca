#!/usr/bin/env node
// tools/verify-settings-links-cdp.mjs — proves in Chrome that every link to a Settings card shows that card, also when the
// parts of the page load after the jump: every answer of the server is held back until the jump has arrived. For each link:
// the card is at the top of the page (or as far up as the page goes), its entry in the side menu is marked, and its first
// field has the focus. The links to a row of Models and of Connectors land the same way. Then that a person who scrolls
// meanwhile is left alone, that a repaint in the middle of the scroll does not leave it standing, and that a refused read
// stops no jump.
// Run: npm run verify:settings-links
import { connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const proof = createProof({ checks: proofChecks(import.meta.url), capMs: 15 * 60_000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { base, load } = await startProofServer({ home: await proof.tempDir('worca-settings-links-home-'), env: { WORCA_FLAGS: 'runLabels,toolPanel' } });
// Expert shows every card (docs/ui-levels.md).
const pin = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uiLevel: 'expert' }) });
if (!pin.ok) throw new Error(`could not pin the interface mode: HTTP ${pin.status}`);
for (let i = 0; i < 9; i += 1) {
  const r = await fetch(`${base}/api/mcp/servers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `srv${i}`, type: 'http', url: `https://example.com/mcp/${i}` }) });
  if (!r.ok) throw new Error(`could not add a connector: HTTP ${r.status}`);
}
const servers = (await (await fetch(`${base}/api/mcp/servers`)).json()).servers.map((s) => s.id);
const { SETTING_ENTRIES } = await load('ui/public/settings-index.mjs');
const links = SETTING_ENTRIES.filter((e) => e.type === 'card').map((e) => ({ href: e.href, id: e.href.split('/').pop() }));

const chrome = await connectCdp(await launchChrome({ args: ['--headless=new', '--window-size=1440,900', '--no-first-run',
  '--no-default-browser-check', '--use-mock-keychain', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] }));
const errors = [];

/** A tab opened on `hash`. `hold`: no answer of the server arrives before `release()`, or before `release(but)` for all but
 *  the ones `but` names; `refuse`: every read fails. */
async function open(hash, { hold = false, refuse = false } = {}) {
  const tab = await chrome.newTab('about:blank');
  let held = [];
  let keep = hold ? /./ : null;      // the addresses whose answers are held back
  let last = Date.now();      // the last request asked or answered
  const out = new Set();
  tab.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text));
  tab.on('Network.requestWillBeSent', (p) => { last = Date.now(); out.add(p.requestId); });
  for (const end of ['Network.loadingFinished', 'Network.loadingFailed']) tab.on(end, (p) => { last = Date.now(); out.delete(p.requestId); });
  const answer = ({ requestId }) => (refuse
    ? tab.send('Fetch.fulfillRequest', { requestId, responseCode: 500, body: '' })
    : tab.send('Fetch.continueRequest', { requestId })).catch(() => { /* the tab went on */ });
  tab.on('Fetch.requestPaused', (p) => { if (keep?.test(p.request.url)) held.push(p); else answer(p); });
  await tab.send('Runtime.enable'); await tab.send('Page.enable'); await tab.send('Network.enable');
  await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
  await tab.send('Page.navigate', { url: `${base}/${hash}` });
  const ev = async (expression) => {
    const r = await tab.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${hash}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  const until = async (what, fn) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(50)) if (await fn()) return;
    throw new Error(`${hash}: ${what} did not happen in 20 s`);
  };
  // Half a second of frames without a move: the scroll has ended, and a jump that found it standing has made the rest.
  const still = async () => {
    await until('the page', () => ev(`document.readyState === 'complete' && !!document.querySelector('.main')`));
    await ev(`new Promise((done) => {
      const box = document.querySelector('.main');
      let was = '', same = 0;
      const look = () => {
        const now = box.scrollTop + '/' + box.scrollHeight;
        same = now === was ? same + 1 : 0; was = now;
        if (same < 30) requestAnimationFrame(look); else done();
      };
      look();
    })`);
  };
  return {
    ...tab, ev, still, until,
    async release(but = null) {
      const all = held;
      held = []; keep = but;
      for (const p of all) if (but?.test(p.request.url)) held.push(p); else await answer(p);
    },
    async loaded() { await until('the end of the loading', () => out.size === 0 && Date.now() - last > 400); await still(); },
    close: () => tab.send('Page.close').catch(() => { /* gone with its answer */ }),
  };
}

const where = (at) => `(() => {
  const card = document.querySelector(${JSON.stringify(at)}), box = document.querySelector('.main');
  const by = card.getBoundingClientRect().top - box.getBoundingClientRect().top - parseFloat(getComputedStyle(card).scrollMarginTop);
  const field = card.querySelector('input, select, textarea');
  const entry = document.querySelector('.settings-sub a[data-card="' + card.id + '"]');
  return { shown: card.getClientRects().length > 0, off: Math.round(by), end: box.scrollTop >= box.scrollHeight - box.clientHeight - 2,
    focus: !field || document.activeElement === field, at: document.activeElement.id || document.activeElement.tagName,
    marked: !entry || entry.getAttribute('aria-current') === 'true' };
})()`;
const landed = (m) => m.shown && (Math.abs(m.off) <= 2 || (m.end && m.off > 0));

proof.check('there are links to Settings cards', links.length >= 29, `${links.length}`);
for (const { href, id } of links) {
  const page = await open(href, { hold: true });
  await page.still();
  await page.release();
  await page.loaded();
  const m = await page.ev(where(`#${id}`));
  proof.check(`${href}: the card is where its link says`, landed(m), m);
  proof.check(`${href}: its menu entry is marked and its first field has the focus`, m.marked && m.focus, m);
  await page.close();
}

// The rows of these pages have no id, and a list draws all of them anew with every answer that concerns it: which harnesses
// are ready comes last here.
const LOW = { width: 1440, height: 560, deviceScaleFactor: 1, mobile: false };   // so that every row has a way to go
for (const [href, at] of [
  ['#models/model/claude-haiku-4-5', '.mdl-row[data-id="claude-haiku-4-5"]'],
  ['#models/providers/sound', '.mv-pv-card[data-row="sound"]'],
  [`#connectors/servers/${encodeURIComponent(servers[5])}`, `.cx-row[data-server="${servers[5]}"]`],
]) {
  const page = await open(href, { hold: true });
  await page.send('Emulation.setDeviceMetricsOverride', LOW);
  await page.still();
  await page.release(/\/api\/engines/);
  await page.until('the row', () => page.ev(`!!document.querySelector(${JSON.stringify(at)})`));
  await page.still();
  await page.release();
  await page.loaded();
  const m = await page.ev(where(at));
  proof.check(`${href}: the row is where its link says`, landed(m), m);
  await page.close();
}

{ const [far] = links.filter((l) => l.id === 'e2b-settings-card');
  const page = await open(far.href, { hold: true });
  await page.still();
  await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 500, deltaX: 0, deltaY: -600 });
  await page.still();
  const before = await page.ev(where(`#${far.id}`));
  await page.release();
  await page.loaded();
  const after = await page.ev(where(`#${far.id}`));
  proof.check('a person who scrolled away while the page loads is not pulled back', !landed(before) && !landed(after), { before, after });
  await page.close(); }

// The Jobs tab of Models draws its blocks anew while the page still scrolls to one, and writes the page's position back.
// Chrome then leaves its smooth scroll standing and sends no `scrollend`.
{ const page = await open('#runs');
  await page.send('Emulation.setDeviceMetricsOverride', LOW);
  const stands = [];
  for (const part of ['steps', 'helpers', 'design']) {
    await page.ev(`location.hash = '#runs'`);
    await page.loaded();
    await page.ev(`location.hash = '#models/jobs/${part}'`);
    await page.loaded();
    const m = await page.ev(where(`#jobs-${part}`));
    if (!landed(m)) stands.push({ part, ...m });
  }
  proof.check('a repaint in the middle of the scroll does not leave it standing', stands.length === 0, stands);
  await page.close(); }

// On a second visit the blocks of the Jobs tab stand there from the first one, and the read behind the link is still to come.
{ const page = await open('#models/jobs');
  await page.send('Emulation.setDeviceMetricsOverride', LOW);
  await page.loaded();
  const top = `document.querySelector('.main').scrollTop`;
  for (const scrolls of [true, false]) {
    await page.ev(`location.hash = '#runs'`);
    await page.loaded();
    await page.release(/\/api\/settings/);
    await page.ev(`location.hash = '#models/jobs/helpers'`);
    await page.still();
    if (scrolls) await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 300, deltaX: 0, deltaY: 120 });
    await page.still();
    const before = await page.ev(top);
    await page.release();
    await page.loaded();
    const after = await page.ev(top);
    const m = await page.ev(where('#jobs-helpers'));
    if (scrolls) proof.check('a second visit: a person who scrolled before the read lands is left where they are', before > 0 && after === before && !landed(m), { before, after, ...m });
    else proof.check('a second visit: the link lands once the read is there', landed(m), { before, after, ...m });
  }
  await page.close(); }

{ const page = await open('#settings/general/about-card', { refuse: true });
  await page.loaded();
  const m = await page.ev(where('#about-card'));
  proof.check('a page whose reads are all refused still shows the card of its link', landed(m), m);
  await page.close(); }

proof.check('no page errors', errors.length === 0, errors.slice(0, 3));
await proof.shutdown();
