import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitDir } from './helpers/git-dir.mjs';
import { validateEvidenceConfig, loadEvidenceConfig } from '../plugins/pr-review/ci/evidence/config.mjs';
import { readBaseFile } from '../plugins/pr-review/gate/criteria.mjs';

const git = (cwd, cmd) => execSync(`git -c user.email=t@t -c user.name=t ${cmd}`, { cwd, stdio: 'pipe' });

test('config: reads evidence.json from the base branch, not the head', () => {
  const cwd = gitDir('evidence-config');
  const base = 'base-ref';
  assert.deepEqual(loadEvidenceConfig({ cwd, base: 'HEAD', criteriaDir: '.pr-review', exec: readBaseFile }), { missing: true });
  mkdirSync(join(cwd, '.pr-review'));
  writeFileSync(join(cwd, '.pr-review/evidence.json'), JSON.stringify({ version: 1, start: 'npm start', routes: [{ path: '/' }] }));
  git(cwd, 'add -A');
  git(cwd, 'commit -q -m base');
  git(cwd, `branch ${base}`);
  writeFileSync(join(cwd, '.pr-review/evidence.json'), JSON.stringify({ version: 1, start: 'evil', routes: [{ path: '/' }] }));
  git(cwd, 'commit -qam head');
  const r = loadEvidenceConfig({ cwd, base, criteriaDir: '.pr-review', exec: readBaseFile });
  assert.equal(r.config.start, 'npm start');
  const empty = gitDir('evidence-config-empty');
  mkdirSync(join(empty, '.pr-review'));
  writeFileSync(join(empty, '.pr-review/evidence.json'), JSON.stringify({ version: 1, start: 'x', routes: [{ path: '/' }] }));
  assert.deepEqual(loadEvidenceConfig({ cwd: empty, base: 'HEAD', criteriaDir: '.pr-review', exec: readBaseFile }), { missing: true });
  const bad = loadEvidenceConfig({ cwd, base: 'HEAD', criteriaDir: '.pr-review', exec: () => '{nope' });
  assert.match(bad.invalid, /JSON/);
  const inv = loadEvidenceConfig({ cwd, base: 'HEAD', criteriaDir: '.pr-review', exec: () => '{"version":1}' });
  assert.ok(inv.invalid);
});

test('config: refuses bad config', () => {
  const ok = { version: 1, start: 'npm start', routes: [{ path: '/' }] };
  const r = validateEvidenceConfig(ok);
  assert.equal(r.ok, true);
  assert.equal(r.value.setup, '');
  assert.equal(r.value.url, 'http://127.0.0.1:{port}/');
  assert.equal(r.value.readyPath, '/');
  assert.deepEqual(r.value.timeouts, { setupMs: 600000, readyMs: 60000, checksMs: 600000 });
  assert.equal(r.value.routes[0].selector, 'body');
  assert.deepEqual(r.value.allowStatus, []);
  assert.deepEqual(r.value.functional, {});
  assert.deepEqual(r.value.nonfunctional, { enabled: true, routes: ['/'], widths: [1280, 375] });
  assert.deepEqual(r.value.performance, { enabled: true, routes: ['/'], reps: 3, compareBase: false });
  const bad = (patch) => validateEvidenceConfig({ ...ok, ...patch });
  assert.equal(bad({ extra: 1 }).ok, false);
  assert.equal(bad({ url: 'http://example.com/' }).ok, false);
  assert.equal(bad({ url: 'http://localhost:{port}/x' }).ok, true);
  assert.equal(bad({ routes: Array.from({ length: 21 }, () => ({ path: '/' })) }).ok, false);
  assert.equal(bad({ routes: [] }).ok, false);
  assert.equal(bad({ routes: [{ path: '/a b' }] }).ok, false);
  assert.equal(bad({ version: 2 }).ok, false);
  assert.equal(validateEvidenceConfig({ version: 1, routes: [{ path: '/' }] }).ok, false);
  assert.equal(bad({ nonfunctional: { oops: 1 } }).ok, false);
  assert.equal(validateEvidenceConfig(null).ok, false);
});

test('config: repeated widths and an empty route name are refused', () => {
  const base = { version: 1, start: 'x', routes: [{ path: '/' }] };
  assert.equal(validateEvidenceConfig({ ...base, nonfunctional: { widths: [375, 375] } }).ok, false);
  assert.equal(validateEvidenceConfig({ ...base, routes: [{ path: '/', name: '' }] }).ok, false);
});

