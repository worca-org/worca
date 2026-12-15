// test/git-info.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  parseShortstat, normalizeMergeable, diffShortstat, branchExists,
  findPrForBranch, lookupPrForBranch, commitsAhead, readPrBody, editPrBody, withRefSnapshot, _testing as gitInfo,
} from '../src/core/git-info.mjs';
import { checkRows } from './helpers/rows.mjs';

test('pure parsers: parseShortstat shapes and normalizeMergeable states', async () => {
  await checkRows([
    { name: 'parseShortstat handles all four shortstat shapes', run: () => {
      assert.deepEqual(parseShortstat(' 2 files changed, 44 insertions(+), 25 deletions(-)'), { added: 44, removed: 25 });
      assert.deepEqual(parseShortstat(' 1 file changed, 5 insertions(+)'), { added: 5, removed: 0 });
      assert.deepEqual(parseShortstat(' 1 file changed, 3 deletions(-)'), { added: 0, removed: 3 });
      assert.deepEqual(parseShortstat(''), { added: 0, removed: 0 });
    } },
    { name: 'normalizeMergeable maps gh + mergeStateStatus values to 3 states', run: () => {
      assert.equal(normalizeMergeable('MERGEABLE'), 'MERGEABLE');
      assert.equal(normalizeMergeable('CLEAN'), 'MERGEABLE');
      assert.equal(normalizeMergeable('CONFLICTING'), 'CONFLICTING');
      assert.equal(normalizeMergeable('DIRTY'), 'CONFLICTING');
      assert.equal(normalizeMergeable(''), 'UNKNOWN');
      assert.equal(normalizeMergeable('anything-else'), 'UNKNOWN');
    } },
  ]);
});

test('branchExists + diffShortstat against a real throwaway repo', async () => {
  const dir = tmpDir('gi-');
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  await writeFile(join(dir, 'a.txt'), 'one\n'); g(['add', '-A']); g(['commit', '-qm', 'init']);
  g(['checkout', '-q', '-b', 'feature/x']);
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n'); g(['add', '-A']); g(['commit', '-qm', 'add line']);

  assert.equal(await branchExists(dir, 'feature/x'), true);
  assert.equal(await branchExists(dir, 'no-such-branch'), false);
  assert.equal(await branchExists('/path/does/not/exist', 'feature/x'), false);

  const d = await diffShortstat(dir, 'main', 'feature/x');
  assert.equal(d.added, 1);
  assert.equal(d.removed, 0);
  await rm(dir, { recursive: true, force: true });
});

