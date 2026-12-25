// test/ui-diff-comments.test.mjs — comments on the lines of a saved run's diff, in the real app.js loaded once for this
// file (test/helpers/shared-app-boot.mjs). The markdown renderer is picked when app.js loads, so rendered bodies are in
// ui-diff-comments-markdown.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { detailOn, openDetail, go, settle, click, ok, fail, KEY, ROW, DETAIL, diffDetail } from './helpers/history-detail-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

// The Diff tab's size knobs, read when app.js loads: a 50-row window and a 2,000-code-unit parse cap, so the window and
// cap cases need only 60 rows. No other fixture of this file reaches either.
const WIN = 50;
const app = useSharedApp({ before, beforeEach: () => {}, after }, { hooks: { diffWindowLines: WIN, maxSectionCodeUnits: 2000 } });
const { detail: savedPage } = detailOn(app);

/** The saved run's data on a reset app, not open yet. The last test's page is left first: a hello, which the reset
 *  sends, re-reads the comments of an open Diff tab. `pokes`: the test sends comment frames of its own, so the 250 ms
 *  window an earlier test's frame opened (COMMENT_POKE_MS) ends first, or the first of them would wait for it. */
async function savedRun({ pokes = false, ...options } = {}) {
  go(app.window, '');
  await settle(app.window);
  if (pokes) await new Promise((r) => setTimeout(r, 300));
  return savedPage(options);
}

// Arm order is load-bearing: the detail URL is a PREFIX of /log, /diff and
// /comments, so match on the full suffix, most specific first. Returning null
// falls through to historyArms.
function armsFor(box) {
  return (url, opts) => {
    const method = opts.method || 'GET';
    if (/\/comments\/dc_[0-9a-f]{8}\/replies$/.test(url) && method === 'POST') { box.calls.push(['POST', url, opts.body]); return ok({ comment: {} }); }
    if (/\/comments\/dc_[0-9a-f]{8}$/.test(url) && method === 'PATCH') { box.calls.push(['PATCH', url, opts.body]); return ok({ comment: {} }); }
    if (/\/comments\/dc_[0-9a-f]{8}$/.test(url) && method === 'DELETE') { box.calls.push(['DELETE', url]); return ok({ ok: true }); }
    if (url.endsWith('/comments') && method === 'POST') { box.calls.push(['POST', url, opts.body]); return ok({ comment: {} }); }
    if (url.endsWith('/comments') && box.cutOff) return Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } });
    if (url.endsWith('/comments')) return ok({ comments: box.comments, patchAvailable: box.patchAvailable });
    // The Ask panel mounts with the app and openSheet() hits its thread endpoints.
    // Answer them blandly so the hand-off case does not depend on the chat API.
    if (url.includes('/api/ask/threads') && method === 'POST') return ok({ thread: { id: 'ask_00000001', title: null } });
    if (url.includes('/api/ask/')) return ok({ threads: [], thread: { id: 'ask_00000001', title: null }, messages: [], runLinks: [], attachments: [], worktrees: [], inFlight: null });
    if (url.endsWith('/diff')) return Promise.resolve({ ok: true, status: 200, text: async () => box.patch });
    return null;
  };
}

// `results` must be non-null or there is no Diff tab at all (the guard is
// `if (!results)` — falsy, so `{}` would NOT take the empty branch, but it would
// produce no file rows either). `changedFiles` is what diffFileRows turns into
// the file list, so it has to name the fixture's paths.
const cmtResults = (files) => ({
  summary: { filesNew: 0, filesChanged: files.length, filesDeleted: 0, linesAdded: 2, linesRemoved: 1, blockingIssues: 0, nitpicks: 0 },
  newFiles: [], changedFiles: files, keyThingsToCheck: [], nitpicks: [],
});
const A_JS = [{ path: 'src/a.js', status: 'M', added: 2, removed: 1 }];
const BIG_JS = [{ path: 'big.js', status: 'M', added: 60, removed: 0 }];
const BIN_FILES = [{ path: 'logo.png', status: 'M', binary: true }];

// Rows: ctx(old 1/new 1) del(old 2) add(new 2) add(new 3) ctx(old 3/new 4).
const CMT_PATCH = `diff --git a/src/a.js b/src/a.js
--- a/src/a.js
+++ b/src/a.js
@@ -1,3 +1,4 @@
 keep
-old
+new
+added
 line3
`;
const BIN_PATCH = 'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n';

// 60 rows x 48 code units = 2 880 > the 2 000-code-unit cap this file sets.
// The cap slices the RAW section text BEFORE parsing, so the tail rows never become
// DOM and `truncated` is set. ~40 rows survive — under the 50-row window, so
// there is no show-more row to confuse this case.
const capPatch = () => {
  const lines = Array.from({ length: 60 }, (_, i) => `+${String(i + 1).padStart(5, '0')} ${'x'.repeat(40)}`).join('\n');
  return `diff --git a/big.js b/big.js\n--- a/big.js\n+++ b/big.js\n@@ -0,0 +1,60 @@\n${lines}\n`;
};

// The 60-row fixture the WINDOWING cases share: one hunk, no truncation, so the
// 50-row window really does leave row 55 out of the DOM until "Show more"
// is clicked.
const bigPatch = () => {
  const lines = Array.from({ length: 60 }, (_, i) => `+line ${i + 1}`).join('\n');
  return `diff --git a/big.js b/big.js\n--- a/big.js\n+++ b/big.js\n@@ -0,0 +1,60 @@\n${lines}\n`;
};

const cmt = (over = {}) => ({ id: 'dc_00000001', path: 'src/a.js', projectKey: null, side: 'new', line: 2,
  lineText: 'new', body: 'please add a test', author: 'user', resolved: false, resolvedAt: null,
  sentRunId: null, parentId: null, createdAt: '2026-08-26T10:00:00.000Z', ...over });

const hover = (window, row) => row.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
const keydown = (window, node, key, init = {}) => node.dispatchEvent(
  new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));

/** The one open page every project-run case uses. `box` stays mutable so a poke can
 *  change the comment set between renders. 8 ticks, not 3: buildHdDiff paints the
 *  file list from `results` first and repaints after the SECOND fetch
 *  (ensureComments) lands, so a synthetic row appears one round trip late. */
async function bootComments({ patch = CMT_PATCH, files = A_JS, comments = [], patchAvailable = true, arms = null, pokes = false } = {}) {
  const box = { patch, comments, patchAvailable, calls: [] };
  const base = armsFor(box);
  const ctx = await savedRun({
    pokes,
    detail: diffDetail(cmtResults(files)),
    arms: (url, opts) => (arms && arms(url, opts, box)) || base(url, opts),
  });
  await openDetail(ctx);
  await settle(ctx.window, 8);
  ctx.cbox = box;
  return ctx;
}

