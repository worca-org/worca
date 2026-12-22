// test/ui-diff-comments-markdown.test.mjs — diff comments rendered as markdown: app.js picks its renderer when it loads,
// so this file boots it with the real one. Every other comment case is in ui-diff-comments.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { detailOn, openDetail, settle, click, ok, PATCH, diffDetail, diffResults } from './helpers/history-detail-boot.mjs';

// The pinned marked and DOMPurify, from node_modules (the page loads the same two from its vendor routes).
const askMarkdown = async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default });
const app = useSharedApp({ before, beforeEach, after }, { hooks: { askMarkdown } });
const { detail: savedPage } = detailOn(app);

const COMMENT = { id: 'dc_00000001', path: 'src/a.js', projectKey: null, side: 'new', line: 2, lineText: 'new',
  body: 'use `added()` here\n\n<img src=x onerror=alert(1)>', author: 'user', resolved: false, resolvedAt: null,
  sentRunId: null, parentId: null, createdAt: '2026-08-26T10:00:00.000Z' };

test('bodies render as sanitized markdown once the renderer is ready; Preview shows the draft rendered and Cmd+Enter still saves the raw text', async () => {
  const posts = [];
  const ctx = await savedPage({
    detail: diffDetail(diffResults()),
    arms: (url, opts) => {
      if (url.endsWith('/comments') && opts.method === 'POST') { posts.push(JSON.parse(opts.body)); return ok({ comment: {} }); }
      if (url.endsWith('/comments')) return ok({ comments: [COMMENT], patchAvailable: true });
      return url.endsWith('/diff') ? Promise.resolve({ ok: true, status: 200, text: async () => PATCH }) : null;
    },
  });
  const { window } = ctx;
  await openDetail(ctx);
  const doc = window.document;
  await settle(window, 20);   // the patch, the comments, then ensure() resolves the two imports, then repaintCards
  const body = doc.querySelector('[data-comment-id="dc_00000001"] .hd-cmt-body');
  assert.ok(body.classList.contains('ask-md'), 'rendered, not plain');
  assert.equal(body.querySelector('code').textContent, 'added()');
  assert.equal(body.querySelector('img'), null, 'DOMPurify strips the tag');
  doc.querySelector('.hd-dl-row[data-new="2"]').dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
  click(window, doc.querySelector('.hd-cmt-add'));
  const composer = doc.querySelector('.hd-cmt-block[data-composer="1"] > .hd-cmt-card.hd-cmt-composer');
  assert.ok(composer, 'the new-comment composer is the same card, straight in its block');
  assert.equal(composer.querySelector('.hd-cmt-composer-title > span').textContent, 'New comment');
  const ta = composer.querySelector('.hd-cmt-input');
  const tabs = [...composer.querySelectorAll('.hd-cmt-tabs > .hd-cmt-tab')];
  assert.deepEqual(tabs.map((t) => [t.textContent, t.getAttribute('aria-selected')]), [['Text', 'true'], ['Preview', 'false']]);
  click(window, tabs[1]);
  assert.equal(ta.hidden, true);
  // Preview hides the focused textarea. Focus has to land back INSIDE the card or
  // `.hd-cmt-composer:focus-within` drops the ring and the Cmd+Enter listener on
  // `wrap` stops hearing anything — browsers do not all focus a clicked button.
  assert.ok(composer.contains(doc.activeElement), 'focus stayed inside the composer card');
  assert.equal(doc.activeElement, tabs[1], 'on the Preview tab itself, not the textarea it just hid');
  assert.equal(composer.querySelector('.hd-cmt-preview').hidden, false);
  assert.equal(composer.querySelector('.hd-cmt-preview').textContent, '', 'empty draft: the CSS hint does the talking');
  click(window, tabs[0]);
  ta.value = 'ship **it**';
  click(window, tabs[1]);
  assert.equal(composer.querySelector('.hd-cmt-preview strong').textContent, 'it');
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  composer.querySelector('.hd-cmt-preview').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
  await settle(window, 6);
  assert.equal(posts[0]?.body, 'ship **it**', 'Cmd+Enter saves the raw markdown from Preview too');
});
