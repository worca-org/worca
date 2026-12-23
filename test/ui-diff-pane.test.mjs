// test/ui-diff-pane.test.mjs — the one renderer of a file's diff (ui/public/diff-pane.mjs) on the pages that draw with
// it: a live run's Diff tab and a Folder run's Changes tab read a long file to its end, a window of lines at a time.
// The saved run's Diff tab has its own files (test/ui-history-detail-diff*.test.mjs).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { helloRun, runPageOn } from './helpers/run-page-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { renderFileBody, renderPaneHead } from '../ui/public/diff-pane.mjs';

const app = useSharedApp({ before, beforeEach, after });
const bootApp = runPageOn(app);
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body, text: async () => String(body) });

const addedPatch = (path, lines) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`
  + `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
const binaryPatch = (path) => `diff --git a/${path} b/${path}\nnew file mode 100644\nBinary files /dev/null and b/${path} differ\n`;
const numbered = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

/** A live run's Diff tab over `files` ([path, lines]); `patch()` is read on every fetch. */
async function liveTab(files) {
  const runId = app.uid();
  const id = app.uid('p');
  const box = { files };
  const ctx = await bootApp({ fetchHandler: (url) => {
    if (url.endsWith(`/api/runs/${runId}/live-diff`)) {
      const added = box.files.reduce((n, [, lines]) => n + lines.length, 0);
      return ok({ results: { summary: { filesNew: box.files.length, filesChanged: 0, linesAdded: added, linesRemoved: 0 },
        newFiles: box.files.map(([path, lines]) => ({ path, status: 'A', added: lines.length, removed: 0 })), changedFiles: [] },
        patch: box.files.map(([path, lines]) => addedPatch(path, lines)).join(''), untrackedCapped: false });
    }
    return null;
  } });
  helloRun(ctx, { runId, pipelineId: id });
  ctx.go(`running/${runId}/details/diff`);
  await ctx.settle(8);
  return { ctx, box, sec: ctx.window.document.querySelector('#run-detail .rd-sec[data-sec="diff"]') };
}

/** A finished Folder run's Changes tab over `files` ([path, lines]; no lines: a binary file). `held`: how many of them the
 *  saved patch still holds, `cut`: whether the server says it was cut there. */
async function folderTab(files, { held = files.length, cut = held < files.length } = {}) {
  const runId = app.uid();
  const id = app.uid('p');
  const ctx = await bootApp({ fetchHandler: (url) => {
    if (url.endsWith(`/api/runs/${id}/changes`)) {
      return ok({ files: files.map(([path]) => ({ path, change: 'added' })), counts: { added: files.length, modified: 0, deleted: 0 }, patchTruncated: cut });
    }
    if (url.endsWith(`/api/runs/${id}/changes/patch`)) return ok(files.slice(0, held).map(([path, lines]) => (lines ? addedPatch(path, lines) : binaryPatch(path))).join(''));
    if (url.endsWith('/api/history')) return ok({ pipelines: [], ghAvailable: true });
    return null;
  } });
  helloRun(ctx, { runId, pipelineId: id, status: 'done', workMode: 'folder', projectDir: '/tmp/tax' });
  ctx.go(`running/${runId}/details/changes`);
  await ctx.settle(10);
  return { ctx, sec: ctx.window.document.querySelector('#run-detail .rd-sec[data-sec="changes"]') };
}

const SURFACES = [['a live run\'s Diff tab', liveTab], ['a Folder run\'s Changes tab', folderTab]];
const rowsOf = (sec) => sec.querySelectorAll('.hd-dl-row');
const lastText = (sec) => rowsOf(sec)[rowsOf(sec).length - 1].querySelector('.hd-dl-src').textContent;
const bodyOf = (sec) => sec.querySelector('.hd-diff-body');
const click = (ctx, node) => node.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));

test('a 4,500-line file reads to its last line', async () => {
  await checkRows(SURFACES.map(([name, open]) => ({ name, run: async () => {
    const { sec } = await open([['notes.txt', numbered(4500)]]);
    assert.equal(rowsOf(sec).length, 4500);
    assert.equal(lastText(sec), 'line 4500');
    assert.equal(sec.querySelector('.hd-dl-more'), null);
    assert.doesNotMatch(sec.textContent, /Showing the first/);
    assert.equal(bodyOf(sec).style.getPropertyValue('--hd-gutter-width'), 'calc(4ch + 16px)', 'the gutter fits four digits');
  } })));
});

test('a Folder run whose saved patch was cut says that a later file\'s lines are missing, not that it has none', async () => {
  const say = async (path, saved) => {
    const { ctx, sec } = await folderTab([['a.png', null], ['b.txt', numbered(2)]], saved);
    click(ctx, sec.querySelector(`.fc-file[data-path="${path}"]`));
    return bodyOf(sec).textContent;
  };
  await checkRows([
    ['past the cut', 'b.txt', { held: 1 }, /^\(all the changes together are too large: the lines of this file were not saved\)$/],
    ['a binary file before the cut', 'a.png', { held: 1 }, /no textual diff/],
    ['missing from a whole patch', 'b.txt', { held: 1, cut: false }, /no textual diff/],
    ['the whole patch', 'b.txt', {}, /line 2/],
  ].map(([name, path, saved, words]) => ({ name, run: async () => assert.match(await say(path, saved), words) })));
});

