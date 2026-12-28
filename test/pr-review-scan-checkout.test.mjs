import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';
import gate from '../plugins/pr-review/scripts/pr-review-gate.mjs';
import { scanCheckout, liveCheckOf, requireWritesOutputs } from '../plugins/pr-review/gate/scan-checkout.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function repo(second) {
  const dir = tmpDir('scancheckout-');
  git(dir, 'init', '-q');
  const commit = (files, msg) => {
    for (const [rel, text] of Object.entries(files)) {
      const abs = join(dir, ...rel.split('/'));
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', msg);
  };
  commit({ 'README.md': '# hi\n' }, 'first');
  git(dir, 'branch', 'pr-base');
  commit(second, 'change');
  return dir;
}

const exec = (cwd) => (args) => {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
};

test('scan-checkout: the runner and the gate agree', async () => {
  for (const second of [{ 'src/feature.mjs': 'export const a = 1;\n' }, { 'docs/a.md': 'text\n' }]) {
    const cwd = repo(second);
    const out = tmpDir('scancheckout-out-');
    const taskPath = join(out, 'task.md');
    writeFileSync(taskPath, 'Review this pull request.');
    const paths = { diff: join(out, 'd.md'), scan: join(out, 's.json'), skipped: join(out, 'k.md') };
    await gate({
      inputs: { task: { path: taskPath } },
      outputs: { diff: { path: paths.diff }, scan: { path: paths.scan }, skipped: { path: paths.skipped } },
      params: { base: 'pr-base', criteriaDir: '.worca/pr-review', maxDiffBytes: 512000 },
      ctx: { cwd, confineReads: true, writesOutputs: true },
      log: () => {},
    });
    const gateScan = JSON.parse(readFileSync(paths.scan, 'utf8'));
    const args = { cwd, base: 'pr-base', criteriaDir: '.worca/pr-review', exec: exec(cwd) };
    assert.deepEqual(liveCheckOf(args), gateScan.liveCheck);
    assert.deepEqual(scanCheckout(args).scan.liveCheck, gateScan.liveCheck);
  }
});

const evidenceJson = (checks) => JSON.stringify({ version: 1, start: 'x', routes: [{ path: '/' }], ...(checks ? { checks } : {}) });
const MAP = [{ id: 'lib-check', name: 'Lib', when: ['lib/**'], script: 'c.mjs' }];

function repoWithMap(baseFiles, second) {
  const dir = tmpDir('scancheckout-map-');
  git(dir, 'init', '-q');
  const commit = (files, msg) => {
    for (const [rel, text] of Object.entries(files)) {
      const abs = join(dir, ...rel.split('/'));
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', msg);
  };
  commit({ 'README.md': '# hi\n', ...baseFiles }, 'first');
  git(dir, 'branch', 'pr-base');
  commit(second, 'change');
  return dir;
}

test('scan-checkout: the runner and the gate agree with a base map', async () => {
  const cwd = repoWithMap({ '.worca/pr-review/evidence.json': evidenceJson(MAP) }, { 'lib/feature.mjs': 'export const a = 1;\n', 'other/x.mjs': 'export const b = 1;\n' });
  const out = tmpDir('scancheckout-map-out-');
  const taskPath = join(out, 'task.md');
  writeFileSync(taskPath, 'Review this pull request.');
  const paths = { diff: join(out, 'd.md'), scan: join(out, 's.json'), skipped: join(out, 'k.md') };
  await gate({
    inputs: { task: { path: taskPath } },
    outputs: { diff: { path: paths.diff }, scan: { path: paths.scan }, skipped: { path: paths.skipped } },
    params: { base: 'pr-base', criteriaDir: '.worca/pr-review', maxDiffBytes: 512000 },
    ctx: { cwd, confineReads: true, writesOutputs: true },
    log: () => {},
  });
  const gateScan = JSON.parse(readFileSync(paths.scan, 'utf8'));
  const args = { cwd, base: 'pr-base', criteriaDir: '.worca/pr-review', exec: exec(cwd) };
  assert.equal(gateScan.liveCheck.required, true);
  assert.deepEqual(gateScan.liveCheck.checks, ['lib-check']);
  assert.deepEqual(gateScan.notCovered, { count: 1, paths: ['other/x.mjs'] });
  assert.deepEqual(liveCheckOf(args), gateScan.liveCheck);
});

test('scan-checkout: a head edit of evidence.json does not change the map', () => {
  const cwd = repoWithMap({ '.worca/pr-review/evidence.json': evidenceJson(MAP) }, { '.worca/pr-review/evidence.json': evidenceJson([{ ...MAP[0], when: ['nothing/**'] }]), 'lib/a.mjs': 'x\n' });
  const live = liveCheckOf({ cwd, base: 'pr-base', criteriaDir: '.worca/pr-review', exec: exec(cwd) });
  assert.deepEqual(live.checks, ['lib-check']);
});

test('scan-checkout: an invalid evidence.json gives no map and one warning', () => {
  const cwd = repoWithMap({ '.worca/pr-review/evidence.json': evidenceJson([{ id: 'route', name: 'R', when: ['lib/**'], script: 'c.mjs' }]) }, { 'lib/a.mjs': 'x\n' });
  const r = scanCheckout({ cwd, base: 'pr-base', criteriaDir: '.worca/pr-review', exec: exec(cwd) });
  assert.equal('notCovered' in r.scan, false);
  assert.equal('checks' in r.scan.liveCheck, false);
  assert.equal(r.warnings.filter((w) => /test map/.test(w)).length, 1);
  assert.match(r.warnings.at(-1), /^the test map in \.worca\/pr-review\/evidence\.json is not used: /);
});

function renameRepo(baseFiles, moves, baseMap) {
  const dir = tmpDir('scancheckout-rename-');
  git(dir, 'init', '-q');
  const files = { 'README.md': '# hi\n', ...baseFiles, ...(baseMap ? { '.worca/pr-review/evidence.json': evidenceJson(baseMap) } : {}) };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, ...rel.split('/'), '..'), { recursive: true });
    writeFileSync(join(dir, ...rel.split('/')), text);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'branch', 'pr-base');
  for (const [from, to] of moves) {
    mkdirSync(join(dir, ...to.split('/'), '..'), { recursive: true });
    git(dir, 'mv', from, to);
  }
  git(dir, 'commit', '-q', '-m', 'move');
  return dir;
}
const scanOf = (cwd) => scanCheckout({ cwd, base: 'pr-base', criteriaDir: '.worca/pr-review', exec: exec(cwd) });
const BODY = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('');

