// test/verify-run-monitor-cdp.test.mjs — the run monitor proof (tools/verify-run-monitor-cdp.mjs) keeps its one-level
// check (1d): #running/<id> opens Details on its Overview tab, the run card inside `.rd-details`, and no glance shows
// beside it. (The Live view beside-or-under matrix went with the glance.) Run page restyle run 07: the quiescence
// warning is proven in the saved row that needs you (8, 8b), and the row in a 320px Chat run panel (10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('verify:run-monitor keeps the one-level proof (1d) and the live graph in the card (1e)', () => {
  const src = readFileSync(new URL('../tools/verify-run-monitor-cdp.mjs', import.meta.url), 'utf8');
  for (const needle of ["check('1d'", '1d one level', '#run-detail .rd-details .rd-glance .rd-sheet',
    "one.mode === 'details'", '/overview/i', 'strayGlance', ':scope > .rd-glance:not([hidden])',
    "check('1e'", '.rd-sheet-nav > .rd-live:not([hidden]) .gv-world .node', "1e live graph: the card\\'s last block, under the cards",
    'live===nav.lastElementChild', "nav===q('.rd-sheet.rov').lastElementChild", "main=q('.rov-where > .rd-sheet-main')",
    "strip=q('.rd-sheet.rov > .rov-strip')", 'lg.top >= lg.leadBottom', 'lg.top >= lg.mainBottom', 'lg.top >= lg.stripBottom',
    'Math.abs(parseFloat(lg.wrap) - 320) < 1']) {
    assert.ok(src.includes(needle), needle);
  }
  // Run page restyle run 06: one column, so the graph is no longer beside the details.
  for (const gone of ['1d graph beside the card', '1d graph under the details', '.rd-live-switch', 'rd-live.is-in', 'lg.left >= lg.mainRight', '.rov-rest']) {
    assert.ok(!src.includes(gone), `the Live view proof is gone: ${gone}`);
  }
});

test('verify:run-monitor proves the row that needs you: the saved quiescence row (8b) and a 320px Chat run panel (10)', () => {
  const src = readFileSync(new URL('../tools/verify-run-monitor-cdp.mjs', import.meta.url), 'utf8');
  for (const needle of ['#hist-detail .rov-need[data-need="warnings"]:not([hidden])', "await import('/run-needs.mjs')", "await import('/run-overview.mjs')",
    "document.querySelector('#hist-detail .rov-lead > .rov-need')", 'paintRovNeed(host, null, {})',
    "check(10, '10 panel row: a cost pause in a 320px Chat run panel", '{ width: 320, height: 800, deviceScaleFactor: 1, mobile: false }',
    "await go('chat/new/run/rm000010')", "pauseReason: 'cost_pipeline', cost: 12.34", 'panel10.past.length === 0', "numOf('cost') === '$12.34'",
    "import { auditButtons, BUTTON_SPEC } from './button-audit.mjs'", "(${auditButtons})(document.querySelector('[data-chat-panel]')", 'audit10.length === 0']) {
    assert.ok(src.includes(needle), needle);
  }
  for (const gone of ['paintRunWarnings', '.hd-banners', 'ovNote']) assert.ok(!src.includes(gone), `no banner left to prove: ${gone}`);
});
