import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createThread } from '../src/core/ask/store.mjs';
import { createAskTools, AskToolError } from './helpers/ask-tools.mjs';
import { splitUnifiedDiff } from '../src/core/ask/tools.mjs';
import { defaultToolDeps } from '../src/core/ask/tool-deps.mjs';
import { defaultWorktreeDeps } from '../src/core/ask/worktree-deps.mjs';

useTempHome(after);

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));
function freshRepo() {
  const dir = templateRepo('wtt', { branch: 'main', user: true,
    files: { 'README.md': '# hi\n', '.env': 'API_KEY=supersecret\n' } });
  created.push(dir);
  return dir;
}

function realTools(threadId) {
  return createAskTools({ ...defaultToolDeps({ threadId }), ...defaultWorktreeDeps({ threadId }) });
}

test('round trip: open → list → git log/diff/checkout → remove; row ref follows navigation', async () => {
  const repo = await freshRepo();
  const g = (args) => spawnSync('git', args, { cwd: repo });
  g(['checkout', '-qb', 'feature']);
  await writeFile(join(repo, 'feat.txt'), 'F\n');
  g(['add', '-A']); g(['commit', '-qm', 'feat']);
  g(['checkout', '-q', 'main']);
  const p = (await addProject({ name: 'wtt-one', path: repo })).find((x) => x.name === 'wtt-one');
  const t = createThread();
  const tools = realTools(t.id);
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });
  assert.match(wt.worktreeId, /^wt_[0-9a-f]{8}$/);
  assert.match(wt.commit, /^[0-9a-f]{40}$/);
  const listed = await tools.call('list_worktrees', {});
  assert.deepEqual(listed.worktrees.map((w) => w.worktreeId), [wt.worktreeId]);
  const log = await tools.call('git', { worktreeId: wt.worktreeId, args: ['log', '--oneline'] });
  assert.match(log.text, /init/);
  assert.equal(log.command, 'git log --oneline');
  const diff = await tools.call('git', { worktreeId: wt.worktreeId, args: ['diff', 'main...feature'] });
  assert.match(diff.text, /feat\.txt/);
  await tools.call('git', { worktreeId: wt.worktreeId, args: ['checkout', 'feature'] });
  const after1 = await tools.call('list_worktrees', {});
  assert.equal(after1.worktrees[0].ref, 'feature', 'row follows navigation');
  assert.notEqual(after1.worktrees[0].commit, wt.commit);
  await tools.call('remove_worktree', { worktreeId: wt.worktreeId });
  assert.deepEqual((await tools.call('list_worktrees', {})).worktrees, []);
});

test('git tool: allowlist rejection, unknown worktree, unknown remote are AskToolErrors', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'wtt-two', path: repo })).find((x) => x.name === 'wtt-two');
  const t = createThread();
  const tools = realTools(t.id);
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['push'] }), AskToolError);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['pull'] }), /fetch/);
  await assert.rejects(() => tools.call('git', { worktreeId: 'wt_ffffffff', args: ['log'] }), /open_worktree first/);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['fetch', 'nonexistent-remote'] }), /unknown remote/);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['log', '-c', 'x=y'] }), /not allowed/);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['cat-file', '-p', 'HEAD'] }), /allowlist/);
});