const WS_KEY = 'workspaces/wks-team-0000abcd';
const WS_ROW = { ...ROW, projectKey: WS_KEY, target: 'workspace', workspaceName: 'Team', projectName: 'team' };
const WS_URL = `/api/workspaces/wks-team-0000abcd/runs/${ROW.id}`;
const WS_HASH = `history/${WS_KEY}/${ROW.id}/details/diff`;
// The '# <key>' marker is what makes splitPatchSections stamp `project` on the
// section, and results.perProject is what makes diffFileRows stamp it on the
// file row. Both are needed, and they must agree.
const WS_PATCH = `# team-00000001\n${CMT_PATCH}`;
const wsResults = () => ({
  summary: { filesNew: 0, filesChanged: 1, filesDeleted: 0, linesAdded: 2, linesRemoved: 1, blockingIssues: 0, nitpicks: 0 },
  newFiles: [], changedFiles: [], keyThingsToCheck: [], nitpicks: [],
  perProject: { 'team-00000001': { newFiles: [], changedFiles: [{ path: 'src/a.js', status: 'M', added: 2, removed: 1 }] } },
});

// The Ask arms, duplicated from test/ui-ask-integration.test.mjs:15-39 as the
// house convention prescribes (a shared harness is never introduced). The
// workspace case needs them because it drives the panel end to end and reads the
// posted `context` straight off the wire (that suite's :231 is the precedent).
const TID = 'ask_00000001';
const MID = 'askm_00000001';

function askArms(url, opts) {
  const method = ((opts && opts.method) || 'GET').toUpperCase();
  if (url.includes('/api/ask/models')) {
    return { ok: true, status: 200, json: async () => ({ models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium', 'high', 'xhigh', 'max'], custom: false }, { id: 'claude-haiku-4-5', label: 'Haiku 4.5', efforts: ['medium', 'high'], custom: false }], efforts: ['medium', 'high', 'xhigh', 'max'] }) };
  }
  if (url.includes(`/api/ask/threads/${TID}/messages`) && method === 'POST') {
    return { ok: true, status: 202, json: async () => ({ userMessageId: 'askm_u0000001', assistantMessageId: MID }) };
  }
  if (url.includes(`/api/ask/threads/${TID}`) && method === 'DELETE') {
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }
  if (url.includes(`/api/ask/threads/${TID}`)) {
    return { ok: true, status: 200, json: async () => ({ thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} }, messages: [], attachments: [], runLinks: [], inFlight: null }) };
  }
  if (url.includes('/api/ask/threads') && method === 'POST') {
    return { ok: true, status: 201, json: async () => ({ thread: { id: TID, title: null, createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} } }) };
  }
  if (url.includes('/api/ask/threads')) {
    return { ok: true, status: 200, json: async () => ({ threads: [{ id: TID, title: 'T', updatedAt: 't', createdAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {}, runLinks: 0, inFlight: false }] }) };
  }
  return null;
}

async function bootWsComments() {
  const box = { comments: [], calls: [] };
  const ctx = await savedRun({
    rows: [WS_ROW],
    detail: { ...DETAIL, results: wsResults() },
    arms: (url, opts, b) => {
      const method = opts.method || 'GET';
      if (url.endsWith(`${WS_URL}/comments`) && method === 'POST') { box.calls.push(['POST', url, opts.body]); return ok({ comment: {} }); }
      if (url.endsWith(`${WS_URL}/comments`)) return ok({ comments: box.comments, patchAvailable: true });
      const a = askArms(url, opts);
      if (a) return Promise.resolve(a);
      if (url.endsWith(`${WS_URL}/diff`)) return Promise.resolve({ ok: true, status: 200, text: async () => WS_PATCH });
      if (url.endsWith(WS_URL)) return ok(b.detail);   // AFTER the two suffixes above
      return null;
    },
  });
  go(ctx.window, WS_HASH);
  await settle(ctx.window, 8);
  ctx.cbox = box;
  return ctx;
}

test('hovering a row arms the + button; Cmd+Enter POSTs the exact anchor', async () => {
  const ctx = await bootComments();
  const { window } = ctx;
  const doc = window.document;
  assert.equal(doc.querySelector('.hd-cmt-add'), null, 'nothing is armed before a hover');
  hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
  const btn = doc.querySelector('.hd-cmt-add');
  assert.ok(btn, 'armed on hover');
  assert.equal(btn.parentElement.className, 'hd-dl-code',
    'in the code cell, NEVER in .hd-dl-src — applyHighlights replaceChildren()s that span');
  click(window, btn);
  const ta = doc.querySelector('.hd-cmt-input');
  assert.ok(ta, 'the composer opened under the row');
  assert.equal(ta.closest('.hd-cmt-block').previousElementSibling.dataset.new, '2');
  ta.value = 'please add a test';
  keydown(window, ta, 'Enter', { metaKey: true });
  await settle(window, 8);
  const posts = ctx.cbox.calls.filter((c) => c[0] === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0][1], `/api/history/${KEY}/${ROW.id}/comments`);
  assert.deepEqual(JSON.parse(posts[0][2]),
    { path: 'src/a.js', side: 'new', line: 2, body: 'please add a test' },
    'no `project` key at all on a single-project run (D4)');
  assert.equal(doc.querySelector('.hd-cmt-input'), null, 'the composer closed on success');
});

test('a fast double Cmd+Enter posts exactly once, for a comment and for a reply', async () => {
  const ctx = await bootComments({ comments: [cmt()] });
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    // save.disabled gates the BUTTON; the Cmd+Enter listener sits on `wrap` and never
    // looked at it, so an impatient second press posted the same body twice.
    { name: 'a fast double Cmd+Enter posts exactly once', run: async () => {
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      click(window, doc.querySelector('.hd-cmt-add'));
      const ta = doc.querySelector('.hd-cmt-input');
      ta.value = 'only once';
      keydown(window, ta, 'Enter', { metaKey: true });
      keydown(window, ta, 'Enter', { metaKey: true });   // still in flight
      await settle(window, 8);
      assert.equal(ctx.cbox.calls.filter((c) => c[0] === 'POST').length, 1, 'one POST, not two');
    } },
    { name: 'a fast double Cmd+Enter on a REPLY posts exactly once', run: async () => {
      click(window, doc.querySelector('[data-comment-id="dc_00000001"] .hd-cmt-reply'));
      const ta = doc.querySelector('.hd-cmt-composer.reply .hd-cmt-input');
      ta.value = 'only once';
      keydown(window, ta, 'Enter', { metaKey: true });
      keydown(window, ta, 'Enter', { metaKey: true });
      await settle(window, 8);
      assert.equal(ctx.cbox.calls.filter((c) => c[0] === 'POST' && c[1].endsWith('/replies')).length, 1);
    } },
  ]);
});

test('the + button refuses to arm on a row with no number on either side', async () => {
  // An unparseable @@ header leaves every row with oldNo === newNo === null, and
  // diffRow stamps data-old/-new as '' — not anchorable, so no affordance.
  const broken = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ nonsense @@\n+one\n';
  const ctx = await bootComments({ patch: broken });
  const { window } = ctx;
  const row = window.document.querySelector('.hd-dl-row');
  assert.ok(row, 'the row still renders');
  assert.equal(row.dataset.new, '');
  hover(window, row);
  assert.equal(window.document.querySelector('.hd-cmt-add'), null);
});

