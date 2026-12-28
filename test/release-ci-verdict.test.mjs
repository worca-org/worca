import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciRunVerdict, versionOnlyChange } from '../tools/release-ci-verdict.mjs';

const pkg = (version, extra = {}) => JSON.stringify({ name: '@worca/app', version, dependencies: { tar: '7.5.23' }, ...extra }, null, 2);
const shrink = (version, top = version) => JSON.stringify({ name: '@worca/app', version: top, lockfileVersion: 3, packages: { '': { name: '@worca/app', version }, 'node_modules/tar': { version: '7.5.23' } } }, null, 2);

test('the answer for the commit before counts only when nothing but the version changed', () => {
  const before = { 'package.json': pkg('1.21.0'), 'npm-shrinkwrap.json': shrink('1.21.0') };
  const after = { 'package.json': pkg('1.22.0'), 'npm-shrinkwrap.json': shrink('1.22.0') };
  const ok = (files, was, is) => versionOnlyChange(files, was, is).ok;
  assert.equal(ok(['package.json', 'npm-shrinkwrap.json'], before, after), true);
  assert.equal(ok(['package.json', 'src/core/db.mjs'], before, after), false);
  assert.equal(ok(['package.json'], before, { 'package.json': pkg('1.22.0', { dependencies: { tar: '8.0.2' } }) }), false);
  const dep = JSON.parse(shrink('1.22.0')); dep.packages['node_modules/tar'].version = '8.0.2';
  assert.equal(ok(['npm-shrinkwrap.json'], before, { 'npm-shrinkwrap.json': JSON.stringify(dep) }), false);
  assert.equal(ok([], before, before), false);
  assert.equal(ok(['package.json'], { 'package.json': '' }, after), false);
});

const run = (over) => ({ path: '.github/workflows/ci.yml', event: 'push', status: 'completed', conclusion: 'success', run_number: 10, run_attempt: 1, ...over });

test('only a finished green CI run of a push lets a release out, the newest run and attempt winning', () => {
  assert.equal(ciRunVerdict(null), 'missing');
  assert.equal(ciRunVerdict([run({ path: '.github/workflows/parity-docker.yml' }), run({ event: 'pull_request' })]), 'missing');
  assert.equal(ciRunVerdict([run()]), 'success');
  assert.equal(ciRunVerdict([run({ status: 'in_progress', conclusion: null })]), 'pending');
  assert.equal(ciRunVerdict([run({ conclusion: 'cancelled' })]), 'failure');
  assert.equal(ciRunVerdict([run({ conclusion: 'failure', run_attempt: 1 }), run({ run_attempt: 2 })]), 'success', 'a green re-run counts');
  assert.equal(ciRunVerdict([run({ run_number: 11, conclusion: 'failure' }), run()]), 'failure');
});

