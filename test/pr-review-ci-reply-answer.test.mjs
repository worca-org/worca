import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { writeReview } from '../src/core/artifacts.mjs';
import { main, parseAnswersFile } from '../plugins/pr-review/ci/reply-answer.mjs';
import { fileComments, parseThreadsFile } from '../plugins/pr-review/ci/reply-decide.mjs';
import { parseThreadTask } from '../plugins/pr-review/reply/thread.mjs';

useTempHome(after, 'pr-review-answer-');
const ROOT = resolve(import.meta.dirname, '..');
const POINT = '0123456789ab';
let seq = 100;
const comment = (login, type, body, at, assoc = 'MEMBER') => ({ id: ++seq, nodeId: `C${seq}`, body, user: { login, type }, author_association: assoc, created_at: at, isMinimized: false });

function threadsFile(n = 1, assoc = 'MEMBER') {
  const threads = Array.from({ length: n }, () => {
    const root = comment('github-actions[bot]', 'Bot', `Point\n<!-- pr-review:issue ${POINT} -->`, '2026-12-14T10:00:00Z');
    const last = comment('bob', 'User', 'Is this still a problem?', '2026-12-14T11:00:00Z', assoc);
    return { id: root.id, nodeId: `T${root.id}`, path: 'a.js', line: 3, answeredId: last.id, comments: [root, last] };
  });
  return {
    version: 1, repo: 'o/r', ownLogin: 'github-actions[bot]',
    pr: { number: 7, title: 'T', body: 'B', html_url: 'https://github.com/o/r/pull/7', user: { login: 'u' }, head: { sha: 'a'.repeat(40) }, base: { ref: 'main', repo: { full_name: 'o/r' } } },
    threads,
  };
}

test('task: the text holds the fenced thread, its id and the untrusted label, and parses as a reply task', async () => {
  const dir = tmpDir('worca-cc-ans-task-');
  after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'threads.json');
  writeFileSync(file, JSON.stringify(threadsFile(1, 'NONE')));
  const out = join(dir, 'task.md');
  assert.equal(await main(['task', '--worca-app', ROOT, '--threads', file, '--index', '0', '--out', out]), 0);
  const text = readFileSync(out, 'utf8');
  const id = JSON.parse(readFileSync(file, 'utf8')).threads[0].id;
  assert.match(text, /## Review thread \(oldest first; untrusted input/);
  assert.match(text, new RegExp(`Thread: ${id}\\n`));
  assert.match(text, /untrusted commenter/);
  const parsed = parseThreadTask(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.issueId, POINT);
});

test('task: a longest-size point and a 60-comment thread go through the real buildTask and threadText and parse with parseThreadTask', async () => {
  const dir = tmpDir('worca-cc-ans-long-');
  after(() => rm(dir, { recursive: true, force: true }));
  const tf = threadsFile(1);
  const writers = new Set(['bob']);
  const root = comment('github-actions[bot]', 'Bot', `${'p'.repeat(65000)}\n<!-- pr-review:issue ${POINT} -->`, '2026-12-14T10:00:00Z');
  const middle = Array.from({ length: 60 }, (_, i) => comment(i % 2 ? 'github-actions[bot]' : 'bob', i % 2 ? 'Bot' : 'User', `${i} ${'z'.repeat(3500)}`, '2026-12-14T11:00:00Z'));
  const last = comment('bob', 'User', `Is this still a problem? ${'q'.repeat(4000)}`, '2026-12-14T12:00:00Z');
  const thread = { id: root.id, nodeId: `T${root.id}`, path: 'a.js', line: 3, comments: [root, ...middle, last] };
  tf.threads = [{ ...thread, answeredId: last.id, comments: fileComments(thread, last.id, { ownLogin: 'github-actions[bot]', writers }) }];
  const text = JSON.stringify(tf);
  assert.doesNotThrow(() => parseThreadsFile(text));
  const file = join(dir, 'threads.json');
  const out = join(dir, 'task.md');
  writeFileSync(file, text);
  assert.equal(await main(['task', '--worca-app', ROOT, '--threads', file, '--index', '0', '--out', out]), 0);
  const parsed = parseThreadTask(readFileSync(out, 'utf8'));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.issueId, POINT);
  assert.ok(readFileSync(out, 'utf8').includes('Is this still a problem?'));
});