test('Cancel and Esc close the composer without POSTing or leaving Details; Esc with no composer still steps back to the list', async (t) => {
  const ctx = await bootComments();
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'Cancel closes the composer without POSTing', run: async () => {
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      click(window, doc.querySelector('.hd-cmt-add'));
      doc.querySelector('.hd-cmt-input').value = 'never sent';
      click(window, doc.querySelector('.hd-cmt-cancel'));
      await settle(window);
      assert.equal(doc.querySelector('.hd-cmt-input'), null, 'the composer closed');
      assert.equal(ctx.cbox.calls.length, 0, 'Cancel never POSTs');
    } },
    // THE regression test for the Escape guard / D20. The handler that would navigate
    // away is registered on `document` in the CAPTURE phase, so the event must be
    // dispatched on the TEXTAREA and allowed to bubble — dispatching on `document`
    // would make `e.target` the document and the `.hd-cmt-composer` guard would
    // (correctly) not match.
    { name: 'Esc closes the composer and does NOT leave the detail screen', run: async () => {
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      click(window, doc.querySelector('.hd-cmt-add'));
      const ta = doc.querySelector('.hd-cmt-input');
      assert.ok(ta, 'the composer opened');
      ta.value = 'a draft nobody wants to lose';
      const hashBefore = window.location.hash;
      keydown(window, ta, 'Escape');
      await settle(window);
      assert.equal(doc.querySelector('.hd-cmt-input'), null, 'the composer closed');
      assert.equal(window.location.hash, hashBefore, 'still on the detail screen — the capture guard held');
      assert.ok(doc.querySelector('#hist-detail .hd-diff-body'), 'the diff is still rendered');
      assert.equal(ctx.cbox.calls.length, 0, 'Esc never POSTs');
    } },
    { name: 'Esc with no composer open still steps back to the list (the guard is scoped)', run: async () => {
      // One level: there is no glance to step back to; Escape goes to #runs in the slide layout only
      // (side by side the list is already there). Pin the slide layout so the guard's scope is observable.
      const shell = window.document.getElementById('runs-shell');
      const layout = shell.dataset.layout;
      t.after(() => { if (layout === undefined) delete shell.dataset.layout; else shell.dataset.layout = layout; });
      shell.dataset.layout = 'slide';
      keydown(window, window.document.querySelector('#hist-detail .hd-diff-pane'), 'Escape');
      await settle(window);
      assert.equal(window.location.hash, '#runs', 'Escape outside the composer still navigates');
    } },
  ]);
});

test('comments render as cards under their row, stacked in creation order', async (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  process.env.TZ = 'Asia/Tokyo';
  const ctx = await bootComments({ comments: [
    cmt({ id: 'dc_00000001', body: 'first' }),
    cmt({ id: 'dc_00000002', body: 'second', author: 'ask' }),
    cmt({ id: 'dc_00000003', side: 'old', line: 2, lineText: 'old', body: 'on the deleted line' }),
  ] });
  const doc = ctx.window.document;
  const block = doc.querySelector('.hd-dl-row[data-new="2"]').nextElementSibling;
  assert.ok(block.classList.contains('hd-cmt-block'), 'a SIBLING div, never inside the row (display:contents)');
  assert.deepEqual([...block.querySelectorAll('.hd-cmt-body')].map((n) => n.textContent), ['first', 'second'],
    'server order is preserved — no client re-sort');
  assert.deepEqual([...block.querySelectorAll('.hd-cmt-author')].map((n) => n.textContent), ['You', 'Worca']);
  assert.equal(block.querySelector('.hd-cmt-time').textContent, 'Aug 26, 2026');
  assert.equal(block.querySelector('.hd-cmt-time').title, '2026-08-26 19:00', 'the exact stamp lives in the tooltip, in the reader\'s own time');
  const del = doc.querySelector('.hd-dl-row[data-old="2"]');
  assert.equal(del.nextElementSibling.querySelector('.hd-cmt-body').textContent, 'on the deleted line',
    'the old-side anchor lands on the DELETED row, not the added one');
  assert.equal(doc.querySelector('.hd-cmt-detached'), null, 'every anchor rendered, so no detached block');
});

test('Resolve PATCHes {resolved:true}, Reopen {resolved:false}; a refused Resolve says why inline', async () => {
  await checkRows([
    { name: 'Resolve PATCHes {resolved:true} and the card dims; Reopen PATCHes {resolved:false}', run: async () => {
      const ctx = await bootComments({ comments: [cmt()] });
      const { window } = ctx;
      const doc = window.document;
      const card = () => doc.querySelector('[data-comment-id="dc_00000001"]');
      const thread = () => doc.querySelector('[data-thread-id="dc_00000001"]');
      assert.equal(card().querySelector('.hd-cmt-resolve').textContent, 'Resolve');
      assert.equal(thread().classList.contains('resolved'), false);
      ctx.cbox.comments = [cmt({ resolved: true, resolvedAt: '2026-08-26T11:00:00.000Z' })];
      click(window, card().querySelector('.hd-cmt-resolve'));
      await settle(window, 8);
      const patches = () => ctx.cbox.calls.filter((c) => c[0] === 'PATCH');
      assert.equal(patches()[0][1], `/api/history/${KEY}/${ROW.id}/comments/dc_00000001`);
      assert.deepEqual(JSON.parse(patches()[0][2]), { resolved: true });
      assert.ok(thread().classList.contains('resolved'), 'repainted dimmed');
      assert.equal(card().querySelector('.hd-cmt-tag').textContent, 'Resolved');
      assert.equal(card().querySelector('.hd-cmt-resolve').textContent, 'Reopen');
      ctx.cbox.comments = [cmt()];
      click(window, card().querySelector('.hd-cmt-resolve'));
      await settle(window, 8);
      assert.equal(patches().length, 2);
      assert.deepEqual(JSON.parse(patches()[1][2]), { resolved: false });
      assert.equal(thread().classList.contains('resolved'), false, 'reopened');
    } },
    { name: 'a Resolve the server refuses says why, inline on the card', run: async () => {
      const ctx = await bootComments({
        comments: [cmt()],
        arms: (url, opts) => ((opts.method || 'GET') === 'PATCH' && /\/comments\/dc_[0-9a-f]{8}$/.test(url)
          ? fail(400, { error: 'replies cannot be resolved on their own' })
          : null),
      });
      const { window } = ctx;
      const doc = window.document;
      click(window, doc.querySelector('[data-comment-id="dc_00000001"] .hd-cmt-resolve'));
      await settle(window, 6);
      const card = doc.querySelector('[data-comment-id="dc_00000001"]');
      assert.ok(card, 'the card is still there');
      assert.equal(card.querySelector('.hd-cmt-err').textContent, 'replies cannot be resolved on their own');
    } },
  ]);
});

