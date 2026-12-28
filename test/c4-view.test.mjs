import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseC4, buildViews, renderToSVG } from '../ui/public/c4/c4-view.mjs';
import { loadDagre } from '../scripts/c4-dagre.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const SMALL_MODEL = `specification { element system }
model { a = system 'A'  b = system 'B'  a -> b 'calls' }
views { view all { include * } }`;
const WORCA_MODEL = readFileSync(new URL('../docs/architecture/architecture.c4', import.meta.url), 'utf8');

test('the vendored dagre loads in Node', () => {
  const d = loadDagre();
  assert.ok(d && typeof d.layout === 'function' && d.graphlib);
});

test("every view of worca's own model renders headless, with and without dagre, and no NaN", () => {
  const m = parseC4(WORCA_MODEL);
  const views = buildViews(m);
  assert.ok(views.length >= 14);
  for (const dagre of [loadDagre(), null]) {
    for (const v of views) {
      const { svg, width, height } = renderToSVG(m, v.id, { dagre });
      assert.match(svg, /^<svg /, v.id);
      assert.ok(width > 0 && height > 0, v.id);
      assert.doesNotMatch(svg, /NaN|undefined/, `${v.id} ${dagre ? 'dagre' : 'rows'}`);
    }
  }
});

test('a graph dagre cannot lay out is drawn as plain rows', () => {
  const m = parseC4(SMALL_MODEL);
  const dagre = { ...loadDagre(), layout() { throw new Error('dagre gave up'); } };
  assert.deepEqual(renderToSVG(m, 'all', { dagre }), renderToSVG(m, 'all', { dagre: null }));
});

test('the file works alone in a folder, as the docs site ships it', async () => {
  const alone = join(tmpDir('c4-alone-'), 'c4-view.mjs');
  copyFileSync(new URL('../ui/public/c4/c4-view.mjs', import.meta.url), alone);
  const c4 = await import(pathToFileURL(alone));
  assert.match(c4.renderToSVG(c4.parseC4(SMALL_MODEL), 'all', {}).svg, /<title>calls<\/title>/);
});

test('an edge that ends at a container drawn as a frame does not break the layout', () => {
  const m = parseC4(`specification { element system  element container }
model { s = system 'S' { app = container 'App'  db = container 'DB' }  ext = system 'Ext'
  s.app -> s.db 'reads'  s -> ext 'calls'  ext -> s 'webhook' }
views { view inside of s { include *, ext } }`);
  const { svg } = renderToSVG(m, 'inside', { dagre: loadDagre() });
  assert.doesNotMatch(svg, /NaN/);
  assert.match(svg, /<title>calls<\/title>/);
  assert.match(svg, /<title>webhook<\/title>/);
});

test('deployment sheet: bands in order, a lone card is capped and centred', () => {
  const m = parseC4(`specification { element system  deploymentNode zone }
model { a = system 'A' }
deployment { only = zone 'Only' { t = instanceOf a } }
views { deployment view d { include only.* } }`);
  const { svg } = renderToSVG(m, 'd', {});
  const rect = svg.match(/<g class="c4-node" data-id="only\.t"[^>]*><rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/);
  assert.ok(rect, 'the tile is drawn');
  const [x, w] = [Number(rect[1]), Number(rect[2])];
  assert.ok(w <= 300, `capped (${w})`);
  assert.ok(Math.abs(x + w / 2 - 560) < 1, 'centred on the 1120px sheet');
});

test('parse: criteria and order metadata, tags, multi-line strings, unresolved references reported', () => {
  const m = parseC4(`specification { element system  deploymentNode zone  tag gate }
model { a = system 'A' { description '''two
lines''' #gate }  a -> nowhere 'x' }
deployment { z = zone 'Z' { metadata { criteria 'what goes here' order 'alphabetical' }  t = instanceOf a } }
views { view index { include * } }`);
  assert.equal(m.deployment.z.metadata.criteria, 'what goes here');
  assert.equal(m.deployment.z.metadata.order, 'alphabetical');
  assert.ok(m.elements.a.tags.includes('gate'));
  assert.match(m.elements.a.description, /two\s*\n?\s*lines/);
  assert.ok(m.problems.some((p) => /nowhere/.test(p)));
});

