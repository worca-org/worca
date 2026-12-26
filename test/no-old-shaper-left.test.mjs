import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FOLDERS = ['src/core/shape', 'src/shared/shape', 'ui/public/shape', 'ui/routes/shape'];
const IMPORT_RE = /\b(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]/g;
const CODE = /\.(mjs|cjs|js)$/;
const TEXT = /\.(mjs|cjs|js|json|css|html|md)$/;

const posix = (p) => p.split(path.sep).join('/');
const rel = (abs) => posix(path.relative(ROOT, abs));
const walk = (d, keep, out = []) => {
  if (!existsSync(d)) return out;
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, keep, out); } else if (keep.test(e.name)) out.push(p);
  }
  return out;
};
const under = (dirs, keep) => dirs.flatMap((d) => walk(path.join(ROOT, d), keep));

test('the four folders are gone', () => {
  assert.deepEqual(FOLDERS.filter((f) => existsSync(path.join(ROOT, f))), []);
});

test('no file under src, ui or agents imports a path with /shape/', () => {
  const hits = [];
  for (const abs of under(['src', 'ui', 'agents'], CODE)) {
    for (const m of readFileSync(abs, 'utf8').matchAll(IMPORT_RE)) {
      const spec = m[1] || m[2] || m[3];
      if (spec.includes('/shape/')) hits.push(`${rel(abs)}: ${spec}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('the words wf_shape and shaperSmallRuns each have one place left', () => {
  const texts = under(['src', 'ui', 'agents'], TEXT).map((abs) => [rel(abs), readFileSync(abs, 'utf8')]);
  const having = (word) => texts.filter(([, text]) => word.test(text)).map(([file]) => file);
  assert.deepEqual(having(/\bwf_shape/), ['src/core/migrations/old-shaper.mjs']);
  assert.deepEqual(having(/shaperSmallRuns/), ['src/shared/flags/registry.mjs']);
});

test('no doc links docs/shape-it-first.md', () => {
  const docs = [...under(['docs'], TEXT), ...['README.md', 'CONTRIBUTING.md', 'CHANGELOG.md'].map((f) => path.join(ROOT, f))];
  assert.equal(existsSync(path.join(ROOT, 'docs/shape-it-first.md')), false, 'docs/shape-it-first.md is gone');
  assert.deepEqual(docs.filter((abs) => /shape-it-first\.md/.test(readFileSync(abs, 'utf8'))).map(rel), []);
});