test('findPrForBranch branch search: argv, normalization, OPEN > MERGED > CLOSED, null on no match/failure/bad JSON/missing args', async () => {
  await checkRows([
    { name: 'findPrForBranch returns a single MERGED PR, normalized, queried by head', run: async () => {
      const seen = [];
      gitInfo.setRunner((cmd, args) => {
        seen.push([cmd, ...args]);
        return Promise.resolve({
          ok: true,
          stdout: JSON.stringify([{ number: 9, state: 'MERGED', url: 'https://gh/x/pull/9', isDraft: false, mergeable: 'UNKNOWN' }]),
          stderr: '', code: 0,
        });
      });
      const pr = await findPrForBranch({ projectDir: '/repo', head: 'worca-cc/feat-1' });
      assert.deepEqual(pr, { state: 'MERGED', url: 'https://gh/x/pull/9', number: 9, isDraft: false, mergeable: 'UNKNOWN' });
      // Queries by head, includes merged/closed, scans up to 30 matches; the same call reads
      // whether each PR is a draft and merges cleanly (the Runs list's PR glyph).
      assert.deepEqual(seen.filter((c) => c[0] === 'gh'), [[
        'gh', 'pr', 'list', '--head', 'worca-cc/feat-1',
        '--state', 'all', '--json', 'number,state,url,isDraft,mergeable', '--limit', '30',
      ]]);
      gitInfo.reset();
    } },
    { name: 'findPrForBranch reports a draft and a conflicting PR, normalized, from the same call', run: async () => {
      let rows = [];
      gitInfo.setRunner(() => Promise.resolve({ ok: true, stdout: JSON.stringify(rows), stderr: '', code: 0 }));
      rows = [{ number: 4, state: 'OPEN', url: 'https://gh/x/pull/4', isDraft: true, mergeable: 'CONFLICTING' }];
      assert.deepEqual(await findPrForBranch({ projectDir: '/r', head: 'b' }),
        { state: 'OPEN', url: 'https://gh/x/pull/4', number: 4, isDraft: true, mergeable: 'CONFLICTING' });
      rows = [{ number: 5, state: 'OPEN', url: 'https://gh/x/pull/5', isDraft: false, mergeable: 'MERGEABLE' }];
      assert.deepEqual(await findPrForBranch({ projectDir: '/r', head: 'b' }),
        { state: 'OPEN', url: 'https://gh/x/pull/5', number: 5, isDraft: false, mergeable: 'MERGEABLE' });
      // An older gh (or a stub) that answers without the fields: not a draft, mergeability unknown.
      rows = [{ number: 6, state: 'OPEN', url: 'https://gh/x/pull/6' }];
      assert.deepEqual(await findPrForBranch({ projectDir: '/r', head: 'b' }),
        { state: 'OPEN', url: 'https://gh/x/pull/6', number: 6, isDraft: false, mergeable: 'UNKNOWN' });
      gitInfo.reset();
    } },
    { name: 'findPrForBranch normalizes lowercase state to uppercase', run: async () => {
      gitInfo.setRunner(() => Promise.resolve({
        ok: true, stdout: JSON.stringify([{ number: 2, state: 'open', url: 'u' }]), stderr: '', code: 0,
      }));
      assert.equal((await findPrForBranch({ projectDir: '/r', head: 'b' })).state, 'OPEN');
      gitInfo.reset();
    } },
    { name: 'findPrForBranch prefers OPEN, then MERGED, over a newer CLOSED PR', run: async () => {
      // A newer CLOSED PR must NOT mask an older MERGED one (requirement is "open or merged").
      gitInfo.setRunner(() => Promise.resolve({
        ok: true,
        stdout: JSON.stringify([
          { number: 30, state: 'CLOSED', url: 'https://gh/x/pull/30' }, // newest
          { number: 12, state: 'MERGED', url: 'https://gh/x/pull/12' },
        ]),
        stderr: '', code: 0,
      }));
      assert.deepEqual(await findPrForBranch({ projectDir: '/r', head: 'b' }),
        { state: 'MERGED', url: 'https://gh/x/pull/12', number: 12, isDraft: false, mergeable: 'UNKNOWN' });
      assert.equal((await findPrForBranch({ projectDir: '/r', head: 'b', includeClosed: true })).state, 'MERGED',
        'a closed PR is only ever the last resort');

      gitInfo.setRunner(() => Promise.resolve({
        ok: true,
        stdout: JSON.stringify([
          { number: 13, state: 'MERGED', url: 'https://gh/x/pull/13' },
          { number: 14, state: 'OPEN', url: 'https://gh/x/pull/14' },
        ]),
        stderr: '', code: 0,
      }));
      assert.equal((await findPrForBranch({ projectDir: '/r', head: 'b' })).state, 'OPEN');
      gitInfo.reset();
    } },
    { name: 'findPrForBranch ignores closed-only PRs (returns null)', run: async () => {
      // Only a closed/declined PR exists -> "no active PR" -> the button should re-appear.
      gitInfo.setRunner(() => Promise.resolve({
        ok: true,
        stdout: JSON.stringify([{ number: 1, state: 'CLOSED', url: 'https://gh/x/pull/1' }]),
        stderr: '', code: 0,
      }));
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null);
      gitInfo.reset();
    } },
    { name: 'findPrForBranch includeClosed: the newest closed PR when no open or merged one exists', run: async () => {
      // The Runs list draws a PR dropped without merging; every other caller keeps null.
      gitInfo.setRunner(() => Promise.resolve({
        ok: true,
        stdout: JSON.stringify([
          { number: 3, state: 'CLOSED', url: 'https://gh/x/pull/3', isDraft: true },   // newest
          { number: 1, state: 'CLOSED', url: 'https://gh/x/pull/1' },
        ]),
        stderr: '', code: 0,
      }));
      assert.deepEqual(await findPrForBranch({ projectDir: '/r', head: 'b', includeClosed: true }),
        { state: 'CLOSED', url: 'https://gh/x/pull/3', number: 3, isDraft: true, mergeable: 'UNKNOWN' });
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null, 'off by default');
      gitInfo.setRunner(() => Promise.resolve({ ok: false, stdout: '', stderr: 'no remote', code: 1 }));
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b', includeClosed: true }), null, 'a failed search finds nothing');
      gitInfo.reset();
    } },
    { name: 'findPrForBranch returns null on no match, gh failure, bad JSON, or missing args', run: async () => {
      gitInfo.setRunner(() => Promise.resolve({ ok: true, stdout: '[]', stderr: '', code: 0 }));
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null);

      gitInfo.setRunner(() => Promise.resolve({ ok: false, stdout: '', stderr: 'no remote', code: 1 }));
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null);

      gitInfo.setRunner(() => Promise.resolve({ ok: true, stdout: 'not json', stderr: '', code: 0 }));
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null);

      // Empty stdout is treated as "[]" (no PR), not an error.
      gitInfo.setRunner(() => Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 }));
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null);

      assert.equal(await findPrForBranch({ projectDir: '', head: 'b' }), null);
      assert.equal(await findPrForBranch({ projectDir: '/r', head: '' }), null);
      gitInfo.reset();
    } },
  ]);
});