const withChecks = (checks) => validateEvidenceConfig({ version: 1, start: 'x', routes: [{ path: '/' }], checks });
const page = { id: 'page-runs', name: 'Runs page', when: ['ui/**'], page: { path: '/#runs' } };

test('checks: every refusal is named', () => {
  const first = (checks) => withChecks(checks).errors?.[0];
  assert.match(first([]), /checks: must list 1 to 40 entries/);
  assert.match(first(Array.from({ length: 41 }, (_, i) => ({ ...page, id: `p${i}` }))), /checks: must list 1 to 40 entries/);
  assert.match(first(['x']), /checks\[0\]: must be an object/);
  assert.match(first([{ ...page, extra: 1 }]), /checks\[0\]: unknown key "extra"/);
  assert.match(first([{ ...page, id: 'Bad Id' }]), /checks\[0\]\.id: must match/);
  assert.match(first([page, page]), /checks\[1\]\.id: repeats/);
  for (const id of ['route', 'route-1', 'nf', 'perf-x', 'cmd', 'checks', 'invalid']) {
    assert.match(first([{ ...page, id }]), /checks\[0\]\.id: is reserved by the runner/, id);
  }
  assert.equal(withChecks([{ ...page, id: 'routes-page' }]).ok, true);
  assert.match(first([{ ...page, name: 'bad|name' }]), /checks\[0\]\.name: must match/);
  assert.match(first([{ ...page, when: [] }]), /checks\[0\]\.when: must list 1 to 20 globs/);
  assert.match(first([{ ...page, unless: [] }]), /checks\[0\]\.unless: must list 1 to 20 globs/);
  assert.match(first([{ ...page, when: ['a'.repeat(400)] }]), /checks\[0\]\.when\[0\]: not a valid glob/);
  assert.match(first([{ id: 'a', name: 'A', when: ['x'] }]), /checks\[0\]: needs exactly one of page and script/);
  assert.match(first([{ ...page, script: 'a.mjs' }]), /checks\[0\]: needs exactly one of page and script/);
  assert.match(first([{ ...page, page: 'x' }]), /checks\[0\]\.page: must be an object with a path/);
  assert.match(first([{ ...page, page: { path: '/a b' } }]), /checks\[0\]\.page\.path: must match/);
  assert.match(first([{ ...page, page: { path: '/', selector: 1 } }]), /checks\[0\]\.page\.selector: must be a string/);
  assert.match(first([{ ...page, page: { path: '/', x: 1 } }]), /checks\[0\]\.page: unknown key "x"/);
  const script = { id: 's', name: 'S', when: ['x'], script: 'a/b.mjs' };
  for (const bad of ['/abs.mjs', '../a.mjs', 'a/./b.mjs', '-a.mjs', 'a.sh', 'a b.mjs', 'a/../b.mjs']) {
    assert.match(first([{ ...script, script: bad }]), /checks\[0\]\.script: must be a relative \.mjs, \.cjs or \.js path/, bad);
  }
  assert.match(first([{ ...script, compare: 'yes' }]), /checks\[0\]\.compare: must be a boolean/);
  assert.match(first([{ ...page, compare: true }]), /checks\[0\]\.compare: only a script can compare/);
});

test('checks: defaults', () => {
  const r = withChecks([page, { id: 's', name: 'S', when: ['x'], script: 'a.cjs' }]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.checks, [
    { id: 'page-runs', name: 'Runs page', when: ['ui/**'], unless: [], page: { path: '/#runs', selector: 'body' }, compare: false },
    { id: 's', name: 'S', when: ['x'], unless: [], script: 'a.cjs', compare: false },
  ]);
});

test('no checks key: value unchanged', () => {
  const r = validateEvidenceConfig({ version: 1, start: 'x', routes: [{ path: '/' }] });
  assert.equal('checks' in r.value, false);
});

test('checks: the limits are exported', async () => {
  const m = await import('../plugins/pr-review/ci/evidence/config.mjs');
  assert.deepEqual([m.MAP_MAX_ENTRIES, m.MAP_MAX_RUN, m.MAP_ENTRY_MS, m.MAP_SCRIPT_CHECKS], [40, 12, 180000, 20]);
});