test('Delete confirms via confirmModal (naming replies on a root) and only then DELETEs', async () => {
  const ctx = await bootComments({ comments: [cmt(), cmt({ id: 'dc_00000003', body: 'r', parentId: 'dc_00000001' })] });
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'Delete on a root with replies says so; Delete on a reply asks about the reply', run: async () => {
      click(window, doc.querySelector('[data-comment-id="dc_00000001"] .hd-cmt-delete'));
      await settle(window);
      assert.equal(doc.querySelector('#confirm-title').textContent, 'Delete this comment?');
      assert.match(doc.querySelector('#confirm-message').textContent, /and its 1 reply cannot be recovered/);
      click(window, doc.querySelector('#confirm-cancel'));
      await settle(window);
      click(window, doc.querySelector('[data-comment-id="dc_00000003"] .hd-cmt-delete'));
      await settle(window);
      assert.equal(doc.querySelector('#confirm-title').textContent, 'Delete this reply?');
      // Leave nothing open for the next row.
      click(window, doc.querySelector('#confirm-cancel'));
      await settle(window);
    } },
    { name: 'Delete confirms via confirmModal and only then DELETEs', run: async () => {
      click(window, doc.querySelector('.hd-cmt-delete'));
      await settle(window);
      // confirmModal's real options are {title, message, confirmLabel, cancelLabel,
      // checkbox, danger}. `body`/`confirmText` do not exist and would render an EMPTY
      // modal — that is exactly what this assertion catches.
      assert.equal(doc.querySelector('#confirm-modal').classList.contains('hidden'), false, 'the modal is up');
      assert.equal(doc.querySelector('#confirm-title').textContent, 'Delete this comment?');
      assert.match(doc.querySelector('#confirm-message').textContent, /cannot be recovered/);
      assert.equal(doc.querySelector('#confirm-ok').textContent, 'Delete');
      assert.ok(doc.querySelector('#confirm-ok').classList.contains('danger'));
      assert.equal(ctx.cbox.calls.length, 0, 'nothing is sent before the user confirms');
      ctx.cbox.comments = [];
      doc.querySelector('#confirm-ok').click();      // the ui-history-detail.test.mjs precedent
      await settle(window, 8);
      assert.deepEqual(ctx.cbox.calls.map((c) => c[0]), ['DELETE']);
      assert.equal(doc.querySelector('[data-comment-id="dc_00000001"]'), null, 'gone after the repaint');
    } },
  ]);
});

test('a comment whose row is outside the first window attaches when Show more connects it', async () => {
  const ctx = await bootComments({ patch: bigPatch(), files: BIG_JS,
    comments: [cmt({ path: 'big.js', line: 55, lineText: 'line 55', body: 'late row' })] });
  const doc = ctx.window.document;
  assert.equal(doc.querySelector('.hd-cmt-block [data-comment-id="dc_00000001"]'), null, 'row not connected yet');
  assert.equal(doc.querySelectorAll('.hd-cmt-detached [data-comment-id]').length, 1, 'shown detached meanwhile');
  click(ctx.window, doc.querySelector('.hd-dl-more-btn'));
  await settle(ctx.window, 8);
  const card = doc.querySelector('.hd-cmt-block [data-comment-id="dc_00000001"]');
  assert.ok(card, 'attached when its window materialized');
  assert.ok(card.closest('.hd-cmt-block').previousElementSibling.matches('.hd-dl-row[data-new="55"]'),
    'directly under its own row');
  assert.equal(doc.querySelector('.hd-cmt-detached'), null, 'the detached copy is gone, never doubled');
});

test('comments whose anchor cannot render are never lost: past the 500k cap (detached under the truncation note), binary section, path absent from the patch (synthetic row)', async () => {
  await checkRows([
    { name: 'a comment past the 500k parse cap renders detached, below "(large file, diff truncated)"', run: async () => {
      const ctx = await bootComments({ patch: capPatch(), files: BIG_JS,
        comments: [cmt({ path: 'big.js', line: 59, lineText: 'a line the parser never reached', body: 'past the cap' })] });
      const doc = ctx.window.document;
      const body = doc.querySelector('.hd-diff-body');
      assert.ok(body.querySelector('.hd-diff-trunc'), 'precondition: the section really was truncated');
      assert.equal(doc.querySelector('.hd-dl-row[data-new="59"]'), null, 'precondition: that row is not in the DOM');
      const detached = body.querySelector(':scope > .hd-cmt-detached');
      assert.ok(detached, 'the comment is never dropped — this is what line_text exists for');
      assert.equal(body.lastElementChild, detached, 'below the truncation note, which stays last among the diff rows');
      assert.equal(detached.querySelector('.hd-cmt-where').textContent, 'big.js:59 (new)');
      assert.equal(detached.querySelector('.hd-cmt-quote').textContent, 'a line the parser never reached');
      assert.equal(detached.querySelector('.hd-cmt-body').textContent, 'past the cap');
      assert.ok(detached.querySelector('.hd-cmt-resolve') && detached.querySelector('.hd-cmt-delete')
        && detached.querySelector('.hd-cmt-ask'), 'the full action set, exactly like an attached card');
    } },
    { name: 'a binary section shows "(no textual diff for this file)" plus the detached cards', run: async () => {
      const ctx = await bootComments({ patch: BIN_PATCH, files: BIN_FILES,
        comments: [cmt({ path: 'logo.png', line: 1, lineText: '', body: 'wrong asset' })] });
      const doc = ctx.window.document;
      const body = doc.querySelector('.hd-diff-body');
      // splitPatchSections still gives a binary section a path (from the diff --git
      // header), so it IS in patchIndex; the refusal comes from parseFileSection().binary.
      assert.equal(body.querySelector('.hd-diff-note').textContent, '(no textual diff for this file)');
      assert.equal(body.querySelectorAll('.hd-cmt-detached [data-comment-id]').length, 1);
      hover(ctx.window, body);
      assert.equal(doc.querySelector('.hd-cmt-add'), null, 'no anchorable rows, so nothing to arm');
    } },
    { name: 'a path absent from the patch gets a synthetic file row that carries its badge', run: async () => {
      const ctx = await bootComments({ comments: [
        cmt(),
        cmt({ id: 'dc_00000002', path: 'ghost/gone.js', line: 7, lineText: 'gone', body: 'about a file not in this patch' }),
      ] });
      const doc = ctx.window.document;
      const ghost = [...doc.querySelectorAll('#hist-detail .hd-diff-file')].find((b) => b.dataset.path === 'ghost/gone.js');
      assert.ok(ghost, 'a synthetic row appeared for the orphan path');
      assert.equal(ghost.querySelector('.hd-cmt-badge').textContent, '1');
      assert.equal(ghost.querySelector('.hd-diff-counts').textContent, '',
        'no bogus "+0 −0" — the synthetic entry carries {path} and nothing else');
      click(ctx.window, ghost);
      await settle(ctx.window, 8);
      const body = doc.querySelector('.hd-diff-body');
      assert.equal(body.querySelector('.hd-diff-note').textContent, '(no textual diff for this file)');
      assert.equal(body.querySelector('.hd-cmt-detached .hd-cmt-body').textContent, 'about a file not in this patch');
    } },
  ]);
});

test('patchAvailable:false disables the + button but keeps Resolve, Delete and Ask in Chat', async () => {
  // The /diff arm still serves a patch, so rows render; only the comments
  // endpoint reports the artifact gone. canCreate() is driven solely by
  // patchAvailable, which is the whole point of the flag.
  const ctx = await bootComments({ patchAvailable: false, comments: [cmt()] });
  const { window } = ctx;
  const doc = window.document;
  hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
  assert.equal(doc.querySelector('.hd-cmt-add'), null, 'creation is off when the run has no stored diff');
  const card = doc.querySelector('[data-comment-id="dc_00000001"]');
  assert.ok(card.querySelector('.hd-cmt-resolve'), 'resolve still works');
  assert.ok(card.querySelector('.hd-cmt-delete'), 'delete still works');
  assert.ok(card.querySelector('.hd-cmt-ask'), 'Ask in Chat still works');
});

