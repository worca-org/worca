// The size caps hold: a file over 1,000 lines may shrink, and it grows only by a cap raised by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { codeLineCounts } from '../tools/split-by-feature.mjs';
import { CAP } from '../tools/split-by-feature/routes.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

// What the caps and the tree's line counts disagree on, one sentence per file with its way out.
function capProblems(caps, counts) {
  const problems = [];
  for (const [file, cap] of Object.entries(caps)) {
    if (counts[file] === undefined) problems.push(`${file} has a cap and is gone: run node tools/split-by-feature.mjs --write-caps`);
    else if (counts[file] > cap) problems.push(`${file} has ${counts[file]} lines, over its cap of ${cap}: move code out, or raise the cap by hand with an entry in size-caps-raises.json`);
  }
  for (const [file, lines] of Object.entries(counts)) {
    if (lines > CAP && caps[file] === undefined) problems.push(`${file} has ${lines} lines and no cap: split it, or run node tools/split-by-feature.mjs --write-caps`);
  }
  return problems;
}

test('a file over its cap, a capped file that is gone and a long file with no cap are each named; a file at its cap is fine', () => {
  const caps = { 'src/at.mjs': 1200, 'src/over.mjs': 1200, 'src/gone.mjs': 1100, 'src/shrunk.mjs': 1300 };
  const counts = { 'src/at.mjs': 1200, 'src/over.mjs': 1201, 'src/shrunk.mjs': 40, 'src/long.mjs': CAP + 1, 'src/short.mjs': CAP };
  assert.deepEqual(capProblems(caps, counts).map((p) => p.split(':')[0]), [
    'src/over.mjs has 1201 lines, over its cap of 1200',
    'src/gone.mjs has a cap and is gone',
    'src/long.mjs has 1001 lines and no cap',
  ]);
});

test('every code file over 1,000 lines under src, ui and tools stays within its cap', () => {
  const caps = JSON.parse(readFileSync(new URL('../tools/split-by-feature/size-caps.json', import.meta.url), 'utf8'));
  const counts = codeLineCounts(ROOT);
  assert.ok(Object.keys(counts).length > 1000, 'the folders were walked');
  assert.deepEqual(capProblems(caps, counts), []);
});