test('lookupPrForBranch tells a failed lookup apart from no PR', async () => {
  const PR_FIELDS = 'number,state,url,isDraft,mergeable';
  const quota = { ok: false, stdout: '', stderr: 'GraphQL: API rate limit exceeded', code: 1 };
  const ok = (v) => ({ ok: true, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '', code: 0 });
  const merged = { number: 12, state: 'MERGED', url: 'https://gh/x/pull/12', isDraft: false, mergeable: 'UNKNOWN' };
  const prUrl = 'https://github.com/o/r/pull/7';
  // Stub by call: the PR-URL view, the verdict view (other --json fields) and the branch list.
  const stub = ({ view, verdict, list }) => gitInfo.setRunner((cmd, args) => {
    if (args[1] === 'list') return Promise.resolve(list);
    if (args[1] === 'view' && args.includes(PR_FIELDS)) return Promise.resolve(view);
    return Promise.resolve(verdict);
  });
  await checkRows([
    { name: 'a quota-exhausted list is a failure, not "no PR"', run: async () => {
      stub({ list: quota });
      assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: 'b' }), { ok: false, reason: 'gh-failed' });
      gitInfo.reset();
    } },
    { name: 'unparseable list output is a failure', run: async () => {
      stub({ list: ok('not json') });
      assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: 'b' }), { ok: false, reason: 'gh-bad-output' });
      gitInfo.reset();
    } },
    { name: 'an empty list is a genuine no PR', run: async () => {
      stub({ list: ok([]) });
      assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: 'b' }), { ok: true, pr: null });
      gitInfo.reset();
    } },
    { name: 'a MERGED PR in the list is found', run: async () => {
      stub({ list: ok([merged]) });
      assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: 'b' }),
        { ok: true, pr: { state: 'MERGED', url: 'https://gh/x/pull/12', number: 12, isDraft: false, mergeable: 'UNKNOWN' } });
      gitInfo.reset();
    } },
    { name: 'a failed view of the recorded PR with an empty list is a failure', run: async () => {
      stub({ view: quota, list: ok([]) });
      assert.equal((await lookupPrForBranch({ projectDir: '/r', head: 'b', prUrl, includeClosed: true })).ok, false);
      gitInfo.reset();
    } },
    { name: 'a failed view of the recorded PR still finds a MERGED PR in the list', run: async () => {
      stub({ view: quota, list: ok([merged]) });
      const r = await lookupPrForBranch({ projectDir: '/r', head: 'b', prUrl });
      assert.equal(r.ok, true);
      assert.equal(r.pr.state, 'MERGED');
      gitInfo.reset();
    } },
    { name: 'a CLOSED recorded PR with a failed list is a failure, even with includeClosed', run: async () => {
      stub({ view: ok({ number: 7, state: 'CLOSED', url: prUrl }), list: quota });
      assert.equal((await lookupPrForBranch({ projectDir: '/r', head: 'b', prUrl, includeClosed: true })).ok, false);
      gitInfo.reset();
    } },
    { name: 'an OPEN PR whose verdict view fails still comes back, without a verdict', run: async () => {
      stub({ list: ok([{ ...merged, state: 'OPEN' }]), verdict: quota });
      const r = await lookupPrForBranch({ projectDir: '/r', head: 'b', withVerdict: true });
      assert.equal(r.ok, true);
      assert.equal(r.pr.state, 'OPEN');
      assert.equal(r.pr.verdict ?? null, null);
      gitInfo.reset();
    } },
    { name: 'findPrForBranch keeps null on a failed lookup for every other caller', run: async () => {
      stub({ list: quota });
      assert.equal(await findPrForBranch({ projectDir: '/r', head: 'b' }), null);
      gitInfo.reset();
    } },
  ]);
});

