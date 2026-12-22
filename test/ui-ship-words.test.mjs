// test/ui-ship-words.test.mjs — the shared ship label and done-state words (audit F-7, F-11).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { CREATE_PR_LABEL, VIEW_PR_LABEL, createPrLabel, viewPrLabel, doneStatusWord } from '../ui/public/ship-words.mjs';
import { ACTION_LABEL } from '../src/shared/run-model.mjs';
import { PR_SEQUENCE_WAITING } from '../src/shared/pr-auto.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { openScheduleSheet, closeScheduleSheet } from '../ui/public/schedule-sheet.mjs';
import { whenLabel } from '../ui/public/runs-list.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { detailOn, openDetail, ROW } from './helpers/history-detail-boot.mjs';
import { helloRun } from './helpers/run-page-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const app = useSharedApp({ before, beforeEach, after });

const read = (p) => readFileSync(new URL(`../ui/public/${p}`, import.meta.url), 'utf8');
const noComments = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');

test('CREATE_PR_LABEL and doneStatusWord', () => {
  assert.equal(CREATE_PR_LABEL, 'Create PR');
  assert.equal(doneStatusWord('ready'), 'Ready to ship');
  assert.equal(doneStatusWord('in-review'), 'In review');
  assert.equal(doneStatusWord('merged'), 'Merged');
  assert.equal(doneStatusWord('needs-you'), 'Needs you');
  assert.equal(doneStatusWord('running'), '');
  assert.equal(createPrLabel(1), 'Create PR');
  assert.equal(createPrLabel(3), 'Create 3 PRs');
  assert.equal(viewPrLabel(812), 'View PR #812');
  assert.equal(viewPrLabel(), 'View PR');
  assert.equal(ACTION_LABEL.ship, CREATE_PR_LABEL, 'run-model keeps its own copy (the server cannot import ui/public)');
  assert.equal(ACTION_LABEL['open-pr'], VIEW_PR_LABEL);
});

