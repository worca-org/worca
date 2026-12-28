import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import discardTests from '../scripts/discard-tests.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const { params } = JSON.parse(readFileSync(new URL('../scripts/discardTests.meta.json', import.meta.url), 'utf8'));
const root = tmpDir('discard-tests-');
after(() => rmSync(root, { recursive: true, force: true }));

test('Discard tests removes only what the run created, and what it removed can be brought back', async () => {
  const project = join(root, 'project');
  const pipelineDir = join(root, 'run');
  mkdirSync(project);
  mkdirSync(pipelineDir);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  };
  const commit = (files) => {
    for (const [path, content] of Object.entries(files)) write(path, content);
    git('add', '-A');
    git('commit', '-qm', 'files');
    return git('rev-parse', 'HEAD');
  };
  const picture = Buffer.from([0, 255, 1, 254, 2]);
  const cases = (...names) => names.map((name) => `test('${name}', () => { assert.ok(order('${name}').isDone); });\n`).join('');

  git('init', '-q', '-b', 'main');
  const checkpointRef = commit({ 'src/cart.js': 'one\n', 'test/cart.test.js': 'old test\n', 'test/moved.test.js': 'a long old test\nwith lines\nof its own\n', 'test/split.test.js': cases('pay', 'send', 'return', 'cancel') });
  git('checkout', '-q', '-b', 'other');
  commit({ 'test/other.test.js': 'from another branch\n' });
  git('checkout', '-q', '-b', 'run', checkpointRef);
  commit({ 'src/cart.js': 'two\n', 'test/committed.test.js': 'new test in a commit\n' });
  git('merge', '-q', '--no-commit', 'other');
  write('src/latest.js', 'product\n');
  write('app/tests/page.jsx', 'the page of a school\n');
  write('app/tests/list.test.jsx', cases('list'));
  write('app/commands/test_email.py', 'class Command:\n    def test_smtp(self):\n');
  write('test/split.test.js', cases('pay', 'send'));
  write('test/half.test.js', cases('return', 'cancel'));
  write('test/cart.test.js', 'old test\nchanged by the run\n');
  renameSync(join(project, 'test/moved.test.js'), join(project, 'test/renamed.test.js'));
  write('test/new.test.js', 'new test\r\nno line at the end');
  write('e2e/fixtures/a picture.png', picture);

  const { summary, outputs } = await discardTests({ params: { patterns: params[0].default }, ctx: { cwd: project, pipelineDir, checkpointRef } });

  const removed = ['app/tests/list.test.jsx', 'test/committed.test.js', 'test/new.test.js', 'e2e/fixtures/a picture.png'];
  const there = (paths) => paths.filter((path) => existsSync(join(project, path)));
  const stay = ['src/cart.js', 'src/latest.js', 'app/tests/page.jsx', 'app/commands/test_email.py', 'test/half.test.js', 'test/cart.test.js', 'test/renamed.test.js', 'test/other.test.js'];
  assert.equal(summary, '4 test files removed');
  assert.deepEqual(there(removed), []);
  assert.deepEqual(there(stay), stay);
  assert.equal(readFileSync(join(project, 'test/cart.test.js'), 'utf8'), 'old test\nchanged by the run\n');
  assert.ok(!existsSync(join(project, 'e2e')), 'a folder the run made goes when it is empty');
  assert.match(outputs.report.value, /test\/cart\.test\.js`: 1 more line/);

  git('add', '-A');
  git('commit', '-qm', 'the finished run');
  git('apply', join(pipelineDir, 'discarded/discarded-tests.patch'));
  assert.deepEqual(there(removed), removed);
  assert.equal(readFileSync(join(project, 'test/new.test.js'), 'utf8'), 'new test\r\nno line at the end');
  assert.deepEqual(readFileSync(join(project, 'e2e/fixtures/a picture.png')), picture);
});
