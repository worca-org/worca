// test/artifact-viewer-kind.test.mjs — which viewer an artifact opens in, as one table over the kind and the path
// (ui/public/artifacts/render.mjs viewerKindFor). The shared table (src/shared/artifact-kinds.mjs) answers for a path
// alone and differs on purpose; its own answers are pinned in artifact-kinds.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewerKindFor } from '../ui/public/artifacts/render.mjs';
import { viewerKindFor as kindForPath, mimeForPath } from '../src/shared/artifact-kinds.mjs';

/** Kinds with an answer of their own, and what each gives a file whose name decides nothing. */
const BY_KIND = { plan: 'markdown', review: 'markdown', result: 'diff', questions: 'text', extra: 'text', '': 'text' };
const KINDS = [...Object.keys(BY_KIND), null, undefined];

/** Endings that decide the viewer whatever the kind says. */
const BY_ENDING = {
  markdown: ['md'],
  diff: ['diff', 'patch'],
  json: ['json'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'],
  pdf: ['pdf'],
  html: ['html', 'htm'],
  audio: ['mp3', 'm4a', 'wav', 'ogg'],
  video: ['mp4', 'webm'],
  office: ['pptx', 'docx', 'xlsx', 'odt', 'odp', 'ods'],
  binary: ['key', 'zip', 'tar', 'woff2', 'woff', 'ttf', 'otf'],
  c4: ['c4', 'likec4', 'c4.json'],
};

const answers = (kind, paths, want) => {
  for (const p of paths) assert.equal(viewerKindFor(kind, p), want, `${kind} ${p}`);
};

test('an ending the viewers know decides, in any case, whatever the kind', () => {
  for (const [want, endings] of Object.entries(BY_ENDING)) {
    for (const kind of KINDS) {
      answers(kind, endings.flatMap((e) => [`docs/a.${e}`, `A.${e.toUpperCase()}`, `v1.2/a.b.${e}`]), want);
    }
  }
});

test('any other ending, and no ending, leave it to the kind', () => {
  const paths = ['x.markdown', 'x.txt', 'X.TXT', 'run.log', 'data.csv', 'feed.xml', 'live.ndjson', 'app.py', 'deck-stage.js', 'kit.css',
    'clip.mov', 'a.tar.gz', 'PLAN', 'result', 'notes.md/PLAN', 'shots.png/list', 'png', 'out/md', '.png', ''];
  for (const kind of KINDS) answers(kind, paths, BY_KIND[kind ?? '']);
  assert.equal(viewerKindFor('plan'), 'markdown', 'no path at all');
  assert.equal(viewerKindFor('result', null), 'diff');
  assert.equal(viewerKindFor(null, null), 'text');
});

test('a file named only md, json, diff or patch keeps its viewer', () => {
  for (const kind of KINDS) {
    answers(kind, ['md', 'MD', '.md'], 'markdown');
    answers(kind, ['json', '.json'], 'json');
    answers(kind, ['diff', 'patch', '.patch'], 'diff');
  }
});

test('the c4 kind wins over any ending', () => {
  answers('c4', ['model', 'x.png', 'x.md', 'x.json', 'x.diff', 'deck.html', 'x.txt', 'md', ''], 'c4');
  assert.equal(viewerKindFor('c4'), 'c4');
});

test('the shared table serves a .c4 as text and reads a .markdown as Markdown', () => {
  assert.equal(kindForPath('a.c4'), 'text');
  assert.equal(mimeForPath('a.c4'), 'text/plain; charset=utf-8');
  assert.equal(kindForPath('x.markdown'), 'markdown');
});
