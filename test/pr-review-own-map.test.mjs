import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { validateEvidenceConfig } from '../plugins/pr-review/ci/evidence/config.mjs';
import { checkError } from '../plugins/pr-review/ci/evidence/format.mjs';
import { matchesAny } from '../plugins/pr-review/gate/glob.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addProject, results, settledRead, shapeDiff, shapeOf } from '../.worca/pr-review/checks/lib.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const config = JSON.parse(read('.worca/pr-review/evidence.json'));
const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);

test("Worca's evidence.json with checks validates", () => {
  const r = validateEvidenceConfig(config);
  assert.deepEqual(r.errors ?? [], []);
  assert.deepEqual(r.value.checks.map((c) => c.id), ['mock-run', 'chat', 'api-runs', 'page-chat', 'page-runs', 'page-projects', 'page-stats', 'page-settings']);
});

test('every when and unless glob matches a tracked file', () => {
  for (const c of config.checks) {
    for (const g of [...c.when, ...(c.unless ?? [])]) {
      assert.ok(tracked.some((f) => matchesAny(f, [g])), `${c.id}: ${g}`);
    }
  }
});

test('every script exists and imports only node: and relative repository files', () => {
  const files = [...config.checks.filter((c) => c.script).map((c) => c.script), '.worca/pr-review/checks/lib.mjs'];
  for (const f of files) {
    assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
    const specs = [...read(f).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    for (const s of specs) assert.ok(s.startsWith('node:') || (s.startsWith('.') && existsSync(new URL(s, new URL(`../${f}`, import.meta.url)))), `${f}: ${s}`);
  }
});

test("every page entry's path is one of the smoke routes", () => {
  const smoke = config.routes.map((r) => r.path);
  for (const c of config.checks.filter((x) => x.page)) assert.ok(smoke.includes(c.page.path), c.id);
});

test('lib.mjs results validate as evidence checks', () => {
  const r = results('/dev/null');
  r.pass('a', 'A check');
  r.fail('b', 'B check', 'it broke\nbadly');
  r.warn('c', 'C check', 'x'.repeat(900));
  r.list.forEach((c, i) => assert.equal(checkError({ ...c, id: `api-runs-${c.id}` }, i), null));
});

test('lib.mjs: settledRead waits until a key filled in the background has landed', async () => {
  const reads = [{ status: 200, json: { a: 1 } }, { status: 200, json: { a: 1, baseCheck: { at: 'x' } } }, { status: 200, json: { a: 1, baseCheck: { at: 'x' } } }];
  let n = 0;
  const got = await settledRead(async () => reads[Math.min(n++, 2)], { gap: 1 });
  assert.deepEqual(Object.keys(got.json), ['a', 'baseCheck']);
  assert.equal(n, 3);
});

test('lib.mjs: addProject gives a different name on every call', async () => {
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o) => { seen.push(JSON.parse(o.body).name); return { status: 200, text: async () => '{}' }; };
  try {
    const dir = mkdtempSync(join(tmpdir(), 'own-map-'));
    await addProject('http://x', dir, 'l');
    await addProject('http://x', dir, 'l');
    rmSync(dir, { recursive: true, force: true });
  } finally { globalThis.fetch = orig; }
  assert.notEqual(seen[0], seen[1]);
});

test('lib.mjs: shapeOf and shapeDiff tell removed, added and changed keys apart', () => {
  const a = shapeOf({ id: 'x', n: 1, list: [{ k: 1 }], gone: true });
  const b = shapeOf({ id: 5, list: [{ k: 1, extra: 2 }], fresh: null });
  assert.deepEqual(shapeDiff(a, b), { removed: ['.gone', '.n'], added: ['.fresh', '.list[].extra'], changed: ['.id'] });
  assert.deepEqual(shapeDiff(shapeOf({ at: null, run: null }), shapeOf({ at: 'x', run: { id: 1 } })), { removed: [], added: [], changed: [] });
  assert.deepEqual(shapeDiff(shapeOf({ at: 'x', run: { id: 1 } }), shapeOf({ at: null, run: null })), { removed: [], added: [], changed: [] });
  assert.deepEqual(shapeDiff(shapeOf({ list: [] }), shapeOf({ list: [{ a: 1 }] })), { removed: [], added: [], changed: [] });
});

test('lib.mjs: writeThenClean writes the result before a cleanup that throws, and does not throw', async () => {
  const { writeThenClean } = await import('../.worca/pr-review/checks/lib.mjs');
  const order = [];
  const r = { write: () => order.push('write') };
  const quiet = console.error;
  console.error = () => {};
  try {
    writeThenClean(r, () => { order.push('first'); throw new Error('boom'); }, () => order.push('second'));
    writeThenClean({ write: () => { throw new Error('disk'); } }, () => order.push('after failed write'));
  } finally { console.error = quiet; }
  assert.deepEqual(order, ['write', 'first', 'second', 'after failed write']);
});

test('every map script ends in writeThenClean and calls no rmSync or write outside it', () => {
  for (const f of ['mock-run', 'chat', 'api-runs']) {
    const src = read(`.worca/pr-review/checks/${f}.mjs`);
    const finallyAt = src.lastIndexOf('} finally {');
    const tail = src.slice(finallyAt);
    assert.match(tail, /^\} finally \{\n  writeThenClean\(r, .*\);\n\}\n$/, f);
    assert.doesNotMatch(src.slice(0, finallyAt), /r\.write\(\)/, f);
    assert.equal((src.match(/rmSync\(/g) || []).length, 1, f);
  }
});