test('commitsAhead counts source..feature; null on failure', async () => {
  const seen = [];
  gitInfo.setRunner((cmd, args, opts) => { seen.push([cmd, ...args, opts.cwd]);
    return Promise.resolve({ ok: true, stdout: '3\n', stderr: '', code: 0 }); });
  assert.equal(await commitsAhead('/r/api', 'main', 'f-api'), 3);
  assert.deepEqual(seen[0], ['git', 'rev-list', '--count', 'main..f-api', '/r/api']);
  gitInfo.setRunner(() => Promise.resolve({ ok: false, stdout: '', stderr: 'bad rev', code: 128 }));
  assert.equal(await commitsAhead('/r/api', 'main', 'f-api'), null);
  assert.equal(await commitsAhead(null, 'main', 'f'), null);
  gitInfo.reset();
});

test('commitsAhead in a ref snapshot: remembered per commit ids, asked again once a tip moves, 0 for equal tips', async () => {
  const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
  let tip = B; const revs = [];
  gitInfo.setRunner((cmd, args) => {
    if (args[0] === 'for-each-ref') return Promise.resolve({ ok: true, stdout: `refs/heads/main ${A}\nrefs/heads/f ${tip}\nrefs/heads/same ${A}\n`, stderr: '', code: 0 });
    revs.push(args.at(-1));
    return Promise.resolve({ ok: true, stdout: '2\n', stderr: '', code: 0 });
  });
  // three refreshes, each its own scope (one request each): git counts once
  for (let i = 0; i < 3; i += 1) assert.equal(await withRefSnapshot(() => commitsAhead('/r', 'main', 'f')), 2);
  assert.deepEqual(revs, ['main..f']);
  tip = C;                                                    // a commit on the branch: a new id, so git is asked again
  assert.equal(await withRefSnapshot(() => commitsAhead('/r', 'main', 'f')), 2);
  assert.equal(revs.length, 2);
  assert.equal(await withRefSnapshot(() => commitsAhead('/r', 'main', 'same')), 0, 'equal tips are 0 without rev-list');
  assert.equal(revs.length, 2);
  await commitsAhead('/r', 'main', 'f');                     // outside a scope every call asks git
  assert.equal(revs.length, 3);
  gitInfo.reset();
});

