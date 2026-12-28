import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, posterSlugs, earlierDecision } from '../plugins/pr-review/ci/post-check.mjs';

const SHA = 'a'.repeat(40);
const run = (id, conclusion, at, slug = 'my-reviewer', extra = {}) => ({ id, name: 'PR review', status: 'completed', conclusion, completed_at: at, app: { slug }, ...extra });
const page = (runs, total = runs.length) => JSON.stringify({ total_count: total, check_runs: runs });

async function neutral({ earlier, args = [] }) {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pcn-'));
  const summaryFile = join(dir, 'summary.md');
  writeFileSync(summaryFile, '');
  process.env.GITHUB_STEP_SUMMARY = summaryFile;
  const calls = [];
  const spawn = (cmd, a) => {
    calls.push({ cmd, args: a });
    return /\/commits\//.test(a[1]) ? earlier : { status: 0, stdout: '', stderr: '' };
  };
  const out = []; const err = [];
  const o = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  let code;
  try {
    code = await main(['--neutral', 'true', '--head', SHA, '--repo', 'o/r', '--login', 'my-reviewer[bot]', '--summary', 'S', ...(args.length ? args : ['--title', 'T'])], { spawn });
  } finally { process.stdout.write = o; process.stderr.write = e; delete process.env.GITHUB_STEP_SUMMARY; }
  return { code, calls, posts: calls.filter((c) => c.args.includes('POST')), out: out.join(''), err: err.join(''), summary: readFileSync(summaryFile, 'utf8') };
}

test('posterSlugs strips [bot] and always adds github-actions', () => {
  assert.deepEqual(posterSlugs('My-Reviewer[bot]'), ['my-reviewer', 'github-actions']);
  assert.deepEqual(posterSlugs(undefined), ['github-actions']);
  assert.deepEqual(posterSlugs('github-actions[bot]'), ['github-actions']);
});

test('earlierDecision picks the newest by completed_at and skips neutral, unfinished and other-app runs', () => {
  const runs = [
    run(1, 'success', '2026-01-01T00:00:00Z'),
    run(2, 'failure', '2026-01-02T00:00:00Z'),
    run(3, 'neutral', '2026-01-03T00:00:00Z'),
    run(4, null, '2026-01-04T00:00:00Z', 'my-reviewer', { status: 'in_progress' }),
    run(5, 'success', '2026-01-05T00:00:00Z', 'other-app'),
  ];
  assert.deepEqual(earlierDecision(page(runs), ['my-reviewer']), { ok: true, conclusion: 'failure' });
  assert.deepEqual(earlierDecision(page([]), ['my-reviewer']), { ok: true, conclusion: null });
});

test('earlierDecision: a short page and bad JSON are errors', () => {
  assert.match(earlierDecision(page([run(1, 'success', 'x')], 101), []).error, /more than one page/);
  assert.equal(earlierDecision('nope', []).ok, false);
  assert.equal(earlierDecision('{"check_runs":1}', []).ok, false);
});

test('a failed earlier check keeps: no POST, exit 0, log and summary say the earlier result stays', async () => {
  const r = await neutral({ earlier: { status: 0, stdout: page([run(1, 'failure', '2026-01-02T00:00:00Z')]) } });
  assert.equal(r.code, 0);
  assert.equal(r.posts.length, 0);
  assert.match(r.out, /The earlier result stays/);
  assert.match(r.summary, /The earlier result stays/);
});

test('an unreadable earlier check: no POST, exit 1, reason in log and summary', async () => {
  const r = await neutral({ earlier: { status: 1, stdout: '' } });
  assert.equal(r.code, 1);
  assert.equal(r.posts.length, 0);
  assert.match(r.err, /could not be read/);
  assert.match(r.summary, /could not be read/);
});

test('a success earlier check, or none, publishes neutral', async () => {
  const a = await neutral({ earlier: { status: 0, stdout: page([run(1, 'success', '2026-01-02T00:00:00Z')]) } });
  assert.equal(a.posts.length, 1);
  const b = await neutral({ earlier: { status: 0, stdout: page([]) } });
  assert.equal(b.code, 0);
  assert.equal(b.posts.length, 1);
});

test('a failure from another app does not count', async () => {
  const r = await neutral({ earlier: { status: 0, stdout: page([run(1, 'failure', '2026-01-02T00:00:00Z', 'other-app')]) } });
  assert.equal(r.posts.length, 1);
});

test('the budget-held neutral is guarded too', async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pcb-'));
  const calls = [];
  const spawn = (cmd, a) => { calls.push(a); return /\/commits\//.test(a[1]) ? { status: 0, stdout: page([run(1, 'failure', 'x')]) } : { status: 0, stdout: '' }; };
  const budget = JSON.stringify({ held: true, reason: 'cost', spent: 1, limit: 1 });
  const o = process.stdout.write; process.stdout.write = () => true;
  try { await main(['--result', dir, '--pr', 'https://github.com/o/r/pull/7', '--head', SHA, '--repo', 'o/r', '--fork', 'false', '--budget', budget, '--login', 'my-reviewer[bot]'], { spawn }); } finally { process.stdout.write = o; }
  if (calls.length) assert.ok(calls.every((a) => !a.includes('POST')));
});

test('--neutral mode refuses without a title', async () => {
  const r = await neutral({ earlier: { status: 0, stdout: page([]) }, args: ['--title', ''] });
  assert.equal(r.code, 2);
});
