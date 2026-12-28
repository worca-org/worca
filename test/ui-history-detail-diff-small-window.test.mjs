import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  settle, openDetail, click, diffResults, diffDetail, patchArm, detailOn, historyFetch,
} from './helpers/history-detail-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { createHljsLoader } from '../ui/public/hljs-loader.mjs';

const WIN = 50;
const SMALL = { diffWindowLines: WIN, maxSectionCodeUnits: 2000 };
let hljs = createHljsLoader();
const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: historyFetch(),
  hooks: { ...SMALL, hljsLoader: { forLanguage: (lang) => hljs.forLanguage(lang) } },
});
const openDetailPage = detailOn(app).detail;
const bootDetail = (opts = {}) => {
  hljs = opts.hljsLoader ?? createHljsLoader();
  return openDetailPage(opts);
};
const addedLinesPatch = (path, n, { header = null } = {}) => {
  const lines = Array.from({ length: n }, (_, index) => `+const n${index + 1} = ${index + 1};`);
  return `diff --git a/${path} b/${path}
--- /dev/null
+++ b/${path}
${header || `@@ -0,0 +1,${n} @@`}
${lines.join('\n')}
`;
};
const addedFileResults = (path, n) => diffResults({
  summary: { filesNew: 1, filesChanged: 0, linesAdded: n, linesRemoved: 0 },
  results: { newFiles: [{ path, status: 'A', added: n, removed: 0 }], changedFiles: [] },
});
const rowsOf = (doc) => doc.querySelectorAll('#hist-detail .hd-dl-row');
const moreOf = (doc) => doc.querySelector('#hist-detail .hd-dl-more');

test('a long diff draws one window of lines, says how many are left out, and shows them all in the end', async () => {
  await checkRows([
    { name: 'one press shows the rest', run: async () => {
      const N = WIN + 10;
      const ctx = await bootDetail({
        detail: diffDetail(addedFileResults('many.js', N)), arms: patchArm(addedLinesPatch('many.js', N)), hooks: SMALL,
      });
      await openDetail(ctx);
      await settle(ctx.window, 5);
      const doc = ctx.window.document;
      assert.equal(rowsOf(doc).length, WIN);
      const more = moreOf(doc);
      assert.ok(more, 'the hidden rows are one click away');
      assert.match(more.textContent, /50\D+60/);

      click(ctx.window, more.querySelector('button'));
      await settle(ctx.window);
      assert.equal(rowsOf(doc).length, N);
      assert.equal(moreOf(doc), null);
      const last = [...rowsOf(doc)].at(-1);
      assert.equal(last.dataset.new, String(N));
      assert.equal(last.querySelector('.hd-dl-code').textContent, `+const n${N} = ${N};`);
    } },
    { name: 'a longer one needs two presses', run: async () => {
      const N = 2 * WIN + 1;
      const ctx = await bootDetail({
        detail: diffDetail(addedFileResults('big.js', N)), arms: patchArm(addedLinesPatch('big.js', N)), hooks: SMALL,
      });
      await openDetail(ctx);
      await settle(ctx.window, 5);
      const doc = ctx.window.document;
      assert.equal(rowsOf(doc).length, WIN);

      click(ctx.window, moreOf(doc).querySelector('button'));
      await settle(ctx.window);
      assert.equal(rowsOf(doc).length, 2 * WIN);
      assert.match(moreOf(doc).textContent, /100\D+101/);

      click(ctx.window, moreOf(doc).querySelector('button'));
      await settle(ctx.window);
      assert.equal(rowsOf(doc).length, N);
      assert.equal(moreOf(doc), null);
    } },
  ]);
});