test('a 5,200-line file reads to its last line through Show more', async () => {
  await checkRows(SURFACES.map(([name, open]) => ({ name, run: async () => {
    const { ctx, sec } = await open([['notes.txt', numbered(5200)]]);
    assert.equal(rowsOf(sec).length, 5000);
    assert.equal(sec.querySelector('.hd-dl-more-hint').textContent, '5000 of 5200 lines shown');
    const more = sec.querySelector('button.hd-dl-more-btn');
    assert.equal(more.textContent, 'Show 200 more lines');
    click(ctx, more);
    assert.equal(rowsOf(sec).length, 5200);
    assert.equal(lastText(sec), 'line 5200');
    assert.equal(sec.querySelector('.hd-dl-more'), null);
    assert.equal(sec.querySelectorAll('.hd-dl-hunk').length, 1, 'the continued hunk gets no second header');
  } })));
});

test('a file over the parser\'s size cap says at its end that the diff is cut', async () => {
  const wide = Array.from({ length: 60 }, (_, i) => `${i + 1} ${'x'.repeat(9998)}`);
  await checkRows(SURFACES.map(([name, open]) => ({ name, run: async () => {
    const { sec } = await open([['wide.txt', wide]]);
    const shown = rowsOf(sec).length;
    assert.ok(shown > 0 && shown < wide.length, `${shown} rows`);
    assert.equal(bodyOf(sec).lastElementChild.textContent, '(large file, diff truncated)');
    assert.ok(bodyOf(sec).lastElementChild.classList.contains('hd-diff-trunc'));
  } })));
});

test('a live run\'s Refresh keeps the picked file open', async () => {
  const { ctx, box, sec } = await liveTab([['a.txt', ['one']], ['b.txt', ['two']]]);
  const rowFor = (path) => [...sec.querySelectorAll('.rd-diff-row')].find((b) => b.dataset.path === path);
  assert.ok(rowFor('a.txt').classList.contains('active'), 'the first file opens by itself');
  click(ctx, rowFor('b.txt'));
  assert.equal(lastText(sec), 'two');
  box.files = [['a.txt', ['one']], ['b.txt', ['two', 'three']]];
  click(ctx, sec.querySelector('.rd-diff-refresh'));
  await ctx.settle(8);
  assert.ok(rowFor('b.txt').classList.contains('active'));
  assert.equal(rowFor('a.txt').classList.contains('active'), false);
  assert.equal(sec.querySelector('.hd-diff-path').textContent, 'b.txt');
  assert.equal(lastText(sec), 'three');
});

test('renderPaneHead: a renamed file says where it came from, to the eye and to a screen reader', async () => {
  const pane = (await bootApp()).window.document.createElement('div');
  const { head } = renderPaneHead(pane, { f: { path: 'src/new.mjs', from: 'src/old.mjs', added: 1, removed: 2 } });
  const path = head.querySelector('.hd-diff-path');
  assert.deepEqual([path.textContent, path.title, path.getAttribute('aria-label')],
    ['src/new.mjs', 'src/old.mjs → src/new.mjs', 'Renamed from src/old.mjs to src/new.mjs']);
  const plain = renderPaneHead(pane, { f: { path: 'a.txt', binary: true } }).head.querySelector('.hd-diff-path');
  assert.deepEqual([plain.title, plain.getAttribute('aria-label')], ['a.txt', null]);
});

test('renderFileBody: once the page shows something else, Show more and the highlighter paint nothing', async () => {
  const { window } = await bootApp();
  const pane = window.document.body.appendChild(window.document.createElement('div'));
  const lines = ['const a = 1;', 'const b = 2;', 'const c = 3;'];
  let owns = true;
  let load;
  const draw = (path) => renderFileBody(pane, { path, raw: addedPatch(path, lines) }, { meta: { path }, windowLines: 2, maxCodeUnits: 100_000,
    owns: () => owns, highlight: { forLanguage: () => new Promise((resolve) => { load = resolve; }) } }).body;
  const highlight = (text) => ({ value: `<span class="hljs-x">${text}</span>` });
  try {
    const body = draw('a.mjs');
    assert.equal(rowsOf(body).length, 2);
    owns = false;
    body.querySelector('.hd-dl-more-btn').click();
    assert.equal(rowsOf(body).length, 2, 'the button is left as it is');
    load({ highlight });
    await new Promise((resolve) => { setTimeout(resolve, 120); });
    assert.equal(body.querySelector('.hd-dl-src span'), null, 'no late highlight');
  } finally { pane.remove(); }
});