test('readPrBody / editPrBody use gh pr view --json body / gh pr edit --body', async () => {
  const seen = [];
  gitInfo.setRunner((cmd, args) => { seen.push([cmd, ...args]);
    if (args[1] === 'view') return Promise.resolve({ ok: true, stdout: 'hello\n', stderr: '', code: 0 });
    return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 }); });
  assert.deepEqual(await readPrBody({ prUrl: 'https://github.com/o/r/pull/1' }), { ok: true, body: 'hello' });
  assert.deepEqual(await editPrBody({ prUrl: 'https://github.com/o/r/pull/1', body: 'new' }), { ok: true });
  assert.deepEqual(seen, [
    ['gh', 'pr', 'view', 'https://github.com/o/r/pull/1', '--json', 'body', '-q', '.body'],
    ['gh', 'pr', 'edit', 'https://github.com/o/r/pull/1', '--body', 'new'],
  ]);
  gitInfo.setRunner(() => Promise.resolve({ ok: false, stdout: '', stderr: 'HTTP 404', code: 1 }));
  assert.deepEqual(await editPrBody({ prUrl: 'https://github.com/o/r/pull/1', body: 'x' }), { ok: false, error: 'HTTP 404' });
  gitInfo.reset();
});

// ── commitFilesSince (Requirements A7: files changed since a brief's commit) ──────────────
import { commitFilesSince } from '../src/core/git-info.mjs';
import { mkdtempSync as mkTmp, rmSync as rmTmp, writeFileSync as wf } from 'node:fs';
import { tmpDir } from './helpers/tmp.mjs';

test('commitFilesSince parses the log through the runner; bad input → null without a call; failure/timeout → null', async () => {
  const calls = [];
  gitInfo.setRunner((cmd, args, o) => { calls.push({ cmd, args, o });
    return Promise.resolve({ ok: true, stdout: '\x1e' + 'a'.repeat(40) + '\n\nsrc/a.js\nsrc/b.js\n\x1e' + 'b'.repeat(40) + '\n\nREADME.md\n', stderr: '', code: 0 }); });
  const r = await commitFilesSince('/r', 'abc1234', 'main', { max: 5, timeout: 1234 });
  assert.deepEqual(r, { commits: [{ sha: 'a'.repeat(40), files: ['src/a.js', 'src/b.js'] }, { sha: 'b'.repeat(40), files: ['README.md'] }] });
  assert.equal(calls[0].cmd, 'git');
  assert.deepEqual(calls[0].args, ['-c', 'core.quotePath=false', 'log', '--format=%x1e%H', '--name-only', '--no-renames', '-n', '5', 'abc1234..main', '--']);
  assert.equal(calls[0].o.timeout, 1234);
  assert.equal(calls[0].o.cwd, '/r');
  const n = calls.length;
  assert.equal(await commitFilesSince('/r', '--oops', 'main'), null);
  assert.equal(await commitFilesSince('/r', 'zzzzzzz', 'main'), null);
  assert.equal(await commitFilesSince('/r', 'abc1234', '-x'), null);
  assert.equal(await commitFilesSince('', 'abc1234', 'main'), null);
  assert.equal(calls.length, n, 'no git call for invalid input');
  gitInfo.setRunner(() => Promise.resolve({ ok: false, stdout: '', stderr: 'git timed out after 10 ms', code: -1 }));
  assert.equal(await commitFilesSince('/r', 'abc1234', 'main'), null);
  gitInfo.reset();
});

