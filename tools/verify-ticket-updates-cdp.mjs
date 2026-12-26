#!/usr/bin/env node
// Usage: npm run verify:ticket-updates (env: TU_SHOTS=<folder>, TU_WATCHDOG_MS, CHROME_BIN, CDP_PORT)
import { mkdtemp, mkdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const proof = createProof({ checks: proofChecks(import.meta.url), capMs: Number(process.env.TU_WATCHDOG_MS || 6 * 60_000), capCode: 1 });
const { check, log } = proof;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SHOTS = process.env.TU_SHOTS || await mkdtemp(path.join(tmpdir(), 'worca-tu-shots-'));

const home = await proof.tempDir('worca-tu-home-');
const { base, load } = await startProofServer({ home, env: { WORCA_FLAGS: 'ticketUpdates' },
  async seed(load) {
    const { linkPlugin } = await load('src/core/plugin-store.mjs');
    const { createProfile, writePluginConfig } = await load('src/core/plugin-config.mjs');
    const { setUiLevel, setSecretVaultEnabled } = await load('src/core/settings.mjs');
    await setUiLevel('advanced');
    // Why: With the vault on, the fake token would put a key into the person's real OS key store.
    await setSecretVaultEnabled(false);
    await linkPlugin('jira-source', fileURLToPath(new URL('../plugins/jira-source', import.meta.url)));
    createProfile('jira-source', 'acme', 'Acme');
    await writePluginConfig('jira-source', [{ key: 'baseUrl', type: 'text' }, { key: 'token', type: 'text', secret: true }],
      { baseUrl: 'https://acme.atlassian.net', token: 'tok-proof' }, 'acme');
  } });
const { readTicketUpdates, readPluginState } = await load('src/core/plugin-config.mjs');
const { createPipeline } = await load('src/core/runs/run-create.mjs');
const { retryWriteback } = await load('src/core/sources.mjs');
const { getDb } = await load('src/core/db.mjs');
log(`server on ${base}`);

// Why: On a busy CI runner Chrome sometimes ends before it opens its page: one launch is not enough.
async function startChrome(attempt = 1) {
  try {
    return await launchChrome({ args: ['--headless=new', '--disable-gpu', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check', '--window-size=1400,1000'] });
  } catch (e) {
    if (attempt === 3) throw e;
    log(`launch ${attempt}: ${e.message}`);
    return startChrome(attempt + 1);
  }
}
async function openPage(url) {
  // Why: The first calls wait for the page's load, which can take over a minute on a busy machine.
  const { send, on } = await (await connectCdp(await startChrome(), { timeoutMs: 0 })).newTab(url);
  const pageErrors = [];
  on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => pageErrors.push(d?.exception?.description || 'exception'));
  const net = { inflight: new Map(), changedAt: Date.now(), refreshed: false };
  const watched = (url) => /\/api\/(plugins|marketplaces)\b/.test(url || '');
  on('Network.requestWillBeSent', ({ requestId, request }) => {
    if (!watched(request?.url)) return;
    net.inflight.set(requestId, request.url);
    net.changedAt = Date.now();
  });
  for (const end of ['Network.loadingFinished', 'Network.loadingFailed']) on(end, ({ requestId }) => {
    if (!net.inflight.has(requestId)) return;
    if (net.inflight.get(requestId).includes('/api/marketplaces/refresh')) net.refreshed = true;
    net.inflight.delete(requestId);
    net.changedAt = Date.now();
  });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    return r.result.value;
  };
  await send('Network.enable');
  await send('Runtime.enable');
  await send('Page.enable');
  // Why: A cold headless Chrome on a busy machine can need over a minute to load the app's modules.
  let loaded = false;
  for (let t0 = Date.now(); !loaded && Date.now() - t0 < 120_000;) {
    loaded = await evalJs(`document.readyState === 'complete' && location.href !== 'about:blank'`).catch(() => false);
    if (!loaded) await sleep(100);
  }
  check('the page loaded', loaded);
  log('page loaded');
  return { send, evalJs, pageErrors, net };
}

const A = await openPage(`${base}/#marketplace/installed`);
const until = async (fn, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await sleep(60); }
  return false;
};
const js = (body) => A.evalJs(`(() => { ${body} })()`);
const has = (sel) => js(`return !!document.querySelector(${JSON.stringify(sel)});`);
const click = async (sel) => {
  const ok = await js(`const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return false; n.click(); return true;`);
  if (!ok) check(`click: ${sel} is on the page`, false);
  return ok;
};
const textOf = (sel) => js(`return document.querySelector(${JSON.stringify(sel)})?.textContent ?? null;`);
const openSheet = async () => {
  const listed = await until(() => has('button.mk-name[data-name="jira-source"]'), 60000);
  check('the jira-source row is listed', listed, listed ? '' : JSON.stringify(await js(`return { at: location.href,
    rows: [...document.querySelectorAll('.mk-name')].map((n) => n.dataset.name || n.textContent.trim()),
    text: (document.querySelector('main') || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 300) };`).catch((e) => String(e))));
  // Why: The background refresh repaints the sheet and can close an open popover: wait for its end first.
  await until(() => A.net.refreshed, 30000);
  await until(async () => A.net.inflight.size === 0 && Date.now() - A.net.changedAt >= 800
    && !(await has('.mk-refresh[aria-busy="true"]')), 30000);
  await js(`for (const s of document.querySelectorAll('.mk-tu')) s.dataset.stale = '1'; return true;`);
  await click('button.mk-name[data-name="jira-source"]');
  return until(() => js(`const host = document.getElementById('mk-sheet-host'); const s = document.querySelector('#mk-sheet .mk-tu:not([data-stale])');
    return !!host && !host.classList.contains('hidden') && !!s && !s.hidden && !!s.querySelector('.mk-tu-rules');`), 15000);
};
const reveal = (sel, block = 'center') => js(`const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return false;
  n.scrollIntoView({ block: ${JSON.stringify(block)} }); return true;`);
const shot = async (name) => {
  await mkdir(SHOTS, { recursive: true });
  const { data } = await A.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const setTheme = async (t) => {
  await A.evalJs(`(() => { const r = document.documentElement; if (${JSON.stringify(t)}) r.dataset.theme = ${JSON.stringify(t)}; else delete r.dataset.theme; })()`);
  await sleep(150);
  await until(() => A.evalJs(`document.getAnimations().length === 0`), 3000);
};
const lowContrast = (sels) => A.evalJs(`(() => {
  const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const ground = (el) => { const layers = [];
    for (let n = el; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
    let g = [255, 255, 255, 1]; for (const l of layers.reverse()) g = over(l, g); return g; };
  const lum = (c) => { const v = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const out = [];
  let seen = 0;
  for (const root of document.querySelectorAll(${JSON.stringify(sels.join(', '))})) {
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (![...el.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim())) continue;
      if (!el.getClientRects().length || el.closest('[hidden], [aria-hidden="true"], button:disabled')) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden') continue;
      seen += 1;
      const bg = ground(el); const ink = over(rgba(cs.color), bg);
      const [a, b] = [lum(ink), lum(bg)]; const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const px = parseFloat(cs.fontSize); const large = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push([el.textContent.trim().slice(0, 40), Math.round(ratio * 100) / 100, cs.color, 'rgb(' + bg.slice(0, 3).map(Math.round).join(', ') + ')']);
    }
  }
  if (!seen) out.push(['no visible text matched', ${JSON.stringify(sels.join(', '))}]);
  return out; })()`);
const contrastBoth = async (sels, board) => {
  const was = await A.evalJs(`document.documentElement.dataset.theme || ''`);
  await setTheme('light');
  const light = await lowContrast(sels);
  await shot(`${board}-light`);
  await setTheme('dark');
  const dark = await lowContrast(sels);
  await shot(`${board}-dark`);
  await setTheme(was);
  return { light, dark };
};
const aa = (name, r) => {
  check(`light: ${name} is AA`, r.light.length === 0, JSON.stringify(r.light));
  check(`dark: ${name} is AA`, r.dark.length === 0, JSON.stringify(r.dark));
};
const SHOP_MOVE = '#mk-sheet .mk-tu-rule[data-project="SHOP"] .mk-tu-move';
const resolvedShown = () => js(`return [...document.querySelectorAll('.mk-tu-movepop [role="option"] .mk-tu-opt-t')].some((o) => o.textContent === 'Resolved');`);
const geometry = async (where, popSel, btnSel) => {
  const g = await js(`const p = document.querySelector(${JSON.stringify(popSel)}); const b = document.querySelector(${JSON.stringify(btnSel)});
    if (!p || !b) return { missing: !p ? ${JSON.stringify(popSel)} : ${JSON.stringify(btnSel)} };
    const pr = p.getBoundingClientRect(); const br = b.getBoundingClientRect(); const r = (x) => Math.round(x);
    return { pop: [r(pr.top), r(pr.bottom)], btn: [r(br.top), r(br.bottom)], vh: innerHeight,
      clear: pr.top >= br.bottom - 1 || pr.bottom <= br.top + 1, inside: pr.bottom <= innerHeight + 1 && pr.top >= -1 };`);
  check(`${where}: it does not cover its button`, !g.missing && g.clear, JSON.stringify(g));
  check(`${where}: it stays inside the viewport`, !g.missing && g.inside, JSON.stringify(g));
};
const openMoveList = async (where) => {
  await reveal('#mk-sheet .mk-tu-rule[data-project="SHOP"]');
  if (!(await click(SHOP_MOVE))) return false;
  const shown = await until(resolvedShown, 15000);
  if (shown) await geometry(`${where}: the move listbox`, '.mk-tu-movepop', SHOP_MOVE);
  return shown;
};
const closeMoveList = () => js(`const b = document.querySelector(${JSON.stringify(SHOP_MOVE)}); if (!b) return 'no SHOP move select';
  b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return !document.querySelector('.mk-tu-movepop') || 'the listbox is still open';`);
const sixRows = () => js(`return document.querySelectorAll('.mk-tu-projpop .mk-tu-prow').length === 6;`);
const openPopover = async (where) => {
  await reveal('#mk-sheet .mk-tu-add-projects');
  if (!(await click('#mk-sheet .mk-tu-add-projects'))) return false;
  const shown = await until(sixRows, 15000);
  if (shown) await geometry(`${where}: the projects popover`, '.mk-tu-projpop', '#mk-sheet .mk-tu-add-projects');
  return shown;
};
const keyInSearch = async (key) => {
  const ok = await js(`const q = document.querySelector('.mk-tu-projpop .mk-tu-search'); if (!q) return false;
    q.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); return true;`);
  if (!ok) check(`${key} in the popover's search box: the box is on the page`, false);
  return ok;
};

check('the manage sheet shows Ticket updates', await openSheet());
check('its header names the connection', (await textOf('#mk-sheet .mk-tu-head .mk-meta')) === 'Acme (acme)');
check('the projects popover lists the six projects', await openPopover('desktop, picking'));
check('the focus is in the popover\'s search box', await js(`return document.activeElement === document.querySelector('.mk-tu-projpop .mk-tu-search');`));
await click('.mk-tu-projpop .mk-tu-prow[data-value="SHOP"]');
await keyInSearch('ArrowDown');
await keyInSearch('Enter');
check('SHOP (a click) and CRM (ArrowDown, Enter) are picked', await js(`const sel = (v) => document.querySelector('.mk-tu-projpop .mk-tu-prow[data-value="' + v + '"]')?.getAttribute('aria-selected');
  return sel('SHOP') === 'true' && sel('CRM') === 'true' && sel('OPS') === 'false';`));
check('the focus stayed in the search box', await js(`return document.activeElement === document.querySelector('.mk-tu-projpop .mk-tu-search');`));
check('the footer counts the picks', (await textOf('.mk-tu-pcount')) === '2 picked · 6 projects on Acme', await textOf('.mk-tu-pcount'));
await click('.mk-tu-projpop .mk-tu-done');
check('Done closes the popover', await until(async () => !(await has('.mk-tu-projpop'))));
check('two chips, SHOP and CRM', await until(() => js(`return [...document.querySelectorAll('#mk-sheet .mk-tu-chip')].map((c) => c.dataset.value).join() === 'SHOP,CRM';`)));

check('Add a project rule is on the page and enabled', await until(() => js(`const b = document.querySelector('#mk-sheet .mk-tu-add-rule');
  return !!b && !b.disabled && b.getClientRects().length > 0;`)));
// Why: The section can still repaint after Done and lose a click, so click until the row is there.
let addedRow = false;
for (let i = 0; i < 3 && !addedRow; i += 1) {
  if (!(await has('#mk-sheet .mk-tu-project'))) await click('#mk-sheet .mk-tu-add-rule');
  addedRow = await until(() => has('#mk-sheet .mk-tu-project'), 5000);
}
check('the new row has a Project select', addedRow);
const projectChoices = () => js(`const s = document.querySelector('#mk-sheet .mk-tu-project');
  return s ? [...s.options].filter((o) => o.value).map((o) => o.value).join() : null;`);
check('its Project select offers only SHOP and CRM', await until(async () => (await projectChoices()) === 'SHOP,CRM'), String(await projectChoices()));
check('the Project select takes SHOP', await js(`const s = document.querySelector('#mk-sheet .mk-tu-project'); if (!s) return false;
  s.value = 'SHOP'; s.dispatchEvent(new Event('change', { bubbles: true })); return true;`));
check('the row became the SHOP rule', await until(() => has('#mk-sheet .mk-tu-rule[data-project="SHOP"]')));
check("SHOP's statuses load into the listbox", await openMoveList('desktop, picking'));
check('the listbox has a Resolved option to click', await js(`const o = [...document.querySelectorAll('.mk-tu-movepop [role="option"]')]
  .find((n) => n.querySelector('.mk-tu-opt-t')?.textContent === 'Resolved'); if (!o) return false; o.click(); return true;`));
check('the select shows Resolved', await until(async () => (await textOf(`${SHOP_MOVE} .mk-tu-move-t`)) === 'Resolved'), await textOf(`${SHOP_MOVE} .mk-tu-move-t`));

await reveal('#mk-sheet .mk-tu', 'start');
aa('the section', await contrastBoth(['#mk-sheet .mk-tu'], 'board1-section'));
check('the move listbox opens with the statuses', await openMoveList('desktop'));
aa('the open move listbox', await contrastBoth(['.mk-tu-movepop'], 'board4-listbox'));
let closed = await closeMoveList();
check('Esc closes the listbox', closed === true, closed);
check('the projects popover opens', await openPopover('desktop'));
aa('the open projects popover', await contrastBoth(['.mk-tu-projpop'], 'board3-popover'));
await click('.mk-tu-projpop .mk-tu-done');

await setTheme('light');
await A.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
check('390 px: the page took the phone width', await until(() => js(`return window.innerWidth === 390;`)));
const phone = await js(`const row = document.querySelector('#mk-sheet .mk-tu-rule[data-project="SHOP"]'); const sel = row?.querySelector('.mk-tu-movewrap');
  const nameEl = row?.querySelector('.mk-tu-name'); const xEl = document.querySelector('#mk-sheet .mk-tu-x');
  const missing = [[row, 'the SHOP rule'], [sel, 'its .mk-tu-movewrap'], [nameEl, 'its .mk-tu-name'], [xEl, 'a chip ×']].filter(([n]) => !n).map(([, w]) => w);
  if (missing.length) return { missing };
  const r = row.getBoundingClientRect(); const s = sel.getBoundingClientRect(); const name = nameEl.getBoundingClientRect();
  const x = xEl.getBoundingClientRect();
  const buttons = [...document.querySelectorAll('#mk-sheet .mk-tu .btn, #mk-sheet .mk-tu-move')].filter((b) => b.getClientRects().length);
  return { below: s.top >= name.bottom - 1, wide: s.width >= r.width - 40, tall: buttons.every((b) => b.getBoundingClientRect().height >= 44),
    short: buttons.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.className + ' ' + Math.round(b.getBoundingClientRect().height)),
    x: Math.round(x.width), scroll: document.documentElement.scrollWidth <= window.innerWidth };`);
check('390 px: the select sits below the name at full width', phone.below && phone.wide, JSON.stringify(phone));
check('390 px: every button and select is 44 px tall; the chip × is 32 px', phone.tall && phone.x === 32, JSON.stringify(phone));
check('390 px: no sideways scroll', phone.scroll, JSON.stringify(phone));
await reveal('#mk-sheet .mk-tu-rule[data-project="SHOP"]');
aa('390 px: the section', await contrastBoth(['#mk-sheet .mk-tu'], 'board6-phone'));
check('390 px: the listbox opens', await openMoveList('390 px'));
const optH = await js(`return [...document.querySelectorAll('.mk-tu-movepop [role="option"]')].map((o) => Math.round(o.getBoundingClientRect().height));`);
check('390 px: every listbox option is 44 px tall', optH.length > 0 && optH.every((h) => h >= 44), JSON.stringify(optH));
aa('390 px: the open move listbox', await contrastBoth(['.mk-tu-movepop'], 'board6-phone-listbox'));
closed = await closeMoveList();
check('390 px: Esc closes the listbox', closed === true, closed);
check('390 px: the popover opens', await openPopover('390 px'));
const rowH = await js(`return [...document.querySelectorAll('.mk-tu-projpop .mk-tu-prow')].map((r) => Math.round(r.getBoundingClientRect().height));`);
check('390 px: every popover row is 44 px tall', rowH.length === 6 && rowH.every((h) => h >= 44), JSON.stringify(rowH));
check('390 px: the popover fits the screen', await js(`const p = document.querySelector('.mk-tu-projpop'); if (!p) return false;
  const b = p.getBoundingClientRect(); return b.left >= 0 && b.right <= window.innerWidth;`));
aa('390 px: the open projects popover', await contrastBoth(['.mk-tu-projpop'], 'board6-phone-popover'));
await click('.mk-tu-projpop .mk-tu-done');
await A.send('Emulation.clearDeviceMetricsOverride');
check('the page is back at desktop width', await until(() => js(`return window.innerWidth > 390;`)));

await click('#mk-sheet [data-act="save"]');
check('Save closes the sheet', await until(() => js(`return document.getElementById('mk-sheet-host')?.classList.contains('hidden') === true;`), 15000));
const rec = readTicketUpdates('jira-source', 'acme', 'jira');
check('the record holds SHOP and CRM and the SHOP rule', !!rec && rec.projects.map((p) => p.value).join() === 'SHOP,CRM'
  && rec.rules.some((r) => r.project === 'SHOP' && r.target.kind === 'status' && r.target.value === '10012'), JSON.stringify(rec));
check('reopened: the sheet shows the saved rule', await openSheet()
  && (await until(async () => (await textOf(`${SHOP_MOVE} .mk-tu-move-t`)) === 'Resolved')));
check('reopened: the chips are SHOP and CRM', await js(`return [...document.querySelectorAll('#mk-sheet .mk-tu:not([data-stale]) .mk-tu-chip')].map((c) => c.dataset.value).join() === 'SHOP,CRM';`));
check('the old setting reads "Moved to Ticket updates."', await until(() => has('#mk-sheet .field[data-field="transitionOnComplete"] .mk-tu-moved')));

const listed = await A.evalJs(`(async () => {
  const { renderSourcePane } = await import('/source-pane.mjs');
  const call = (op, args) => fetch('/api/sources/call', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ plugin: 'jira-source', sourceId: 'jira', op, profile: 'acme', args }) }).then((r) => r.json()).then((j) => j.result);
  const pane = renderSourcePane({ plugin: 'jira-source', sourceId: 'jira', displayName: 'Jira',
    inputs: [{ key: 'project', type: 'remote-select', label: 'Project', optionsFrom: 'listProjects' }] }, { call, doc: document });
  document.body.append(pane);
  const s = pane.querySelector('select.sp-remote');
  if (!s) { pane.remove(); return 'no select.sp-remote in the source pane'; }
  s.dispatchEvent(new FocusEvent('focus'));   // the select loads on its first focus (a headless page may not take real focus)
  await s._load;
  const values = [...s.options].map((o) => o.value).join();
  pane.remove();
  return values; })()`);
check("New run's project select lists only SHOP and CRM", listed === 'SHOP,CRM', listed);
const projectDir = path.join(home, 'shop');
await mkdir(projectDir, { recursive: true });
const p = await createPipeline(projectDir, { promptText: '# Ship it', sourceType: 'plugin', title: 'Ship it',
  sourceMeta: { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', taskId: 'SHOP-7', project: 'SHOP', inputs: { writeBack: 'yes' }, url: null, title: 'Ship it' } });
getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(p.id);
const out = await retryWriteback(p.id);
const last = JSON.parse(readPluginState('jira-source', 'acme').lastReport || '{}');
check('a finished run reports with the SHOP rule\'s move', JSON.stringify(last.move) === JSON.stringify({ status: '10012', name: 'Resolved' }), JSON.stringify(last.move));
check('and hears what happened', out.note === 'Moved to Resolved.', JSON.stringify(out));

check('no page errors', A.pageErrors.length === 0, A.pageErrors.join(' | '));
console.log(`shots: ${SHOTS}`);
await proof.shutdown();