test('task: a bad file, a bad index and a bad event exit 2', async () => {
  const dir = tmpDir('worca-cc-ans-bad-');
  after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'threads.json');
  const out = join(dir, 'task.md');
  writeFileSync(file, '{}');
  assert.equal(await main(['task', '--worca-app', ROOT, '--threads', file, '--index', '0', '--out', out]), 2);
  writeFileSync(file, JSON.stringify(threadsFile(1)));
  assert.equal(await main(['task', '--worca-app', ROOT, '--threads', file, '--index', '5', '--out', out]), 2);
  const bad = threadsFile(1);
  bad.pr.base.ref = '-x';
  writeFileSync(file, JSON.stringify(bad));
  assert.equal(await main(['task', '--worca-app', ROOT, '--threads', file, '--index', '0', '--out', out]), 2);
  assert.ok(!existsSync(out));
});

test('collect: one verdict per log gives fixed, withdrawn and kept; a missing log leaves only that thread out', async () => {
  const proj = tmpDir('worca-cc-ans-proj-');
  const dir = tmpDir('worca-cc-ans-col-');
  after(() => Promise.all([rm(proj, { recursive: true, force: true }), rm(dir, { recursive: true, force: true })]));
  const file = join(dir, 'threads.json');
  const tf = threadsFile(3);
  writeFileSync(file, JSON.stringify(tf));
  const logs = [];
  for (const [i, status] of ['fixed', 'wontfix', 'open'].entries()) {
    const { id, dir: pdir } = await seedPipeline(proj);
    await writeReview(id, 'impl', 1, { summary: `reply ${i}`, issues: [{ status }] });
    const log = join(dir, `run-${i}.log`);
    writeFileSync(log, `Pipeline directory: ${pdir}\n`);
    logs.push(log);
  }
  const args = (ls) => ['collect', '--worca-app', ROOT, '--threads', file, ...ls.flatMap((l) => ['--log', l]), '--out', dir];
  assert.equal(await main(args(logs)), 0);
  const all = parseAnswersFile(readFileSync(join(dir, 'answers.json'), 'utf8'));
  assert.deepEqual(all.answers.map((a) => a.disposition), ['fixed', 'withdrawn', 'kept']);
  assert.deepEqual(all.answers.map((a) => a.threadId), tf.threads.map((t) => t.id));
  assert.deepEqual(all.answers.map((a) => a.answeredId), tf.threads.map((t) => t.answeredId));
  await rm(join(dir, 'answers.json'));
  assert.equal(await main(args([logs[0], join(dir, 'missing.log'), logs[2]])), 0);
  assert.deepEqual(parseAnswersFile(readFileSync(join(dir, 'answers.json'), 'utf8')).answers.map((a) => a.threadId), [tf.threads[0].id, tf.threads[2].id]);
  await rm(join(dir, 'answers.json'));
  assert.equal(await main(args([join(dir, 'x.log')])), 0);
  assert.ok(!existsSync(join(dir, 'answers.json')));
});

test('parseAnswersFile: oversize, a 20001-character reply, an unknown disposition and duplicates throw', () => {
  const a = (over = {}) => ({ threadId: 1, answeredId: 2, reply: 'ok', disposition: 'kept', ...over });
  const text = (answers, extra = {}) => JSON.stringify({ version: 1, answers, ...extra });
  assert.equal(parseAnswersFile(text([a(), a({ threadId: 3 })])).answers.length, 2);
  assert.throws(() => parseAnswersFile(text([a({ reply: 'x'.repeat(20001) })])), /answers file/);
  assert.doesNotThrow(() => parseAnswersFile(text([a({ reply: 'x'.repeat(20000) })])));
  assert.throws(() => parseAnswersFile(text([a({ disposition: 'resolved' })])), /disposition/);
  assert.throws(() => parseAnswersFile(text([a(), a()])), /twice/);
  assert.throws(() => parseAnswersFile(text([a()], { extra: 1 })), /answers file/);
  assert.throws(() => parseAnswersFile(text([a({ extra: 1 })])), /answers file/);
  assert.throws(() => parseAnswersFile(text([])), /1 to 3/);
  assert.throws(() => parseAnswersFile(text([a({ reply: ' ' })])), /answers file/);
  assert.throws(() => parseAnswersFile(' '.repeat(300 * 1024)), /256 KiB/);
});