test('git diff/show/log: protected sections dropped, redaction fires on KEPT sections, escapes closed', async () => {
  const GHP = `ghp_${'A'.repeat(36)}`;
  const repo = await freshRepo();
  const g = (args) => spawnSync('git', args, { cwd: repo });
  g(['checkout', '-qb', 'leak']);
  await writeFile(join(repo, '.env'), 'DB_PASSWORD=hunter2-plaintext\n');
  await writeFile(join(repo, 'ok.md'), `token: ${GHP}\n`);
  g(['add', '-A']); g(['commit', '-qm', 'leak the env']);
  g(['checkout', '-q', 'main']);
  const p = (await addProject({ name: 'wtt-three', path: repo })).find((x) => x.name === 'wtt-three');
  const t = createThread();
  const tools = realTools(t.id);
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });

  const diff = await tools.call('git', { worktreeId: wt.worktreeId, args: ['diff', 'main...leak'] });
  assert.ok(diff.text.includes('ok.md'), 'harmless section kept');
  assert.ok(!diff.text.includes('.env'), 'protected section dropped whole');
  assert.ok(!diff.text.includes('hunter2-plaintext'), 'protected file body never appears');
  assert.ok(!diff.text.includes(GHP), 'redaction fired on the KEPT section (non-vacuous)');

  const show = await tools.call('git', { worktreeId: wt.worktreeId, args: ['show', 'leak'] });
  assert.match(show.text, /leak the env/, 'commit message survives');
  assert.ok(!show.text.includes('hunter2-plaintext'));

  const logp = await tools.call('git', { worktreeId: wt.worktreeId, args: ['log', '-p', 'leak'] });
  assert.ok(!logp.text.includes('hunter2-plaintext'), 'log -p is filtered too');
  assert.ok(!logp.text.includes(GHP), 'log -p redaction fires');

  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['diff', '--color=always', 'main...leak'] }), /not allowed/);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['cat-file', '-p', 'HEAD:.env'] }), AskToolError);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['show', 'HEAD:.env'] }), /protected path/);
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['diff', '--no-index', '/etc/hosts', '/etc/passwd'] }), /not allowed/);

  const sha = String(spawnSync('git', ['rev-parse', 'main:README.md'], { cwd: repo }).stdout).trim();
  await assert.rejects(() => tools.call('git', { worktreeId: wt.worktreeId, args: ['show', sha] }), /raw blob|displays commits/);

  const lsf = await tools.call('git', { worktreeId: wt.worktreeId, args: ['ls-files'] });
  assert.ok(lsf.text.includes('README.md'));
  assert.ok(!lsf.text.includes('.env'), 'ls-files line filter drops the protected path');

  const nohit = await tools.call('git', { worktreeId: wt.worktreeId, args: ['grep', '-n', 'DEFINITELY-NOT-PRESENT'] });
  assert.equal(nohit.text, '', 'no-match grep is empty, not an error');

  const paged = await tools.call('git', { worktreeId: wt.worktreeId, args: ['log', '--oneline'], maxBytes: 8 });
  assert.equal(paged.truncated, paged.totalBytes > 8);
});

test('git tool: grep cannot hide the path, context lines stay filtered, combined merge diffs refused', async () => {
  const repo = await freshRepo();
  const g = (args) => spawnSync('git', args, { cwd: repo });
  await writeFile(join(repo, 'server.pem'), 'above\nPRIVATE-KEY-MARKER\nbelow\n');
  g(['add', '-A']); g(['commit', '-qm', 'key']);
  g(['checkout', '-qb', 'side']);
  await writeFile(join(repo, '.env'), 'DB_PASSWORD=SIDE_SECRET\n');
  g(['commit', '-qam', 'side']);
  g(['checkout', '-q', 'main']);
  await writeFile(join(repo, '.env'), 'DB_PASSWORD=MAIN_SECRET\n');
  g(['commit', '-qam', 'mainline']);
  g(['merge', 'side']);
  await writeFile(join(repo, '.env'), 'DB_PASSWORD=RESOLVED_THIRD_SECRET\n');
  g(['add', '-A']); g(['commit', '-qm', 'evil merge']);
  const p = (await addProject({ name: 'wtt-four', path: repo })).find((x) => x.name === 'wtt-four');
  const t = createThread();
  const tools = realTools(t.id);
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });
  const git = (args) => tools.call('git', { worktreeId: wt.worktreeId, args });

  for (const args of [['grep', '-h', 'SECRET'], ['grep', '--heading', 'SECRET'],
    ['grep', '-nh', 'SECRET'], ['grep', '-z', 'SECRET']]) {
    await assert.rejects(() => git(args), /filename/);
  }
  await assert.rejects(() => git(['grep', '-f/etc/passwd']), /not allowed/);

  for (const around of ['-C1', '-p']) {
    const ctx = await git(['grep', '-n', around, 'PRIVATE-KEY-MARKER']);
    assert.ok(!ctx.text.includes('PRIVATE-KEY-MARKER'), 'protected match line dropped');
    assert.ok(!ctx.text.includes('above') && !ctx.text.includes('below'), 'protected CONTEXT lines dropped too');
  }

  await assert.rejects(() => git(['show', 'main']), /combined merge diff/, 'git show of a merge asks for a combined diff by itself');
  await assert.rejects(() => git(['log', '-p', '--cc']), /combined merge diff/);
  await assert.rejects(() => git(['log', '-p', '--diff-merges=combined']), /combined merge diff/);
  const okLog = await git(['log', '-p', 'main~2..main~1']);
  assert.ok(!okLog.text.includes('MAIN_SECRET'), 'an ordinary log -p is still section-filtered');

  const stat = await git(['log', '--stat']);
  assert.ok(stat.text.includes('mainline'), 'ordinary history survives');
  assert.ok(!stat.text.includes('.env'), 'protected filename absent from the diffstat');
});

