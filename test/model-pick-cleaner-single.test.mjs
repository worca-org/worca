import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { posix } from './helpers/posix-path.mjs';

const ROOTS = ['src', 'ui'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor']);
const OWNER = 'src/shared/graph/role-slots.mjs';

function files() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (SKIP_DIRS.has(e)) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mjs|js)$/.test(e)) out.push(posix(p));
    }
  };
  for (const r of ROOTS) walk(r);
  return out;
}

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

const SOURCES = new Map(files().map((f) => [f, stripComments(readFileSync(f, 'utf8'))]));

const PAIR_TRIM = /\.model\.trim\(\)[\s\S]{0,300}?\.effort\.trim\(\)|\.effort\.trim\(\)[\s\S]{0,300}?\.model\.trim\(\)/g;

const LOOK_ALIKES = Object.freeze({
  'src/core/config.mjs': 3,
  'src/core/settings-cascade.mjs': 1,
  'src/core/settings.mjs': 3,
  'src/core/workflow-share.mjs': 1,
  'src/core/workflows.mjs': 1,
});

test('cleanPick is defined only in src/shared/graph/role-slots.mjs', () => {
  const defs = [...SOURCES].filter(([, src]) => /\b(?:function|const|let|var)\s+cleanPick\b/.test(src)).map(([f]) => f);
  assert.deepEqual(defs, [OWNER]);
});

test('no second model-pick cleaner: pair trims outside role-slots are the known look-alikes', () => {
  const counts = {};
  for (const [f, src] of SOURCES) {
    if (f === OWNER) continue;
    const n = (src.match(PAIR_TRIM) || []).length;
    if (n) counts[f] = n;
  }
  const extra = Object.entries(counts).filter(([f, n]) => n !== LOOK_ALIKES[f]).map(([f, n]) => `${f}: ${n}`);
  assert.deepEqual(counts, { ...LOOK_ALIKES },
    `pair trims outside ${OWNER} changed (${extra.join(', ') || 'a look-alike went away'}). ` +
    `Import cleanPick / pickOrDrop from ${OWNER} instead of trimming model and effort by hand; ` +
    'a validator or a different contract goes into LOOK_ALIKES with its reason.');
});

test('run-overlay role picks are cleaned by role-slots', () => {
  const imports = SOURCES.get('src/core/run-overlay.mjs').split('\n').filter((l) => l.startsWith('import '));
  assert.ok(imports.some((l) => /^import\s*\{[^}]*\bcleanPick\b[^}]*\}\s*from\s*'\.\.\/shared\/graph\/role-slots\.mjs';/.test(l)),
    `src/core/run-overlay.mjs must import cleanPick from ../shared/graph/role-slots.mjs (imports: ${imports.join(' | ')})`);
});

test('one role-key regex', () => {
  const homes = [...SOURCES].filter(([, src]) => src.includes('/^[a-z]{1,24}$/')).map(([f]) => f);
  assert.deepEqual(homes, ['src/shared/graph/role-review-step.mjs']);
});
