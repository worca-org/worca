// test/old-shaper-imports.test.mjs — plan 08 (C4, point 4): the import guard while the old Shaper leaves.
// - No neutral home imports the Shaper: a file that general code moved into (08-1 to 08-3) has no import whose path
//   names one of the Shaper's folders or parts. A home that does not exist yet is skipped; each slice adds its own.
// - The general files that import the four folders (src/core/shape, src/shared/shape, ui/public/shape,
//   ui/routes/shape) are exactly the fixture's: `{ "landed": [...], "files": { "<file>": "<slice>" } }`, the slice
//   being the one that removes the file's last such import. A new importer fails here. Each slice deletes its own
//   entries and adds itself to `landed`; an entry whose slice has landed and whose import is still there fails.
// The scan reads src/ and ui/ only (tools/ scripts import the folders too, and go with them in 08-12b).
// Remake the fixture's file list with `UPDATE_OLD_SHAPER_IMPORTERS=1`: a file keeps its slice, a new one gets '?',
// which the next run refuses until a slice is named. 08-12a deletes this test and its fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = path.join(ROOT, 'test/fixtures/old-shaper/outside-importers.json');
const FOLDERS = ['src/core/shape/', 'src/shared/shape/', 'ui/public/shape/', 'ui/routes/shape/'];
/** The neutral homes of the slices so far (08-1, 08-2, 08-3). */
const NEUTRAL_HOMES = ['src/shared/review/', 'src/shared/ask-kinds.mjs', 'src/shared/ship-modes.mjs',
  'src/shared/plan-version.mjs', 'src/core/run-rounds.mjs',
  'ui/public/ask/', 'ui/public/requirements-attach/', 'ui/public/history/release-row.mjs', 'ui/public/runs/review-checklists.mjs',
  'ui/public/chat/rounds.mjs',
  'src/core/run-changes.mjs', 'src/core/ask/run-changes-deps.mjs', 'src/shared/run-landing.mjs', 'ui/public/chat/changes-card.mjs'];
/** They hold the Shaper's own rules until 08-12a. */
const HOME_EXCEPTIONS = new Set(['src/shared/review/coverage.mjs', 'src/shared/review/decisions.mjs', 'src/shared/review/plan-concern.mjs']);
const SHAPER_PATH_RE = /\/shape\/|shape-tool-deps|prompt-check|guide-model|chat\/role-picker|chat\/guide-line/;
const IMPORT_RE = /\b(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
const SLICE_RE = /^0\d-\d+[a-z]?$/;

const posix = (p) => p.split(path.sep).join('/');
const walk = (d, out = []) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); } else if (/\.(mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
};
const specs = (file) => [...readFileSync(file, 'utf8').matchAll(IMPORT_RE)].map((m) => m[1] || m[2]);
const rel = (abs) => posix(path.relative(ROOT, abs));
const inFolders = (relPath) => FOLDERS.some((f) => relPath.startsWith(f));

/** Every file under src/ and ui/, outside the four folders, with a relative import that lands inside them. */
function outsideImporters() {
  const out = [];
  for (const abs of [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'ui'))]) {
    const me = rel(abs);
    if (inFolders(me)) continue;
    const hits = specs(abs).filter((s) => /^\.\.?\//.test(s) && inFolders(rel(path.resolve(path.dirname(abs), s))));
    if (hits.length) out.push(me);
  }
  return out.sort();
}

const readFixture = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));

test('no neutral home imports the old Shaper', () => {
  const files = [];
  for (const home of NEUTRAL_HOMES) {
    const abs = path.join(ROOT, home);
    if (!existsSync(abs)) continue;   // a home of a later slice
    files.push(...(statSync(abs).isDirectory() ? walk(abs) : [abs]));
  }
  assert.ok(files.length > 0, 'at least one neutral home exists (the guard is never vacuous)');
  const bad = [];
  for (const abs of files) {
    if (HOME_EXCEPTIONS.has(rel(abs))) continue;
    for (const s of specs(abs)) if (SHAPER_PATH_RE.test(s)) bad.push(`${rel(abs)} imports ${s}`);
  }
  assert.deepEqual(bad, []);
});

test('the general files that import the four folders are the listed ones', () => {
  const scan = outsideImporters();
  if (process.env.UPDATE_OLD_SHAPER_IMPORTERS === '1') {
    const old = existsSync(FIXTURE) ? readFixture() : { landed: [], files: {} };
    const files = Object.fromEntries(scan.map((f) => [f, old.files?.[f] ?? '?']));
    writeFileSync(FIXTURE, JSON.stringify({ landed: old.landed || [], files }, null, 2) + '\n');
  }
  const fx = readFixture();
  assert.deepEqual(Object.keys(fx).sort(), ['files', 'landed'], 'the fixture holds `landed` and `files` only');
  assert.deepEqual(Object.keys(fx.files).sort(), scan);
  const unnamed = Object.entries(fx.files).filter(([, s]) => !SLICE_RE.test(s)).map(([f]) => f);
  assert.deepEqual(unnamed, [], 'every listed file names the slice that removes its last import of the four folders');
});

test('a listed file whose slice has landed imports them no more', () => {
  const fx = readFixture();
  assert.ok(Array.isArray(fx.landed) && fx.landed.every((s) => SLICE_RE.test(s)), '`landed` is a list of slice ids');
  const scan = new Set(outsideImporters());
  const left = Object.entries(fx.files).filter(([f, s]) => fx.landed.includes(s) && scan.has(f)).map(([f, s]) => `${f} (${s})`);
  assert.deepEqual(left, []);
});

// 08-2 (Δ8): the plain run card's round words are a copy in ui/public/chat/rounds.mjs; the Shaper's log keeps its own until
// it leaves. The two must read the same.
test('the two copies of the round words are equal', async () => {
  const card = await import('../ui/public/chat/rounds.mjs');
  const shaper = await import('../src/shared/shape/feature-log.mjs');
  const inputs = [
    [1, 'Add a chart'],
    [2, 'make it blue', 'running'],
    [3, 'make it red', 'stopped'],
    [4, 'Fix the review', 'done', { kind: 'pushed', sha: 'abc1234' }],
    [5, 'Fix the checks', 'done', { kind: 'ended', reason: 'merged' }],
    [6, 'Fix the conflicts', 'error', { kind: 'failed', reason: 'fix-failed' }],
  ];
  for (const args of inputs) assert.equal(card.roundText(...args), shaper.roundText(...args), JSON.stringify(args));
  assert.equal(card.roundText(...inputs[5]), 'Round 6 · Fix the conflicts · nothing pushed: the fix run failed');
});