test('commitFilesSince on a real repository: commits since a sha with their files; a merge commit lists none', async () => {
  const dir = mkTmp(join(tmpdir(), 'worca-cfs-'));
  try {
    const g = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false');
    g('commit', '-q', '--allow-empty', '-m', 'base');
    const base = g('rev-parse', 'HEAD');
    wf(join(dir, 'a.txt'), 'a\n'); g('add', '-A'); g('commit', '-q', '-m', 'a');
    g('checkout', '-q', '-b', 'side'); wf(join(dir, 'b.txt'), 'b\n'); g('add', '-A'); g('commit', '-q', '-m', 'b');
    g('checkout', '-q', 'main'); wf(join(dir, 'c.txt'), 'c\n'); g('add', '-A'); g('commit', '-q', '-m', 'c');
    g('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    const r = await commitFilesSince(dir, base, 'main');
    assert.equal(r.commits.length, 4);
    const all = r.commits.flatMap((c) => c.files).sort();
    assert.deepEqual(all, ['a.txt', 'b.txt', 'c.txt']);
    assert.deepEqual(r.commits[0].files, [], 'the merge commit (newest) lists no files');
    assert.deepEqual(await commitFilesSince(dir, g('rev-parse', 'HEAD'), 'main'), { commits: [] });
    assert.equal(await commitFilesSince(dir, 'deadbeef', 'main'), null, 'unknown sha → git fails → null');
  } finally { rmTmp(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('commitsAhead forwards an additive timeout to the runner (none by default)', async () => {
  const seen = [];
  gitInfo.setRunner((cmd, args, o) => { seen.push(o); return Promise.resolve({ ok: true, stdout: '2\n', stderr: '', code: 0 }); });
  assert.equal(await commitsAhead('/r', 'abc1234', 'main', { timeout: 1234 }), 2);
  assert.equal(await commitsAhead('/r', 'abc1234', 'main'), 2);
  gitInfo.reset();
  assert.equal(seen[0].timeout, 1234);
  assert.ok(!seen[1].timeout, 'no timeout unless asked');
});

// ── A run's PR follows its branch's upstream ──────────────────────────────────────────────────────────────────────
import { branchUpstream, publishedHead, branchPushedTo } from '../src/core/git-info.mjs';

const RUN = 'worca-cc/default-harness-a846b7d5';
const OWNER_URL = 'https://github.com/me/repo.git';
const okOut = (stdout) => Promise.resolve({ ok: true, stdout, stderr: '', code: 0 });
/** A scripted checkout: `upstream` is what for-each-ref prints for the branch, `remoteHead` the remote's default branch. */
function upstreamRunner({ upstream = '', remoteHead = null, list = [], gitFails = false, remoteUrl = OWNER_URL } = {}) {
  const seen = [];
  gitInfo.setRunner((cmd, args) => {
    seen.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === 'for-each-ref') return gitFails ? Promise.resolve({ ok: false, stdout: '', stderr: 'fatal', code: 128 }) : okOut(upstream);
    if (cmd === 'git' && args[0] === 'symbolic-ref') return remoteHead ? okOut(`${remoteHead}\n`) : Promise.resolve({ ok: false, stdout: '', stderr: '', code: 1 });
    if (cmd === 'git' && args[0] === 'remote') return okOut(`origin\t${remoteUrl} (fetch)\norigin\t${remoteUrl} (push)\n`);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return okOut(JSON.stringify(list));
    return okOut('');
  });
  return seen;
}
const listCalls = (seen) => seen.filter((c) => c[0] === 'gh' && c[2] === 'list');
const headOf = (call) => call[call.indexOf('--head') + 1];
const up = (remote, ref) => `${remote}\0refs/heads/${ref}\n`;

test('a run\'s PR is searched by its upstream\'s branch name; an untrusted or missing upstream keeps the run branch', async () => {
  await checkRows([
    { name: 'an upstream with another name: that name is searched, never the run branch', run: async () => {
      const seen = upstreamRunner({ upstream: up('origin', 'feat/harness-control') });
      await lookupPrForBranch({ projectDir: '/r', head: RUN });
      const lists = listCalls(seen);
      assert.equal(lists.length, 1);
      assert.equal(headOf(lists[0]), 'feat/harness-control');
      assert.ok(!seen.some((c) => c.includes(RUN) && c[0] === 'gh'), 'the run branch is never searched');
      gitInfo.reset();
    } },
    { name: 'no upstream: the run branch, as today', run: async () => {
      const seen = upstreamRunner({ upstream: '\0\n' });
      await lookupPrForBranch({ projectDir: '/r', head: RUN });
      assert.equal(headOf(listCalls(seen)[0]), RUN);
      assert.ok(!listCalls(seen)[0].join(' ').includes('headRepositoryOwner'), 'nothing to filter without a remote');
      gitInfo.reset();
    } },
    { name: 'dev, main, master, the remote\'s default branch and the run\'s base are not trusted', run: async () => {
      for (const [ref, extra] of [['dev', {}], ['main', {}], ['master', {}], ['trunk', { remoteHead: 'origin/trunk' }], ['release', { base: 'release' }]]) {
        const seen = upstreamRunner({ upstream: up('origin', ref), remoteHead: extra.remoteHead });
        await lookupPrForBranch({ projectDir: '/r', head: RUN, base: extra.base });
        assert.equal(headOf(listCalls(seen)[0]), RUN, ref);
        gitInfo.reset();
      }
    } },
    { name: 'a local upstream (branch -u main) is not trusted', run: async () => {
      for (const out of ['.\0refs/heads/main\n', '\0\n', '.\0refs/heads/feat/other\n']) {
        const seen = upstreamRunner({ upstream: out });
        await lookupPrForBranch({ projectDir: '/r', head: RUN });
        assert.equal(headOf(listCalls(seen)[0]), RUN, JSON.stringify(out));
        gitInfo.reset();
      }
    } },
    { name: 'git failing on the upstream read: the run branch, no throw', run: async () => {
      const seen = upstreamRunner({ gitFails: true });
      assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: RUN }), { ok: true, pr: null });
      assert.equal(headOf(listCalls(seen)[0]), RUN);
      assert.equal(await branchUpstream('/r', RUN), null);
      assert.deepEqual(await publishedHead('/r', RUN), { name: RUN, remote: null });
      gitInfo.reset();
    } },
    { name: 'publishedHead is the one place the rule lives', run: async () => {
      upstreamRunner({ upstream: up('fork', 'feat/x') });
      assert.deepEqual(await branchUpstream('/r', RUN), { remote: 'fork', name: 'feat/x' });
      assert.deepEqual(await publishedHead('/r', RUN), { name: 'feat/x', remote: 'fork' });
      assert.deepEqual(await publishedHead('/r', RUN, { base: 'feat/x' }), { name: RUN, remote: null });
      gitInfo.reset();
    } },
    { name: 'a recorded pr_url still comes first: the view answers and no branch is searched', run: async () => {
      const url = 'https://github.com/me/repo/pull/7';
      const seen = [];
      gitInfo.setRunner((cmd, args) => {
        seen.push([cmd, ...args]);
        if (cmd === 'git' && args[0] === 'for-each-ref') return okOut(up('origin', 'feat/harness-control'));
        if (cmd === 'gh' && args[1] === 'view') return okOut(JSON.stringify({ number: 7, state: 'OPEN', url }));
        return okOut('');
      });
      const r = await lookupPrForBranch({ projectDir: '/r', head: RUN, prUrl: url });
      assert.equal(r.pr.url, url);
      assert.equal(listCalls(seen).length, 0);
      gitInfo.reset();
    } },
  ]);
});

test('the gh search keeps only PRs whose head repository belongs to the upstream remote\'s owner', async () => {
  const mine = { number: 1, state: 'OPEN', url: 'https://github.com/me/repo/pull/1', headRepositoryOwner: { login: 'Me' } };
  const theirs = { number: 2, state: 'OPEN', url: 'https://github.com/me/repo/pull/2', headRepositoryOwner: { login: 'someone-else' } };
  const seen = upstreamRunner({ upstream: up('origin', 'feat/x'), list: [theirs, mine] });
  const r = await lookupPrForBranch({ projectDir: '/r', head: RUN });
  assert.equal(r.pr.number, 1, 'the fork\'s same-named branch is skipped');
  assert.ok(listCalls(seen)[0].includes('number,state,url,isDraft,mergeable,headRepositoryOwner'));
  upstreamRunner({ upstream: up('origin', 'feat/x'), list: [theirs] });
  assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: RUN }), { ok: true, pr: null });
  // No remote: nothing is filtered (today).
  upstreamRunner({ upstream: '\0\n', list: [theirs] });
  assert.equal((await lookupPrForBranch({ projectDir: '/r', head: RUN })).pr.number, 2);
  // A same-named upstream (what Worca's own push sets) is not owner-filtered: a renamed owner behind a remote redirect still finds it.
  const seenSame = upstreamRunner({ upstream: up('origin', RUN), list: [theirs] });
  assert.equal((await lookupPrForBranch({ projectDir: '/r', head: RUN })).pr.number, 2);
  assert.ok(!listCalls(seenSame)[0].includes('headRepositoryOwner'));
  gitInfo.reset();
});