test('splitUnifiedDiff: sections carry header:true/false, incl. member headers', () => {
  const s = splitUnifiedDiff('message text\ndiff --git a/x.md b/x.md\n+++ b/x.md\n+x\n');
  assert.deepEqual(s.map((x) => [x.path, x.header]), [[null, false], ['x.md', true]]);
  const ws = splitUnifiedDiff('# alpha-00000001\ndiff --git a/y.md b/y.md\n+++ b/y.md\n+y\n');
  assert.deepEqual(ws.map((x) => [x.path, x.member, x.header]), [[null, true, false], ['y.md', false, true]]);
});

test('git tool: output-shape flags, blob shas, a tag on a blob and colon forms cannot beat the protected-path filter; patch-less show works', async () => {
  const repo = await freshRepo();
  const g = (args) => spawnSync('git', args, { cwd: repo });
  g(['checkout', '-qb', 'leak']);
  await writeFile(join(repo, '.env'), 'DB_PASSWORD=hunter2-plaintext\n');
  await writeFile(join(repo, 'ok.md'), 'fine\n');
  g(['add', '-A']); g(['commit', '-qm', 'leak the env']);
  g(['checkout', '-q', 'main']);
  const p = (await addProject({ name: 'wtt-five', path: repo })).find((x) => x.name === 'wtt-five');
  const t = createThread();
  const tools = realTools(t.id);
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });
  const git = (args) => tools.call('git', { worktreeId: wt.worktreeId, args });
  const leaks = (r) => JSON.stringify(r).includes('hunter2');

  for (const args of [['log', '-p', '--graph', 'leak'], ['diff', '--src-prefix=x', '--dst-prefix=y', 'main', 'leak'],
    ['diff', '--line-prefix=| ', 'main', 'leak'], ['show', '--no-prefix', 'leak']]) {
    await assert.rejects(() => git(args), /not allowed/);
  }

  for (const args of [['rev-parse', ':0:.env'], ['rev-parse', 'leak:.env'], ['show', ':/.env'],
    ['rev-parse', ':(top).env'], ['log', '-L1,1:.env']]) {
    await assert.rejects(() => git(args), /protected path/);
  }

  const envSha = String(g(['rev-parse', 'leak:.env']).stdout).trim();
  const readmeSha = String(g(['rev-parse', 'main:README.md']).stdout).trim();
  await assert.rejects(() => git(['diff', readmeSha, envSha]), /blob/);
  await assert.rejects(() => git(['diff', `${readmeSha}..${envSha}`]), /blob|unknown revision|bad revision/);
  await assert.rejects(() => git(['grep', '-n', 'PASSWORD', envSha]), /blob/);
  await assert.rejects(() => git(['show', envSha]), /blob|displays commits/);
  g(['tag', '-a', '-m', 'a tag on a file', 'env-tag', envSha]);
  await assert.rejects(() => git(['show', 'env-tag']), /blob/);
  await assert.rejects(() => git(['show', 'leak^{tree}']), /tree|displays commits/);
  await assert.rejects(() => git(['ls-tree', '-r', '--format=%(objectname)%(path)', 'leak']), /format/);

  const s = await git(['show', '-s', '--format=%s', 'leak']);
  assert.match(s.text, /leak the env/);
  const stat = await git(['show', '--stat', 'leak']);
  assert.match(stat.text, /ok\.md/);
  assert.ok(!stat.text.includes('.env') && !leaks(stat), 'diffstat hides the protected file');
  const names = await git(['show', '--name-only', '--format=', 'leak']);
  assert.match(names.text, /ok\.md/);
  assert.ok(!names.text.includes('.env'));
  const ps = await git(['log', '-p', '--stat', '-1', 'leak']);
  assert.match(ps.text, /ok\.md/);
  assert.ok(!ps.text.includes('.env') && !leaks(ps), 'preamble diffstat filtered');
  assert.ok(!leaks(await git(['diff', 'main', 'leak'])));
});

