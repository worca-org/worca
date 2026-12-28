import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { tmpDir } from './helpers/tmp.mjs';
import { answerOf, main, plainLine, CHECKS_NOTE, COUNT_EXTRA } from '../plugins/pr-review/ci/fix-answer.mjs';
import { AUTOMATION_MARKER } from '../src/core/automations.mjs';
import { refusalText } from '../src/core/pr-conflict.mjs';

const APP = join(import.meta.dirname, '..');
const root = tmpDir('pr-review-ci-fix-answer');
after(() => rm(root, { recursive: true, force: true }));

const SHA = (c) => c.repeat(40);
const RESULT = {
  version: 1, commit: SHA('c'), head: SHA('a'), base: SHA('b'), baseRef: 'dev', headRef: 'feat', conflicted: ['f.txt'],
  files: [{ path: 'f.txt', how: 'kept both\u0007 lines' }, { path: 'other.txt', how: 'not conflicted' }],
};
const ok = { result: 'success' };
const state = (over = {}) => ({
  decide: { ...ok, go: 'true', answer: 'none', reason: '', baseRef: 'dev', attempt: '1' },
  resolve: { ...ok, status: 'yes', reason: '' },
  test: { ...ok, value: 'passed' },
  push: { ...ok, status: 'yes', reason: '', answered: '' },
  success: RESULT,
  runAttempt: '1',
  ruleOn: 'true',
  ...over,
});
const lib = async () => ({
  ...(await import('../src/core/pr-conflict.mjs')),
  ...(await import('../src/core/pr-resolve.mjs')),
  AUTOMATION_MARKER,
});
const answer = async (s) => answerOf(s, await lib());

test('decide: answer none writes nothing, even when later jobs were skipped', async () => {
  const a = await answer(state({ decide: { ...ok, go: 'false', answer: 'none', reason: 'not-allowed' }, resolve: { result: 'skipped' } }));
  assert.equal(a.kind, 'none');
  assert.equal(a.text, '');
});

test('decide: a refusal is the fixed refusal sentence with the marker first', async () => {
  const a = await answer(state({ decide: { ...ok, answer: 'refusal', reason: 'no-conflict', baseRef: 'dev' } }));
  assert.equal(a.kind, 'refusal');
  assert.ok(a.text.startsWith(`${AUTOMATION_MARKER}\n`));
  assert.ok(a.text.includes(refusalText('no-conflict', { base: 'dev' })));
});

test('decide: a failure, or a Decide job that did not succeed, is a failure', async () => {
  const a = await answer(state({ decide: { ...ok, answer: 'failure', reason: 'start-refused' } }));
  assert.equal(a.kind, 'failure');
  assert.ok(a.text.includes(`I didn't push anything: ${COUNT_EXTRA}.`));
  const b = await answer(state({ decide: { result: 'failure', answer: 'refusal', reason: 'fork' } }));
  assert.equal(b.kind, 'failure');
  assert.equal(b.reason, 'run-failed');
});

test('resolve: a failed job is run-failed and a cancelled one interrupted', async () => {
  const failed = await answer(state({ resolve: { result: 'failure' } }));
  assert.equal(failed.reason, 'run-failed');
  const cancelled = await answer(state({ resolve: { result: 'cancelled' } }));
  assert.equal(cancelled.reason, 'interrupted');
  assert.ok(cancelled.text.includes('Worca stopped before it finished; nothing was pushed'));
});

test('resolve: a refused result with a plain refusal is a refusal, other reasons are failures', async () => {
  const a = await answer(state({ resolve: { ...ok, status: 'refused', reason: 'workflow-files' } }));
  assert.equal(a.kind, 'refusal');
  const b = await answer(state({ resolve: { ...ok, status: 'refused', reason: 'git-failed' } }));
  assert.equal(b.kind, 'failure');
  assert.equal(b.reason, 'git-failed');
  const c = await answer(state({ resolve: { ...ok, status: 'unknown', reason: 'run-failed' } }));
  assert.equal(c.kind, 'failure');
});