test('branchUpstream reads real git: another name, same name, none, a local upstream, the remote\'s default branch', async () => {
  const dir = tmpDir('gi-up-');
  const remote = tmpDir('gi-up-remote-');
  const g = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: remote });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false');
  g('commit', '-q', '--allow-empty', '-m', 'base');
  g('remote', 'add', 'origin', remote);
  g('push', '-q', 'origin', 'main');
  g('checkout', '-q', '-b', 'worca-cc/run-1');
  assert.equal(await branchUpstream(dir, 'worca-cc/run-1'), null, 'no upstream');
  g('push', '-q', 'origin', 'HEAD:feat/harness-control');
  g('branch', '--set-upstream-to=origin/feat/harness-control');
  assert.deepEqual(await branchUpstream(dir, 'worca-cc/run-1'), { remote: 'origin', name: 'feat/harness-control' });
  assert.deepEqual(await publishedHead(dir, 'worca-cc/run-1'), { name: 'feat/harness-control', remote: 'origin' });
  g('push', '-q', '-u', 'origin', 'worca-cc/run-1');
  assert.deepEqual(await branchUpstream(dir, 'worca-cc/run-1'), { remote: 'origin', name: 'worca-cc/run-1' });
  g('branch', '--set-upstream-to=origin/main');
  assert.equal(await branchUpstream(dir, 'worca-cc/run-1'), null, 'main is never trusted');
  g('branch', '--set-upstream-to=main');
  assert.equal(await branchUpstream(dir, 'worca-cc/run-1'), null, 'a local upstream');
  g('push', '-q', 'origin', 'HEAD:trunk');
  g('fetch', '-q', 'origin');
  g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  g('branch', '--set-upstream-to=origin/trunk');
  assert.equal(await branchUpstream(dir, 'worca-cc/run-1'), null, 'the remote\'s default branch');
  assert.equal(await branchUpstream(dir, 'no-such-branch'), null);
  assert.equal(await branchUpstream('/path/does/not/exist', 'x'), null);
});