test('a diff-comments-changed frame for THIS run repaints in place; one for another run is ignored', async () => {
  const ctx = await bootComments({ pokes: true });
  const before = ctx.calls.filter((c) => c.url.endsWith('/comments')).length;
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: 'other-00000009', pipelineId: 'ffffffff' }) });
  await settle(ctx.window, 6);
  assert.equal(ctx.calls.filter((c) => c.url.endsWith('/comments')).length, before, 'another run: no refetch');
  ctx.cbox.comments = [cmt({ author: 'ask', body: 'from the assistant' })];
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
  await settle(ctx.window, 8);
  assert.ok(ctx.calls.filter((c) => c.url.endsWith('/comments')).length > before, 'this run: refetched');
  assert.ok(ctx.window.document.querySelector('[data-comment-id="dc_00000001"]'), 'card rendered in place');
});

test('a reload whose answer cannot be read keeps the cards it has', async () => {
  const ctx = await bootComments({ pokes: true, comments: [cmt()] });
  const doc = ctx.window.document;
  const asked = () => ctx.calls.filter((c) => c.url.endsWith('/comments')).length;
  const before = asked();
  ctx.cbox.cutOff = true;
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
  await settle(ctx.window, 8);
  assert.ok(asked() > before, 'it was asked for');
  assert.ok(doc.querySelector('[data-comment-id="dc_00000001"]'), 'the card stays');
});

test('a poke never re-fetches /diff and never resets the window cursor', async () => {
  const ctx = await bootComments({ pokes: true, patch: bigPatch(), files: BIG_JS });
  const doc = ctx.window.document;
  click(ctx.window, doc.querySelector('.hd-dl-more-btn'));      // expand to window 2
  await settle(ctx.window, 8);
  const expanded = doc.querySelectorAll('.hd-dl-row').length;
  assert.ok(expanded > WIN, 'precondition: two windows are connected');
  ctx.cbox.comments = [cmt({ path: 'big.js', line: 12, lineText: 'line 12', body: 'from the assistant', author: 'ask' })];
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
  await settle(ctx.window, 8);
  assert.equal(doc.querySelectorAll('.hd-dl-row').length, expanded, 'the window cursor survived the poke (D18)');
  assert.ok(doc.querySelector('.hd-cmt-block [data-comment-id="dc_00000001"]'), 'the card landed in place');
  assert.equal(ctx.calls.filter((c) => c.url.endsWith('/diff')).length, 1, 'the patch itself is never refetched');
});

test('a poke never destroys an open composer draft', async () => {
  const ctx = await bootComments({ pokes: true });
  const { window } = ctx;
  const doc = window.document;
  hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
  click(window, doc.querySelector('.hd-cmt-add'));
  doc.querySelector('.hd-cmt-input').value = 'half-written';
  ctx.cbox.comments = [cmt({ author: 'ask', body: 'landed while typing' })];
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
  await settle(window, 8);
  assert.equal(doc.querySelector('.hd-cmt-input').value, 'half-written',
    'repaintCards skips any block with data-composer="1"');
  assert.ok(doc.querySelector('[data-comment-id="dc_00000001"]'), 'and the new card still arrived');
});

test('workspace runs POST the member project from the rendered section', async () => {
  const ctx = await bootWsComments();
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'workspace runs POST the member project taken from the rendered section', run: async () => {
      const file = doc.querySelector('#hist-detail .hd-diff-file');
      assert.equal(file.dataset.project, 'team-00000001', 'the member key reached the file row');
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      click(window, doc.querySelector('.hd-cmt-add'));
      doc.querySelector('.hd-cmt-input').value = 'member note';
      click(window, doc.querySelector('.hd-cmt-save'));
      await settle(window, 8);
      const post = ctx.cbox.calls.find((c) => c[0] === 'POST');
      assert.equal(post[1], `${WS_URL}/comments`,
        'the TWIN route — the /api/history :key regex forbids the slash in "workspaces/<id>" (D8)');
      assert.deepEqual(JSON.parse(post[2]),
        { project: 'team-00000001', path: 'src/a.js', side: 'new', line: 2, body: 'member note' },
        'the member is explicit, taken from the section that was rendered — never inferred (D4)');
    } },
  ]);
});

test('Ask in Chat on a card appends the exact reference (and the reply count) and sends nothing', async () => {
  // askPanel is a module-local `let` with no test seam, so this reads the mounted
  // panel's real textarea — the test/ui-ask-integration.test.mjs precedent — rather
  // than spying on appendToComposer, which nothing can reach. One page: two plain
  // roots for the stacking row, and a third root (dc_00000005) carrying two replies.
  const ctx = await bootComments({ comments: [
    cmt(),
    cmt({ id: 'dc_00000002', line: 3, lineText: 'added', body: 'and this one' }),
    cmt({ id: 'dc_00000005', body: 'root' }),
    cmt({ id: 'dc_00000003', body: 'r1', author: 'ask', parentId: 'dc_00000005' }),
    cmt({ id: 'dc_00000004', body: 'r2', parentId: 'dc_00000005' }),
  ] });
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'the card\'s Ask in Chat button opens the chat beside the diff with the exact reference and sends nothing', run: async () => {
      const at = window.location.hash;
      click(window, doc.querySelector('[data-comment-id="dc_00000001"] .hd-cmt-ask'));
      await settle(window, 6);
      assert.equal(window.location.hash, at, 'Ask worca beside the page (L7): the side column opens, the diff stays');
      assert.equal(doc.getElementById('ask-side').hidden, false);
      const ta = doc.querySelector('#ask-side .ask-input');
      assert.ok(ta, 'the Ask panel is mounted by the app boot');
      assert.equal(ta.value, '[diff comment dc_00000001 — src/a.js:2 (new), run fcec04e8] "please add a test"', 'the run rides along: Chat has no run of its own');
      await openDetail(ctx);                                            // back to the Diff tab for the next comment
      await settle(window, 8);
      click(window, doc.querySelector('[data-comment-id="dc_00000002"] .hd-cmt-ask'));
      await settle(window, 6);
      assert.deepEqual(ta.value.split('\n'), [
        '[diff comment dc_00000001 — src/a.js:2 (new), run fcec04e8] "please add a test"',
        '[diff comment dc_00000002 — src/a.js:3 (new), run fcec04e8] "and this one"',
      ], 'they stack, one per line, so the user can send several at once');
      assert.equal(ctx.calls.filter((c) => (c.opts.method || 'GET') === 'POST' && c.url.includes('/messages')).length, 0,
        'append never sends');
    } },
    { name: 'Ask in Chat on a thread with replies tells the chat how many, so the model reads them first', run: async () => {
      await openDetail(ctx);
      await settle(window, 8);
      click(window, doc.querySelector('[data-comment-id="dc_00000005"] .hd-cmt-ask'));
      await settle(window, 6);
      assert.equal(doc.querySelector('.ask-input').value.split('\n').at(-1), '[diff comment dc_00000005 — src/a.js:2 (new), 2 replies, run fcec04e8] "root"');
    } },
  ]);
});