test('no-tests and bad-tests are refusals with the path and the base branch', async () => {
  const a = await answer(state({ resolve: { ...ok, status: 'refused', reason: 'no-tests', testsFile: '.worca/fix.json' } }));
  assert.deepEqual([a.kind, a.reason], ['refusal', 'no-tests']);
  assert.ok(a.text.includes(refusalText('no-tests', { path: '.worca/fix.json', base: 'dev' })));
  const b = await answer(state({ resolve: { ...ok, status: 'refused', reason: 'bad-tests', testsFile: 'x.json', detail: 'a [link](http://x) `no`' } }));
  assert.ok(b.text.includes('`x.json` on `dev` is not valid: a (link)(http:/\u200b/x) \'no\'.'));
});

test('cost-cap and the review\'s reason reach the answer', async () => {
  const a = await answer(state({ resolve: { ...ok, status: 'unknown', reason: 'cost-cap' } }));
  assert.ok(a.text.includes("I didn't push anything: the run reached its cost cap."));
  const b = await answer(state({ resolve: { ...ok, status: 'unknown', reason: 'run-failed', detail: 'the run wrote no verdict' } }));
  assert.ok(b.text.includes("I didn't push anything: the run wrote no verdict."));
});

test('a re-run without a new decision says to write the command again', async () => {
  const a = await answer(state({ resolve: { result: 'skipped' }, runAttempt: '2' }));
  assert.deepEqual([a.kind, a.reason], ['refusal', 'again']);
  assert.ok(a.text.includes('Reply `/worca fix conflicts` again'));
});

test('a skipped job with the rule off is rule-off', async () => {
  const off = { ruleOn: 'false' };
  assert.equal((await answer(state({ resolve: { result: 'skipped' }, ...off }))).reason, 'rule-off');
  assert.equal((await answer(state({ test: { result: 'skipped', value: '' }, ...off }))).reason, 'rule-off');
  assert.equal((await answer(state({ push: { result: 'skipped' }, ...off }))).reason, 'rule-off');
  assert.equal((await answer(state({ push: { result: 'skipped' } }))).reason, 'run-failed');
});

test('pushed is success also when Push failed or was cancelled later', async () => {
  for (const result of ['failure', 'cancelled']) assert.equal((await answer(state({ push: { result, status: 'yes', reason: '', answered: '' } }))).kind, 'success');
});

test('an unknown push state is never "I didn\'t push anything"', async () => {
  for (const push of [{ result: 'failure' }, { result: 'cancelled' }, { result: 'success', status: 'unknown', reason: '' }, { result: 'success', status: 'unknown', reason: 'push-unknown' }]) {
    const a = await answer(state({ push }));
    assert.equal(a.reason, 'push-unknown');
    assert.ok(!a.text.includes("I didn't push anything"));
  }
});

test('a refused push re-check gives its own reason', async () => {
  const a = await answer(state({ push: { result: 'failure', status: 'refused', reason: 'closed' } }));
  assert.ok(a.text.includes("I didn't push anything: the pull request is not open any more."));
});