test("scan-checkout: a rename out of a sensitive area keeps the old path's area, the sensitive flag and the questions", () => {
  const cwd = renameRepo({ 'package.json': `{"name":"x",\n${BODY.replaceAll('line', '"k":')}}\n` }, [['package.json', 'docs/old.txt']]);
  const r = scanOf(cwd);
  assert.deepEqual(r.renames, [{ from: 'package.json', to: 'docs/old.txt' }]);
  assert.ok(r.scan.sensitive.some((x) => x.path === 'package.json'));
  assert.equal(r.scan.areas.deps, 1);
  assert.ok(r.scan.questions.some((q) => q.paths.includes('package.json')));
});

test('scan-checkout: a code file renamed into docs is not skipped as docs-only', () => {
  const cwd = renameRepo({ 'src/a.mjs': BODY }, [['src/a.mjs', 'docs/a.md']]);
  const { scan } = scanOf(cwd);
  assert.equal(scan.skip, null);
  assert.equal(scan.files, 2);
});

test('scan-checkout: the test map entry of the old path is matched; notCovered lists the old path when nothing covers it', () => {
  const map = [{ id: 'lib-check', name: 'Lib', when: ['lib/**'], script: 'c.mjs' }];
  const hit = scanOf(renameRepo({ 'lib/a.mjs': BODY }, [['lib/a.mjs', 'docs/a.md']], map)).scan;
  assert.deepEqual(hit.liveCheck.checks, ['lib-check']);
  const miss = scanOf(renameRepo({ 'other/a.mjs': BODY }, [['other/a.mjs', 'docs/a.md']], map)).scan;
  assert.deepEqual(miss.notCovered.paths, ['other/a.mjs']);
});

test('scan-checkout: a real copy record (C) adds the copy, not its source a second time', () => {
  const cwd = repoWithMap({ 'src/a.mjs': BODY }, { 'src/a.mjs': `${BODY}more\n`, 'src/copy.mjs': BODY });
  const listing = git(cwd, '-c', 'diff.renames=copies', 'diff', '--name-status', 'pr-base...HEAD');
  assert.match(listing, /^C\d+\tsrc\/a\.mjs\tsrc\/copy\.mjs$/m);
  git(cwd, 'config', 'diff.renames', 'copies');
  const r = scanOf(cwd);
  assert.deepEqual([r.renames, r.paths, r.scan.files], [[], ['src/a.mjs', 'src/copy.mjs'], 2]);
});

test('requireWritesOutputs: bench and writesOutputs pass; anything else names a newer Worca', () => {
  requireWritesOutputs({ bench: true }, 'g');
  requireWritesOutputs({ writesOutputs: true }, 'g');
  assert.throws(() => requireWritesOutputs({}, 'g'), /^Error: g: .*a newer Worca/s);
});