test('replies render on a rail under their root; Reply opens one titled composer per thread and Cmd+Enter POSTs to /replies', async () => {
  const ctx = await bootComments({ comments: [
    cmt({ id: 'dc_00000001', body: 'root' }),
    cmt({ id: 'dc_00000002', body: 'sibling root', author: 'ask' }),
    cmt({ id: 'dc_00000003', body: 'first reply', author: 'ask', parentId: 'dc_00000001' }),
    cmt({ id: 'dc_00000004', body: 'second reply', parentId: 'dc_00000001' }),
  ] });
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'replies are cards on a rail under their root; Worca wears the mark inline; Reply sits on the root and the last reply; the badge counts threads', run: async () => {
      const block = doc.querySelector('.hd-dl-row[data-new="2"]').nextElementSibling;
      assert.deepEqual([...block.querySelectorAll('.hd-cmt-thread')].map((t) => t.dataset.threadId), ['dc_00000001', 'dc_00000002']);
      const thread = block.querySelector('[data-thread-id="dc_00000001"]');
      assert.ok(thread.querySelector(':scope > .hd-cmt-card.root[data-comment-id="dc_00000001"]'), 'the root card is the thread\'s first child');
      const rows = [...thread.querySelectorAll(':scope > .hd-cmt-replies > .hd-cmt-reply-row')];
      assert.deepEqual(rows.map((r) => r.className), ['hd-cmt-reply-row ask', 'hd-cmt-reply-row user']);
      assert.deepEqual(rows.map((r) => r.querySelector('.hd-cmt-card.reply .hd-cmt-body').textContent), ['first reply', 'second reply']);
      assert.deepEqual(rows.map((r) => r.querySelector('.hd-cmt-author').textContent), ['Worca', 'You']);
      // Rooted at `doc`, not at rows[0]: nwsapi (jsdom's selector engine) drops an
      // element-rooted `A > B + C` when an earlier element OUTSIDE the context already
      // matches the tail compound — a real engine returns the node either way.
      assert.ok(doc.querySelector('[data-comment-id="dc_00000003"] .hd-cmt-head > .hd-cmt-mark + .hd-cmt-author'),
        'the mark sits inline, left of the name');
      assert.equal(rows[1].querySelector('.hd-cmt-mark'), null, 'the user has no picture');
      // The rail is drawn by CSS off the rows themselves (style.css draws
      // the ::before elbow), so the column must hold reply rows and NOTHING else — a
      // node/dot element emitted onto it would double the rail's geometry.
      const col = thread.querySelector(':scope > .hd-cmt-replies');
      assert.ok([...col.children].every((n) => n.matches('.hd-cmt-reply-row')), 'only reply rows sit on the rail');
      assert.equal(col.children.length, rows.length, 'and every child is one of the rows counted above');
      assert.ok(block.querySelector('[data-thread-id="dc_00000002"] .hd-cmt-card.root .hd-cmt-head > .hd-cmt-mark'), 'a Worca root wears it too');
      const first = thread.querySelector('[data-comment-id="dc_00000003"]');
      const last = thread.querySelector('[data-comment-id="dc_00000004"]');
      assert.ok(first.querySelector('.hd-cmt-delete') && last.querySelector('.hd-cmt-delete'), 'replies can be deleted');
      assert.equal(first.querySelector('.hd-cmt-resolve'), null, 'never resolved on their own');
      assert.equal(first.querySelector('.hd-cmt-ask'), null);
      assert.equal(first.querySelector('.hd-cmt-reply'), null, 'only the LAST reply carries Reply…');
      assert.ok(last.querySelector('.hd-cmt-actions > .hd-cmt-reply'), '…so the user need not scroll back up');
      assert.ok(thread.querySelector('.hd-cmt-card.root .hd-cmt-foot .hd-cmt-actions > .hd-cmt-reply'), 'and the root always has it');
      assert.equal(thread.querySelector('.hd-cmt-toggle').textContent, 'Hide replies (2)');
      assert.equal(block.querySelector('[data-thread-id="dc_00000002"] .hd-cmt-toggle'), null, 'no replies, no toggle');
      assert.equal(doc.querySelector('.hd-diff-file .hd-cmt-badge').textContent, '2', 'two threads, not four comments');
    } },
    { name: 'Reply opens one titled composer per thread (from the root or the last reply); Cmd+Enter POSTs to /replies and closes it', run: async () => {
      click(window, doc.querySelector('[data-comment-id="dc_00000004"] .hd-cmt-reply'));   // the last reply's button
      const first = doc.querySelector('[data-thread-id="dc_00000001"]');
      assert.equal(first.dataset.draft, '1');
      const row = first.querySelector(':scope > .hd-cmt-replies > .hd-cmt-reply-row.composing');
      assert.ok(row, 'the draft is one more row on the rail, after the replies');
      assert.equal(row.previousElementSibling.dataset.commentId, undefined);
      assert.ok(row.previousElementSibling.querySelector('[data-comment-id="dc_00000004"]'));
      const composer = row.querySelector('.hd-cmt-card.hd-cmt-composer.reply');
      assert.equal(composer.querySelector('.hd-cmt-composer-title > span').textContent, 'Your reply');
      const ta = composer.querySelector('.hd-cmt-input');
      assert.equal(ta.placeholder, 'Reply…');
      assert.equal(composer.querySelector('.hd-cmt-save').textContent, 'Reply');
      click(window, doc.querySelector('[data-comment-id="dc_00000002"] .hd-cmt-reply'));   // a root's button
      assert.equal(doc.querySelectorAll('.hd-cmt-composer').length, 1, 'opening a second closes the first');
      assert.equal(first.dataset.draft, undefined);
      const second = doc.querySelector('[data-thread-id="dc_00000002"]');
      assert.ok(second.querySelector(':scope > .hd-cmt-replies > .hd-cmt-reply-row.composing'), 'a thread without replies grows its column for the draft');
      const ta2 = second.querySelector('.hd-cmt-input');
      ta2.value = 'on it';
      ctx.cbox.comments = [...ctx.cbox.comments,
        cmt({ id: 'dc_00000009', body: 'on it', parentId: 'dc_00000002' })];
      keydown(window, ta2, 'Enter', { metaKey: true });
      await settle(window, 8);
      const posted = ctx.cbox.calls.find((c) => c[0] === 'POST' && c[1].endsWith('/comments/dc_00000002/replies'));
      assert.ok(posted, 'POST …/comments/dc_00000002/replies');
      assert.deepEqual(JSON.parse(posted[2]), { body: 'on it' });
      assert.equal(doc.querySelector('.hd-cmt-composer'), null, 'closed on success');
      assert.equal(doc.querySelector('[data-thread-id="dc_00000002"] .hd-cmt-reply-row .hd-cmt-body').textContent, 'on it',
        'the refetched reply rendered in its thread');
    } },
  ]);
});