test('branchPushedTo with a remote: only that remote counts; the lookup\'s upstream name is what it asks for', async () => {
  const calls = [];
  gitInfo.setRunner((cmd, args) => { calls.push(args); return okOut('refs/remotes/fork/feat/x\nrefs/remotes/origin/feat/x\n'); });
  assert.deepEqual(await branchPushedTo('/r', 'feat/x', { remote: 'fork' }), { remote: 'fork' });
  assert.equal(await branchPushedTo('/r', 'feat/x', { remote: 'upstream' }), null);
  assert.deepEqual(await branchPushedTo('/r', 'feat/x'), { remote: 'origin' }, 'no remote asked: today');
  gitInfo.reset();
});

test('inside a ref snapshot scope every branch\'s upstream comes from one read per repository, the default branch once per remote', async () => {
  const calls = [];
  gitInfo.setRunner((cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'for-each-ref' && args[1].includes('upstream:remotename')) {
      return okOut(['refs/heads/a\0origin\0refs/heads/feat/a', 'refs/heads/b\0origin\0refs/heads/b', 'refs/heads/c\0\0', 'refs/heads/d\0origin\0refs/heads/main'].join('\n') + '\n');
    }
    if (args[0] === 'symbolic-ref') return okOut('origin/main\n');
    return okOut('');
  });
  const got = await withRefSnapshot(() => Promise.all(['a', 'b', 'c', 'd', 'e'].map((b) => branchUpstream('/r', b))));
  assert.deepEqual(got, [{ remote: 'origin', name: 'feat/a' }, { remote: 'origin', name: 'b' }, null, null, null]);
  assert.equal(calls.filter((c) => c.startsWith('for-each-ref')).length, 1, 'one listing for all branches');
  assert.equal(calls.filter((c) => c.startsWith('symbolic-ref')).length, 1, 'one default-branch read for the remote');
  gitInfo.reset();
});
