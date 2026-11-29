// test/ui-shape-effort-word.test.mjs — the one place the Shaper screens get the word for a feature's level
// (ui/public/shape/effort-word.mjs): "Effort" with shaperSmallRuns on, else "Care", and "Care" with no document (R-po-3).
// The shared text builders never read the flag themselves: their callers pass the answer in (R-arch-7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// Imported per test, so the source check below runs on its own.
const word = () => import('../ui/public/shape/effort-word.mjs');
const docWith = (flags = '') => new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`).window.document;
/** Runs `fn` with `globalThis.document` set to `doc` (undefined removes it), restoring it afterwards. */
function withGlobalDocument(doc, fn) {
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  if (doc === undefined) delete globalThis.document; else globalThis.document = doc;
  try { return fn(); } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
}

test('careWord: Effort for a document whose data-flags holds shaperSmallRuns, Care otherwise', async () => {
  const { careWord, effortOn } = await word();
  assert.equal(careWord(docWith('shaperSmallRuns')), 'Effort');
  assert.equal(effortOn(docWith('shaperSmallRuns')), true);
  assert.equal(careWord(docWith('')), 'Care');
  assert.equal(careWord(docWith('design')), 'Care');
  assert.equal(effortOn(docWith('design')), false);
});

test('careWord with no argument reads the global document', async () => {
  const { careWord, effortOn } = await word();
  withGlobalDocument(docWith('shaperSmallRuns'), () => {
    assert.equal(effortOn(), true);
    assert.equal(careWord(), 'Effort');
  });
});

test('with no document at all, effortOn is false and careWord is Care (pure functions run in node)', async () => {
  const { careWord, effortOn } = await word();
  withGlobalDocument(undefined, () => {
    assert.equal(effortOn(), false);
    assert.equal(careWord(), 'Care');
  });
});

test('the shared text builders never read the flag', () => {
  for (const name of ['feature-record.mjs', 'ship-ledger.mjs', 'feature-log.mjs']) {
    const src = readFileSync(new URL(`../src/shared/shape/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\bflag(On|Enabled)\s*\(/, name);
  }
});