const BANS = [
  // The lookbehind lets the adjective through ("any open PR", "the open pull request"); the verb and the old labels fail.
  [/(?<!\b(?:[Aa]n|[Aa]ny|[Tt]he|[Ii]ts|[Nn]o|[Oo]ne|[Ee]very) )\b[Oo]pen(?:s|ing|ed)? (?:a |the |one |this |\$\{[^}]*\} )?(?:PR|[Pp]ull request)s?\b/, 'open is not a PR verb: say Create PR / create a PR'],
  [/\b(?:PRs?|[Pp]ull requests?) (?:(?:was|were|is|are|can be|cannot be|could not be) )?opened\b/, 'say "PR created"'],
  [/Create pull request/, 'say "Create PR"'],
  [/Could not open Create PR/, 'say "Could not create PR"'],
];
const literals = (src) => src.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) || [];
// Sentences a plan of record fixes word for word, each named: plan 04 C11 step 6's run-log line for a run sequence
// member under "one pull request at the end" (pinned by test/pr-auto-finish.test.mjs). Only the exact literal passes.
const FIXED_BY_PLAN = new Set([`'${PR_SEQUENCE_WAITING}'`]);
const walkFrom = (root, dir = '') => readdirSync(new URL(`../${root}/${dir}`, import.meta.url), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'vendor' ? [] : walkFrom(root, `${dir}${e.name}/`)) : /\.(mjs|js)$/.test(e.name) ? [`${root}/${dir}${e.name}`] : []);
const readRepo = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const banHits = (src) => literals(noComments(src).replace(/\/\*[\s\S]*?\*\//g, ''))
  .filter((lit) => !FIXED_BY_PLAN.has(lit))
  .flatMap((lit) => BANS.filter(([re]) => re.test(lit)).map(([, why]) => `${lit.slice(0, 80)} (${why})`));

test('PR wording guard: it catches the old words (mutation check)', () => {
  assert.equal(banHits("items.push({ label: `Open PR #${p.number}` });").length, 1);
  assert.equal(banHits("announce(ctx, 'Pull request opened');").length, 1);
  assert.equal(banHits("okBtn.textContent = 'Create pull request';").length, 1);
  assert.equal(banHits("const t = `Could not open PR: ${e.message}`;").length, 1);
  assert.equal(banHits(`const w = '${PR_SEQUENCE_WAITING}';`).length, 0, 'the sentence plan 04 fixes passes');
  assert.equal(banHits("const w = 'The run sequence opens one pull request.';").length, 1, 'only that exact sentence');
  assert.equal(banHits("// Open PR #1 in a comment\nconst x = 'View PR #1';").length, 0, 'comments and the new words pass');
  assert.equal(banHits("const a = 'any open PR stay untouched'; const b = 'The open pull request is unchanged.';").length, 0, 'open as an adjective passes');
});

test('PR wording: no string literal uses "open" as a PR verb or says "Create pull request"', () => {
  const files = [...walkFrom('ui/public'), ...walkFrom('src/shared'), 'ui/server.mjs'];
  assert.ok(files.includes('ui/public/app.js') && files.includes('ui/public/run-head.mjs'), 'precondition: the walk reaches app.js');
  const hits = files.flatMap((f) => banHits(readRepo(f)).map((h) => `${f}: ${h}`));
  const html = readIndexHtml().replace(/<!--[\s\S]*?-->/g, '');
  for (const [re, why] of BANS) if (re.test(html)) hits.push(`index.html: ${re} (${why})`);
  assert.deepEqual(hits, []);
});

test('PR wording: buttons and dialog titles in index.html say "PR"; the Create PR dialog title equals its confirm', () => {
  const page = new JSDOM(readIndexHtml()).window.document;
  for (const b of page.querySelectorAll('button')) assert.doesNotMatch(b.textContent, /pull request/i, b.outerHTML.slice(0, 80));
  for (const d of page.querySelectorAll('[role="dialog"]')) {
    assert.doesNotMatch(d.getAttribute('aria-label') || '', /pull request/i, d.id);
    const h = d.querySelector('h2');
    if (h) assert.doesNotMatch(h.textContent, /pull request/i, d.id);
  }
  const m = page.getElementById('shipit-modal');
  assert.equal(m.getAttribute('aria-label'), CREATE_PR_LABEL);
  assert.equal(m.querySelector('.shipit-title').textContent, CREATE_PR_LABEL);
  assert.equal(m.querySelector('.shipit-ok').textContent.trim(), CREATE_PR_LABEL);
});

test('PR words: no JS module under ui/public repeats the Create PR / View PR(s) literal; ship-words.mjs owns them', () => {
  // index.html keeps 'Create PR' as the static fallback that setShipItLabel overwrites on every open.
  const files = walkFrom('ui/public').filter((f) => f !== 'ui/public/ship-words.mjs');
  const hits = files.filter((f) => /['"`](?:Create PR|View PRs?)['"`]/.test(noComments(readRepo(f))));
  assert.deepEqual(hits, [], 'read the label from ui/public/ship-words.mjs');
});

test('no "Ship it" or "View pull request" label is left in ui/public (comments aside)', () => {
  const html = readIndexHtml().replace(/<!--[\s\S]*?-->/g, '');
  assert.equal(html.includes('Ship it'), false, 'the shell markup');
  const walk = (dir) => readdirSync(new URL(`../ui/public/${dir}`, import.meta.url), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${dir}${e.name}/`) : /\.(mjs|js)$/.test(e.name) ? [`${dir}${e.name}`] : []);
  const files = walk('');
  assert.ok(files.includes('app.js') && files.includes('chat/run-line-row.mjs'), 'precondition: the walk reaches app.js and chat/');
  for (const f of files) {
    const src = noComments(read(f)).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/['"`][^'"`\n]*\bShip it\b/.test(src), false, `${f}: a "Ship it" string literal`);
    assert.equal(/['"`][^'"`\n]*View pull request/.test(src), false, `${f}: say "View PR"`);
  }
});

test('the run pages, the schedule sheet and New run say a time in the Runs list\'s own words', async () => {
  await checkRows([
    { name: 'the saved run page: the day names the clock already, so there is no second one', run: async () => {
      await openDetail(await detailOn(app).detail(), '');
      const meta = app.document.querySelector('#hist-detail .hd-meta');
      assert.equal(meta.querySelector('.hd-day').textContent, whenLabel(ROW.startedAt));
      assert.equal(meta.querySelector('.hd-clock'), null);
    } },
    { name: 'the live run page', run: async () => {
      const startedAt = '2026-08-19T10:00:00Z';
      const runId = app.uid();
      helloRun(app, { runId, pipelineId: `p-${runId}`, startedAt });
      app.go(`running/${runId}`); await app.settle(6);
      assert.equal(app.document.querySelector('#run-detail .rd-meta .rd-clock').textContent, `started ${whenLabel(startedAt)}`);
    } },
    { name: 'the schedule sheet\'s sentence', run: () => {
      const at = Math.ceil(Date.now() / 60_000) * 60_000 + 40 * 86_400_000;
      void openScheduleSheet({ initial: { scheduledFor: new Date(at).toISOString() } });
      try { assert.equal(app.document.querySelector('.sched-sentence b').textContent, `Once, on ${whenLabel(at)}`); } finally { closeScheduleSheet(); }
    } },
    { name: 'New run\'s line for the time that waits on the form', run: async () => {
      const { window, document: doc } = app;
      app.go('new'); await app.settle(6);
      doc.getElementById('start-menu-schedule').click(); await app.settle(6);
      const dialog = doc.getElementById('schedule-dialog');
      const type = (sel, value) => { const n = dialog.querySelector(sel); n.value = value; n.dispatchEvent(new window.Event('input', { bubbles: true })); };
      const day = new Date(Date.now() + 40 * 86_400_000);
      dialog.querySelector('[data-preset="once"]').click();
      type('#sx-ns-date', `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`);
      type('#sx-ns-date-time', '02:00');
      dialog.querySelector('.sx-ns-ok').click(); await app.settle(6);
      try { assert.equal(doc.getElementById('new-sched-text').textContent, `Starts ${whenLabel(day.setHours(2, 0, 0, 0))}`); } finally { doc.getElementById('new-sched-clear').click(); }
    } },
  ]);
});
