import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderArtifact } from '../ui/public/artifacts/render.mjs';

const mountIn = () => new JSDOM(
  '<!doctype html><body><div id="viewer-body"><div class="artifact-view"></div></div></body>',
  { url: 'http://localhost:4317/' },
).window.document.querySelector('#viewer-body .artifact-view');

test('an HTML file of a run opens in a frame that has none of the rights of the page', async () => {
  const mount = mountIn();
  await renderArtifact(
    { kind: 'webui', relPath: 'deck/deck.html', url: '/api/runs/abc/artifact-raw/deck/deck.html' },
    mount,
  );
  const frame = mount.querySelector('iframe');
  assert.ok(frame);
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame.getAttribute('src'), '/api/runs/abc/artifact-raw/deck/deck.html');
  assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
});

