#!/usr/bin/env node
// tools/verify-flags-cdp.mjs — proves in Chrome that a feature flag turned on or off in one tab shows or hides what it
// gates in another tab at once, through the `flags` WebSocket frame, with no reload (docs/feature-flags.md).
// The flag is turned on with its Labs switch in tab A and off again through window.__np.flags.set; the page names it:
// the first [data-flag][data-flag-chip] element of Settings whose flag is off.
// Run: npm run verify:flags [-- --report-only]
import { connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const proof = createProof({ checks: proofChecks(import.meta.url) });
const { log, check } = proof;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a home of the proof's own + the app server in process. This proof PATCHes flags and settings.json lives under
// HOME, so the developer's real settings are never rewritten. The server listens with its /ws: the flags frame needs it.
const { base } = await startProofServer({ home: await proof.tempDir('worca-flags-home-'), env: { WORCA_FLAGS: undefined } });
log(`server on ${base}`);

// ---- Chrome
const cdp = await connectCdp(await launchChrome({ args: ['--headless=new', '--disable-gpu', '--use-mock-keychain', '--window-size=1400,1000'] }),
  { timeoutMs: 0 });

/** A new tab on `url`, with its own session: { send, evalJs, pageErrors }. */
async function openPage(url) {
  const { send, on } = await cdp.newTab(url);
  const pageErrors = [];
  on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.exception?.description || 'exception'));
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    return r.result.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  for (let t0 = Date.now(); Date.now() - t0 < 15000;) {
    if (await evalJs(`document.readyState === 'complete' && location.href !== 'about:blank'`).catch(() => false)) break;
    await sleep(100);
  }
  return { send, evalJs, pageErrors };
}

const A = await openPage(`${base}/#settings/experimental`);
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(50); } return false; };

const booted = (p) => until(() => p.evalJs('!!window.__np && !!window.__np.flags'), 15000);
await booted(A);
const gated = await A.evalJs(`(() => {
  const on = (document.documentElement.dataset.flags || '').split(' ');
  const el = [...document.querySelectorAll('.settings-pane [data-flag][data-flag-chip]')].find((n) => !on.includes(n.dataset.flag));
  return el ? { flag: el.dataset.flag, pane: el.closest('.settings-pane').dataset.tab } : null;
})()`);
if (!gated) {
  check('Settings has an element behind an off flag', false, 'none is left: point this proof at another [data-flag] element');
  throw new Error('no element of Settings is behind an off flag');
}
const { flag, pane } = gated;
log(`flag ${flag}, in Settings pane "${pane}"`);
// The pane's own link: its tab can be hidden at this interface mode, the link opens it at every one.
const B = await openPage(`${base}/#settings/${pane}`);
const EL = `document.querySelector('.settings-pane[data-tab="${pane}"] [data-flag="${flag}"][data-flag-chip]')`;
const SWITCH = `document.querySelector('[data-flag-switch="${flag}"]')`;
const gateOpen = (p) => p.evalJs(`getComputedStyle(${EL}).display !== 'none'`);   // the gate alone: tab A shows another pane
const onScreen = (p) => p.evalJs(`${EL}.getClientRects().length > 0`);

// Both tabs booted and their sockets said hello (the flags frame only reaches an open socket).
await booted(B);
await until(() => A.evalJs(`!!${SWITCH}`));
await sleep(500);
check('first paint: the element is hidden in both tabs (flag off, no flash)', !(await gateOpen(A)) && !(await gateOpen(B)));
await A.evalJs(`${SWITCH}.click()`);
check('its Labs switch in tab A shows it in tab B within a second, no reload', await until(() => onScreen(B), 1000));
check('tab B\'s chip links to the row', await B.evalJs(`!!document.querySelector('.settings-pane[data-tab="${pane}"] a.flag-chip[href="#settings/experimental/${flag}"]')`));
await A.evalJs(`window.__np.flags.set(${JSON.stringify(flag)}, false)`);
check('off in tab A hides it again in tab B', await until(async () => !(await gateOpen(B)), 1000));
check('no page errors', A.pageErrors.length + B.pageErrors.length === 0, [...A.pageErrors, ...B.pageErrors].join(' | '));
await proof.shutdown();