test('a poke never destroys an open REPLY draft, and the thread catches up when it closes', async () => {
  const ctx = await bootComments({ pokes: true, comments: [cmt(), cmt({ id: 'dc_00000002', line: 3, lineText: 'added', body: 'other' })] });
  const { window } = ctx;
  const doc = window.document;
  click(window, doc.querySelector('[data-comment-id="dc_00000001"] .hd-cmt-reply'));
  doc.querySelector('.hd-cmt-composer.reply .hd-cmt-input').value = 'half-written';
  ctx.cbox.comments = [...ctx.cbox.comments,
    cmt({ id: 'dc_00000003', body: 'landed while typing', author: 'ask', parentId: 'dc_00000001' }),
    cmt({ id: 'dc_00000004', line: 3, lineText: 'added', body: 'elsewhere', author: 'ask', parentId: 'dc_00000002' })];
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
  await settle(window, 8);
  assert.equal(doc.querySelector('.hd-cmt-composer.reply .hd-cmt-input').value, 'half-written', 'the draft survived');
  assert.equal(doc.querySelector('[data-thread-id="dc_00000001"] [data-comment-id="dc_00000003"]'), null, 'the drafting thread is left alone…');
  assert.ok(doc.querySelector('[data-thread-id="dc_00000002"] [data-comment-id="dc_00000004"]'), '…while its neighbour refreshed in place');
  click(window, doc.querySelector('.hd-cmt-cancel'));
  await settle(window, 4);
  assert.equal(doc.querySelector('[data-thread-id="dc_00000001"] [data-comment-id="dc_00000003"] .hd-cmt-body').textContent,
    'landed while typing', 'closing the draft repaints the thread');
});

test('a reply draft on a DETACHED thread survives its row entering the window, and the thread is never doubled', async () => {
  const ctx = await bootComments({ pokes: true, patch: bigPatch(), files: BIG_JS,
    comments: [cmt({ path: 'big.js', line: 55, lineText: 'line 55', body: 'late row' })] });
  const { window } = ctx;
  const doc = window.document;
  const detached = doc.querySelector('.hd-cmt-detached [data-thread-id="dc_00000001"]');
  assert.ok(detached, 'precondition: the row is outside the first window, so the thread starts detached');
  click(window, detached.querySelector('.hd-cmt-reply'));
  doc.querySelector('.hd-cmt-composer.reply .hd-cmt-input').value = 'half-written';
  // "Show more" connects row 55, so attachComments would re-home this thread —
  // and used to delete the detached copy, composer and all (D13).
  click(window, doc.querySelector('.hd-dl-more-btn'));
  await settle(window, 8);
  assert.equal(doc.querySelector('.hd-cmt-composer.reply .hd-cmt-input').value, 'half-written',
    'the draft survived the window growing');
  assert.equal(doc.querySelectorAll('[data-thread-id="dc_00000001"]').length, 1, 'and it is not shown twice');
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
  await settle(window, 8);
  assert.equal(doc.querySelector('.hd-cmt-composer.reply .hd-cmt-input').value, 'half-written', 'a poke leaves it alone too');
  assert.equal(doc.querySelectorAll('[data-thread-id="dc_00000001"]').length, 1);
  click(window, doc.querySelector('.hd-cmt-cancel'));
  await settle(window, 4);
  assert.ok(doc.querySelector('.hd-cmt-block [data-comment-id="dc_00000001"]'), 'closing the draft re-homes it under its row');
  assert.equal(doc.querySelector('.hd-cmt-detached'), null, 'and the detached block goes');
});

const SECRET_FILES = [{ path: 'src/a.js', status: 'M', added: 2, removed: 1 },
  { path: 'config/.env', status: 'M', added: 1, removed: 1 }];
const SECRET_PATCH = `${CMT_PATCH}diff --git a/config/.env b/config/.env
--- a/config/.env
+++ b/config/.env
@@ -1 +1 @@
-A=1
+A=2
`;
// `protectedPaths` is what the server computes with protectedSectionKeys(); a
// single-project run keys sections by the bare path.
const guardedArms = (box) => (url, opts) => {
  if (url.endsWith('/comments') && (opts.method || 'GET') === 'GET') {
    return ok({ comments: box.comments, patchAvailable: true, protectedPaths: box.protectedPaths });
  }
  return armsFor(box)(url, opts);
};
const guardedBox = () => ({ patch: SECRET_PATCH, comments: [], patchAvailable: true,
  calls: [], protectedPaths: ['config/.env'] });

test('a protected file renders but never arms the +; an ordinary file in the same run is unaffected', async () => {
  const box = guardedBox();
  const ctx = await savedRun({ detail: diffDetail(cmtResults(SECRET_FILES)), arms: guardedArms(box) });
  await openDetail(ctx);
  await settle(ctx.window, 8);
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'a protected file renders, says so, and never arms the + (the floor would refuse it)', run: async () => {
      const secret = [...doc.querySelectorAll('#hist-detail .hd-diff-file')].find((b) => b.dataset.path === 'config/.env');
      assert.ok(secret, 'the file is NEVER hidden — the run really did change it');
      click(window, secret);
      await settle(window, 8);
      assert.ok(doc.querySelector('.hd-dl-row'), 'and its diff still renders');
      const chip = doc.querySelector('.hd-diff-pane-head .hd-diff-guarded');
      assert.ok(chip, 'the pane head says why the gutter is missing');
      assert.match(chip.title, /\*\.key/, 'and the tooltip admits the rule is a basename match');
      hover(window, doc.querySelector('.hd-dl-row[data-new="1"]'));
      assert.equal(doc.querySelector('.hd-cmt-add'), null, 'no + on a file the floor always rejects');
    } },
    { name: 'an ordinary file in the same run is unaffected', run: async () => {
      click(window, [...doc.querySelectorAll('#hist-detail .hd-diff-file')].find((b) => b.dataset.path === 'src/a.js'));
      await settle(window, 8);
      assert.equal(doc.querySelector('.hd-diff-pane-head .hd-diff-guarded'), null, 'no chip on src/a.js');
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      assert.ok(doc.querySelector('.hd-cmt-add'), 'the + is still there');
    } },
  ]);
});

test('a failed comment load disarms the +, the next poke re-arms it, and re-arming is idempotent', async () => {
  const box = { patch: CMT_PATCH, comments: [], patchAvailable: true, calls: [], fail: true };
  const arms = (url, opts) => {
    if (url.endsWith('/comments') && (opts.method || 'GET') === 'GET' && box.fail) {
      box.fail = false;                     // one blip, then the endpoint recovers
      return fail(500, { error: 'boom' });
    }
    return armsFor(box)(url, opts);
  };
  const ctx = await savedRun({ pokes: true, detail: diffDetail(cmtResults(A_JS)), arms });
  await openDetail(ctx);
  await settle(ctx.window, 8);
  const { window } = ctx;
  const doc = window.document;
  await checkRows([
    { name: 'a failed comment load disarms the +, and the next poke brings it back', run: async () => {
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      assert.equal(doc.querySelector('.hd-cmt-add'), null, 'the failed fetch left creation off');
      box.comments = [cmt({ author: 'ask', body: 'landed anyway' })];
      ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
      await settle(window, 8);
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      assert.ok(doc.querySelector('.hd-cmt-add'), 'the retried fetch re-armed the gutter WITHOUT a re-select');
      assert.ok(doc.querySelector('[data-comment-id="dc_00000001"]'), 'and the card arrived too');
    } },
    { name: 're-arming is idempotent: one + button, one composer', run: async () => {
      // Past COMMENT_POKE_MS: the row above poked, so without the wait this poke is
      // coalesced into a trailing pass that lands after the asserts.
      await new Promise((r) => setTimeout(r, 400));
      box.comments = [cmt(), cmt({ id: 'dc_00000002', line: 3, lineText: 'added', body: 'second' })];
      ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id }) });
      await settle(window, 8);
      hover(window, doc.querySelector('.hd-dl-row[data-new="2"]'));
      assert.equal(doc.querySelectorAll('.hd-cmt-add').length, 1, 'one gutter button, not one per repaint');
      click(window, doc.querySelector('.hd-cmt-add'));
      assert.equal(doc.querySelectorAll('.hd-cmt-input').length, 1, 'and one composer per click');
    } },
  ]);
});