test('plainLine neutralises mentions, links, images, html and backticks', () => {
  const out = plainLine('`a` @bob ![i](https://x.test/p.png) <b>x</b> [t](u)');
  assert.ok(!/[`<\[\]]/.test(out));
  assert.ok(!/@\w/.test(out));
  assert.ok(!out.includes('://'));
  assert.equal(plainLine(5), '');
});

test('success: lines and file names are neutralised', async () => {
  const a = await answer(state({ success: { ...RESULT, conflicted: ['@bob.txt'], files: [{ path: '@bob.txt', how: 'see https://x.test @alice <i>' }] } }));
  assert.ok(!a.text.includes('@bob'));
  assert.ok(!a.text.includes('@alice'));
  assert.ok(!a.text.includes('https://'));
  assert.ok(!a.text.includes('<i>'));
});

test('test: a value other than passed, or a test job that did not run, is a failure with that reason', async () => {
  const a = await answer(state({ test: { ...ok, value: 'tests-failed' } }));
  assert.equal(a.reason, 'tests-failed');
  const b = await answer(state({ test: { ...ok, value: 'not-a-reason' } }));
  assert.equal(b.reason, 'git-failed');
  const c = await answer(state({ test: { result: 'skipped', value: '' } }));
  assert.equal(c.reason, 'run-failed');
  const d = await answer(state({ test: { result: 'cancelled', value: '' } }));
  assert.equal(d.reason, 'interrupted');
});

test('push: a moved branch says the branch moved while I worked', async () => {
  const a = await answer(state({ push: { ...ok, status: 'refused', reason: 'moved' } }));
  assert.ok(a.text.includes("I didn't push anything: the branch moved while I worked."));
});

test('push: push-unknown uses the bare sentence', async () => {
  const a = await answer(state({ push: { ...ok, status: 'unknown', reason: 'push-unknown' } }));
  assert.equal(a.kind, 'failure');
  assert.ok(!a.text.includes("I didn't push anything"));
  assert.ok(a.text.includes("I can't tell whether the merge was pushed"));
});

test('success: marker first, the note, cleaned lines, and only conflicted files', async () => {
  const a = await answer(state());
  assert.equal(a.kind, 'success');
  assert.ok(a.text.startsWith(`${AUTOMATION_MARKER}\n`));
  assert.ok(a.text.includes(CHECKS_NOTE));
  assert.ok(a.text.includes('`f.txt`: kept both lines'));
  assert.ok(!a.text.includes('other.txt'));
  assert.ok(!a.text.includes('\u0007'));
  assert.ok(a.text.includes('aaaaaaa → ccccccc'));
});

test('success: a model line cannot carry a marker or exceed 300 characters', async () => {
  const how = `${AUTOMATION_MARKER}${'x'.repeat(400)}`;
  const a = await answer(state({ success: { ...RESULT, files: [{ path: 'f.txt', how }] } }));
  assert.equal(a.text.split(AUTOMATION_MARKER).length, 2);
  assert.ok(!a.text.includes('x'.repeat(301)));
});

test('an answered push writes nothing more', async () => {
  const a = await answer(state({ push: { ...ok, status: 'yes', answered: 'true' } }));
  assert.equal(a.kind, 'none');
});

test('a push that did not run yes without result data still says it pushed', async () => {
  const a = await answer(state({ success: null }));
  assert.equal(a.kind, 'success');
});

test('main: writes answer.md, and no file when the kind is none', async () => {
  const dir = join(root, 'main'); mkdirSync(dir, { recursive: true });
  const resultDir = join(dir, 'result'); mkdirSync(resultDir);
  writeFileSync(join(resultDir, 'result.json'), JSON.stringify(RESULT));
  const env = {
    FIX_DECIDE_RESULT: 'success', FIX_DECIDE_GO: 'true', FIX_DECIDE_ANSWER: 'none', FIX_DECIDE_REASON: '', FIX_DECIDE_BASE_REF: 'dev',
    FIX_RESOLVE_RESULT: 'success', FIX_RESOLVE_STATUS: 'yes', FIX_RESOLVE_REASON: '',
    FIX_TEST_RESULT: 'success', FIX_TEST_VALUE: 'passed',
    FIX_PUSH_RESULT: 'success', FIX_PUSH_STATUS: 'yes', FIX_PUSH_REASON: '', FIX_PUSH_ANSWERED: '',
    FIX_DECIDE_ATTEMPT: '1', GITHUB_RUN_ATTEMPT: '1', FIX_RULE_ON: 'true',
  };
  const out = join(dir, 'answer.md');
  assert.equal(await main(['--worca-app', APP, '--state-env', '--result', resultDir, '--out', out], { env }), 0);
  assert.ok(readFileSync(out, 'utf8').includes(CHECKS_NOTE));
  const none = join(dir, 'none.md');
  assert.equal(await main(['--worca-app', APP, '--state-env', '--out', none], { env: { ...env, FIX_PUSH_ANSWERED: 'true' } }), 0);
  assert.equal(existsSync(none), false);
});

test('main: a missing --worca-app is a usage error', async () => {
  assert.equal(await main(['--out', 'x'], { env: {} }), 2);
});