test('git tool: colours and quoted paths from a person\'s git config, or a rename, let no line of a secret file through', async () => {
  const repo = await freshRepo();
  const g = (args) => spawnSync('git', args, { cwd: repo });
  await mkdir(join(repo, 'caf\u00e9'));
  await writeFile(join(repo, 'caf\u00e9', 'server.pem'), 'KEY-BODY 1\n');
  await writeFile(join(repo, 'old.key'), 'KEY-BODY 2\nKEY-BODY 3\nKEY-BODY 4\n');
  await writeFile(join(repo, 'ok.md'), 'KEY-BODY in the docs\n');
  g(['add', '-A']); g(['commit', '-qm', 'keys']);
  g(['checkout', '-qb', 'next']);
  await writeFile(join(repo, 'caf\u00e9', 'server.pem'), 'KEY-BODY 5\n');
  g(['mv', 'old.key', 'plain.txt']);
  await writeFile(join(repo, 'plain.txt'), 'KEY-BODY 2\nKEY-BODY 3\nKEY-BODY 6\n');
  await writeFile(join(repo, 'ok.md'), 'KEY-BODY in new docs\n');
  g(['commit', '-qam', 'next']);
  g(['checkout', '-q', 'main']);
  g(['config', 'color.ui', 'always']); g(['config', 'color.diff', 'always']); g(['config', 'core.quotePath', 'true']);
  const p = (await addProject({ name: 'wtt-config', path: repo })).find((x) => x.name === 'wtt-config');
  const tools = realTools(createThread().id);
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });
  for (const args of [['grep', 'KEY'], ['diff', 'main', 'next']]) {
    const { text } = await tools.call('git', { worktreeId: wt.worktreeId, args });
    assert.match(text, /ok\.md/);
    assert.doesNotMatch(text, /BODY \d/, args[0]);
  }
});

test('git capture is capped: past maxBytes the child is killed and the output is marked capped', async () => {
  const repo = await freshRepo();
  const { runGitCapture } = await import('../src/core/worktree.mjs');
  const r = await runGitCapture(repo, ['log', '-p', '--all'], { maxBytes: 16 });
  assert.equal(r.ok, true);
  assert.equal(r.truncated, true);
  assert.ok(Buffer.byteLength(r.stdout) <= 16, `capped capture (${Buffer.byteLength(r.stdout)} bytes)`);
  const full = await runGitCapture(repo, ['log', '--oneline']);
  assert.equal(full.truncated, undefined, 'uncapped calls are unchanged');
  const { ASK_LIMITS } = await import('../src/core/ask/limits.mjs');
  assert.ok(ASK_LIMITS.gitCaptureMaxBytes >= ASK_LIMITS.gitOutputMaxBytes, 'the capture cap is never below one page');
  const p = (await addProject({ name: 'wtt-cap', path: repo })).find((x) => x.name === 'wtt-cap');
  const t = createThread();
  const tools = createAskTools({ ...defaultToolDeps({ threadId: t.id }), ...defaultWorktreeDeps({ threadId: t.id }),
    limits: { ...ASK_LIMITS, gitCaptureMaxBytes: 16 } });
  const wt = await tools.call('open_worktree', { projectKey: p.key, ref: 'main' });
  const out = await tools.call('git', { worktreeId: wt.worktreeId, args: ['log', '-p'] });
  assert.equal(out.capped, true);
  assert.match(out.text, /output capped at 16 bytes/);
});