// The ONE case in this suite that has to outwait real time (COMMENT_POKE_MS).
test('a burst of pokes collapses into two passes, not one per frame', async () => {
  const ctx = await bootComments({ pokes: true });
  // The open Diff tab's pokeOpenDiffTab is the coalesced consumer (the list's
  // comment-count poll is gone with the History cards).
  const cmtCalls = () => ctx.calls.filter((c) => c.url.endsWith('/comments')).length;
  const m0 = cmtCalls();
  const frame = JSON.stringify({ type: 'diff-comments-changed', storeKey: KEY, pipelineId: ROW.id });
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) ctx.wsBox.ws.dispatch('message', { data: frame });
  await settle(ctx.window, 8);
  // Eight timer ticks are normally a few ms, but a loaded runner (the Windows VM
  // mid-suite) can stretch them past COMMENT_POKE_MS, at which point the ONE
  // trailing pass has legitimately fired already. The leading-edge claim holds
  // either way: 1 pass before the window closes, never more than 2 in total.
  const lateTail = Date.now() - t0 >= 250;
  const lead = cmtCalls() - m0;
  assert.ok(lead === 1 || (lateTail && lead === 2), `the leading frame runs immediately; the other 19 are queued (got ${lead}, ${Date.now() - t0}ms elapsed)`);
  await new Promise((r) => setTimeout(r, 400));    // past COMMENT_POKE_MS
  assert.equal(cmtCalls() - m0, 2, 'the whole tail collapsed into ONE trailing pass');
});

test('a hello after a socket drop replays the poke the open Diff tab missed', async () => {
  const ctx = await bootComments({ pokes: true });
  const { window } = ctx;
  const before = ctx.calls.filter((c) => c.url.endsWith('/comments')).length;
  // The mutation happens while the socket is down, so no frame is ever delivered.
  ctx.cbox.comments = [cmt({ author: 'ask', body: 'written during the drop' })];
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'hello', runs: [] }) });
  await settle(window, 8);
  assert.ok(ctx.calls.filter((c) => c.url.endsWith('/comments')).length > before,
    'hello is the fresh-socket hook — it re-reads the comments');
  assert.ok(window.document.querySelector('[data-comment-id="dc_00000001"]'),
    'and the missed card is on screen without a re-select');
});

// Moved from the removed Chat run panel's test (C14): leaving the saved run page drops its poke target
// (closeHistDetail resets hdCommentState), so a later hello reads no comments for a run nobody shows.
test('a saved run page left for another page leaves no diff-comment poke target: a later hello fetches no comments for it', async () => {
  const ctx = await bootComments();
  const { window } = ctx;
  const comments = () => ctx.calls.filter((c) => c.url.endsWith('/comments')).length;
  assert.ok(comments() >= 1, 'the Diff tab loaded its comments');
  go(window, 'new');                                 // not #runs: side by side it restores the remembered run
  await settle(window, 6);
  const before = comments();
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'hello', runs: [] }) });
  await new Promise((r) => setTimeout(r, 400));     // past COMMENT_POKE_MS
  await settle(window, 6);
  assert.equal(comments(), before);
});

test('two comments on one context row, or old/new on the same number, keep list order and their own blocks', async () => {
  // One CMT_PATCH boot, all four comments in server order (path, line, rowid). The
  // "line3" row is old 3 / new 4 — one DOM row carrying BOTH numbers, which is the
  // only shape that can produce two blocks under a single row; "keep" is old 1 / new 1.
  const ctx = await bootComments({ comments: [
    cmt({ id: 'dc_00000001', side: 'old', line: 1, lineText: 'keep', body: 'removed-side note' }),
    cmt({ id: 'dc_00000002', side: 'new', line: 1, lineText: 'keep', body: 'added-side note' }),
    cmt({ id: 'dc_00000003', side: 'old', line: 3, lineText: 'line3', body: 'old side' }),
    cmt({ id: 'dc_00000004', side: 'new', line: 4, lineText: 'line3', body: 'new side' }),
  ] });
  const doc = ctx.window.document;
  await checkRows([
    { name: 'two comments on ONE context row (old N + new M) keep list order and their own blocks', run: () => {
      const row = doc.querySelector('.hd-dl-row[data-old="3"]');
      assert.equal(row.dataset.new, '4', 'precondition: one row, both numbers');
      const blocks = [];
      for (let n = row.nextElementSibling; n && n.classList.contains('hd-cmt-block'); n = n.nextElementSibling) blocks.push(n);
      assert.deepEqual(blocks.map((b) => [b.dataset.line, b.dataset.side]), [['3', 'old'], ['4', 'new']],
        'a block per SIDE, and the later one is appended after the earlier — never row.after()');
      assert.deepEqual(blocks.map((b) => b.querySelector('.hd-cmt-body').textContent), ['old side', 'new side'],
        'server order (path, line, rowid) survives into the DOM');
    } },
    { name: 'an old-side and a new-side comment on the same NUMBER still get their own block', run: () => {
      const row = doc.querySelector('.hd-dl-row[data-old="1"]');
      const blocks = [];
      for (let n = row.nextElementSibling; n && n.classList.contains('hd-cmt-block'); n = n.nextElementSibling) blocks.push(n);
      assert.deepEqual(blocks.map((b) => b.dataset.side), ['old', 'new'],
        'the side is part of the block identity — matching on data-line alone merged them');
    } },
  ]);
});

const focusIn = (window, node) => { node.focus(); node.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true })); };

test('F-3: keyboard reaches the + — one roving stop, Arrow keys move it, focusin arms the line, the + survives mouse events', async () => {
  const ctx = await bootComments();
  const { window } = ctx;
  const doc = window.document;
  const cells = [...doc.querySelectorAll('.hd-dl-row')].filter((r) => r.dataset.new || r.dataset.old).map((r) => r.querySelector('.hd-dl-code'));
  assert.equal(cells.filter((c) => c.tabIndex === 0).length, 1, 'exactly one tab stop in the body');
  assert.ok(cells.every((c) => c.getAttribute('aria-label')), 'the focusable cell is named');
  const [first, second] = cells;
  assert.equal(first.tabIndex, 0);
  focusIn(window, first);
  const btn = doc.querySelector('.hd-cmt-add');
  assert.equal(btn.parentElement, first, 'focusing the line puts the + inside it');
  assert.equal(btn.tagName, 'BUTTON');
  keydown(window, first, 'ArrowDown');
  assert.equal(second.tabIndex, 0);
  assert.equal(first.tabIndex, -1);
  btn.focus();
  const body = doc.querySelector('.hd-diff-body');
  body.dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.ok(btn.isConnected, 'mouseleave keeps the + while it holds focus');
  hover(window, cells[2].closest('.hd-dl-row'));
  assert.equal(doc.activeElement, btn, 'hovering another row does not steal the focused +');
  assert.equal(btn.parentElement, second);
});
