import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { diffNameStatus, diffNumstat, diffPatch, uncommittedPatch, untrackedPatch, _testing } from '../src/core/git-info.mjs';
import { splitUnifiedDiff } from '../src/core/ask/tools.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

let repo;
const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });

before(async () => {
  repo = tmpDir('worca-cc-diff-');
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']); git(['config', 'user.name', 't']);
  await writeFile(join(repo, 'keep.txt'), 'one\n');
  await writeFile(join(repo, 'gone.txt'), 'bye\n');
  git(['add', '-A']); git(['commit', '-qm', 'base']);
  await writeFile(join(repo, 'keep.txt'), 'one\ntwo\n');
  await writeFile(join(repo, 'new.txt'), 'fresh\n');
  await rm(join(repo, 'gone.txt'));
  git(['add', '-A', '-N']);
});

after(async () => { await rm(repo, { recursive: true, force: true }); });

test('the three diff helpers: A/M/D, numstat, patch against the working tree; empty results on a bad ref', async () => {
  await checkRows([
    { name: 'diffNameStatus buckets A/M/D against working tree', run: async () => {
      const rows = await diffNameStatus(repo, 'HEAD');
      const byPath = Object.fromEntries(rows.map((r) => [r.path, r.status]));
      assert.equal(byPath['new.txt'], 'A');
      assert.equal(byPath['keep.txt'], 'M');
      assert.equal(byPath['gone.txt'], 'D');
    } },
    { name: 'diffNumstat returns per-file counts', run: async () => {
      const m = await diffNumstat(repo, 'HEAD');
      assert.equal(m.get('keep.txt').added, 1);
      assert.equal(m.get('keep.txt').removed, 0);
      assert.equal(m.get('new.txt').binary, false);
    } },
    { name: 'diffPatch returns a unified diff string', run: async () => {
      const p = await diffPatch(repo, 'HEAD');
      assert.match(p, /\+two/);
      assert.match(p, /new\.txt/);
    } },
    { name: 'helpers are safe on bad refs', run: async () => {
      assert.deepEqual(await diffNameStatus(repo, 'nope'), []);
      assert.deepEqual([...(await diffNumstat(repo, 'nope')).keys()], []);
      assert.equal(await diffPatch(repo, 'nope'), '');
    } },
  ]);
});

test('ALL THREE helpers keep non-ASCII paths literal (core.quotePath=false)', async () => {
  const dir = tmpDir('worca-cc-quote-');
  try {
    const g = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    g(['init', '-q']);
    g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
    await writeFile(join(dir, 'a.txt'), 'one\n');
    g(['add', '-A']); g(['commit', '-qm', 'base']);
    await writeFile(join(dir, 'clé.pem'), 'SECRET=hunter2\n');
    g(['add', '-A', '-N']);
    const p = await diffPatch(dir, 'HEAD');
    assert.match(p, /^diff --git a\/clé\.pem b\/clé\.pem$/m);
    assert.doesNotMatch(p, /\\303\\251/);
    assert.deepEqual((await diffNameStatus(dir, 'HEAD')).map((r) => r.path), ['clé.pem']);
    assert.ok((await diffNumstat(dir, 'HEAD')).has('clé.pem'), 'numstat is keyed by the literal path');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every patch pins the diff flags a person\'s git config could change: tracked, untracked and uncommitted', async () => {
  const pinned = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
  const outFile = join(repo, '.git', 'every-flag.patch');
  const flagsOf = async (patch) => {
    const calls = [];
    _testing.setRunner((cmd, args, o) => { calls.push(args); return _testing.defaultRun(cmd, args, o); });
    try { await patch(); } finally { _testing.setRunner(null); }
    const [args] = calls.filter((a) => a[2] === 'diff');
    assert.deepEqual(args.slice(0, 2), ['-c', 'core.quotePath=false']);
    return args.slice(3, args.indexOf('--')).filter((a) => a.startsWith('-')).sort();
  };
  try {
    assert.deepEqual(await flagsOf(() => diffPatch(repo, 'HEAD')), ['-M', '-l0', '--submodule=short', ...pinned].sort());
    assert.deepEqual(await flagsOf(() => untrackedPatch(repo, 'new.txt')), ['--no-index', ...pinned].sort());
    assert.deepEqual(await flagsOf(() => uncommittedPatch(repo, { outFile })),
      ['--cached', '--binary', '--no-textconv', '--submodule=short', `--output=${outFile}.part`, ...pinned].sort());
  } finally {
    await rm(outFile, { force: true });
  }
});

test('every patch pins a/ … b/ against every prefix-changing git setting', async () => {
  const dir = tmpDir('worca-cc-prefix-');
  try {
    const g = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    g(['init', '-q']);
    g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
    await writeFile(join(dir, 'a.txt'), 'one\n');
    g(['add', '-A']); g(['commit', '-qm', 'base']);
    await mkdir(join(dir, 'secrets'), { recursive: true });
    await writeFile(join(dir, 'secrets/db.json'), 'DB_PASSWORD=hunter2\n');
    await writeFile(join(dir, 'server.pem'), 'PRIVATE KEY\n');
    g(['add', '-A', '-N']);
    await writeFile(join(dir, 'loose.txt'), 'loose\n');
    const outFile = join(dir, '.git', 'worca-uncommitted.patch');
    for (const [key, value] of [
      ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'],
      ['diff.srcPrefix', 'x/'], ['diff.dstPrefix', 'y/'], ['diff.external', 'echo'],
      ['color.diff', 'always'], ['color.ui', 'always'],
    ]) {
      g(['config', key, value]);
      const p = await diffPatch(dir, 'HEAD');
      const headers = p.split('\n').filter((l) => l.startsWith('diff --git '));
      assert.equal(headers.length, 2, `${key}=${value}: both new files still get a header`);
      for (const h of headers) assert.match(h, /^diff --git a\/\S+ b\/\S+$/, `${key}=${value}: ${h}`);
      assert.match(p, /^diff --git a\/secrets\/db\.json b\/secrets\/db\.json$/m, `${key}=${value}`);
      assert.doesNotMatch(p, /\x1b\[/, `${key}=${value}: no SGR escapes anywhere in the patch`);
      const { patch: loose } = await untrackedPatch(dir, 'loose.txt');
      assert.match(loose, /^diff --git a\/loose\.txt b\/loose\.txt$/m, `${key}=${value}: an untracked file`);
      assert.doesNotMatch(loose, /\x1b\[/, `${key}=${value}: an untracked file`);
      assert.equal((await uncommittedPatch(dir, { outFile })).ok, true, `${key}=${value}`);
      const uncommitted = await readFile(outFile, 'utf8');
      assert.deepEqual(uncommitted.split('\n').filter((l) => l.startsWith('diff --git ')),
        ['loose.txt', 'secrets/db.json', 'server.pem'].map((f) => `diff --git a/${f} b/${f}`), `${key}=${value}: uncommitted work`);
      assert.doesNotMatch(uncommitted, /\x1b\[/, `${key}=${value}: uncommitted work`);
      g(['config', '--unset', key]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('diffPatch pins --submodule=short: an external diff tool cannot smuggle a submodule file into the previous section', POSIX_SHIM, async () => {
  const root = tmpDir('worca-cc-sub-');
  const prevExt = process.env.GIT_EXTERNAL_DIFF;
  try {
    const sub = join(root, 'subsrc');
    await mkdir(sub, { recursive: true });
    const gs = (args) => spawnSync('git', args, { cwd: sub, encoding: 'utf8' });
    gs(['init', '-q']);
    gs(['config', 'user.email', 't@t']); gs(['config', 'user.name', 't']);
    await writeFile(join(sub, '.env'), 'A=1\n');
    gs(['add', '-A']); gs(['commit', '-qm', 'base']);

    const dir = join(root, 'main');
    await mkdir(dir, { recursive: true });
    const g = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    g(['init', '-q']);
    g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
    await writeFile(join(dir, 'aaa.txt'), 'a\n');
    g(['add', '-A']); g(['commit', '-qm', 'base']);
    g(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub']);
    g(['commit', '-qm', 'add sub']);
    const base = g(['rev-parse', 'HEAD']).stdout.trim();
    await writeFile(join(dir, 'aaa.txt'), 'a\ntop changed\n');
    const gi = (args) => spawnSync('git', args, { cwd: join(dir, 'sub'), encoding: 'utf8' });
    gi(['config', 'user.email', 't@t']); gi(['config', 'user.name', 't']);
    await writeFile(join(dir, 'sub', '.env'), 'A=SK-LIVE-REALSECRET-0001\n');
    gi(['add', '-A']); gi(['commit', '-qm', 'secret']);

    const tool = join(root, 'ext.sh');
    await writeFile(tool, '#!/bin/sh\necho "--- $2"\necho "+++ $5"\necho "@@ -1 +1 @@"\nsed "s/^/-/" "$2"\nsed "s/^/+/" "$5"\n');
    await chmod(tool, 0o755);
    g(['config', 'diff.submodule', 'diff']);

    for (const via of ['config', 'env']) {
      if (via === 'config') g(['config', 'diff.external', tool]);
      else { g(['config', '--unset', 'diff.external']); process.env.GIT_EXTERNAL_DIFF = tool; }
      const p = await diffPatch(dir, base);
      assert.deepEqual(splitUnifiedDiff(p).map((s) => s.path), ['aaa.txt', 'sub'],
        `${via}: the submodule is a section of its own, under its own path`);
      assert.doesNotMatch(p, /SK-LIVE-REALSECRET-0001/, `${via}: the submodule's .env body never reaches the patch`);
      assert.match(p, /^\+Subproject commit [0-9a-f]{40}$/m, `${via}: only the recorded commit does`);
      assert.deepEqual((await diffNameStatus(dir, base)).map((r) => r.path), ['aaa.txt', 'sub'], `${via}: name-status agrees`);
    }
  } finally {
    if (prevExt === undefined) delete process.env.GIT_EXTERNAL_DIFF;
    else process.env.GIT_EXTERNAL_DIFF = prevExt;
    await rm(root, { recursive: true, force: true });
  }
});

test('diffPatch pins -l0: diff.renameLimit cannot un-pair a rename out of a credential file', async () => {
  const dir = tmpDir('worca-cc-rename-');
  try {
    const g = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    g(['init', '-q']);
    g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
    const keys = Array.from({ length: 20 }, (_, i) => `KEY${i}=value${i}\n`);
    await writeFile(join(dir, '.env'), keys.join(''));
    g(['add', '-A']); g(['commit', '-qm', 'base']);
    g(['mv', '.env', 'env.sample']);
    await writeFile(join(dir, 'env.sample'), [...keys.slice(0, 19), 'KEY19=SK-LIVE-REALSECRET-0002\n'].join(''));
    await writeFile(join(dir, 'p1.txt'), 'p\n');
    await writeFile(join(dir, 'p2.txt'), 'q\n');
    g(['add', '-A']);
    g(['config', 'diff.renameLimit', '1']);
    const p = await diffPatch(dir, 'HEAD');
    assert.match(p, /^rename from \.env$/m, 'the rename is still detected under a hostile renameLimit');
    assert.equal(splitUnifiedDiff(p).find((s) => s.path === 'env.sample')?.oldPath, '.env',
      'so the section still carries the protected OLD path get_run_diff filters on');
    assert.doesNotMatch(p, /^diff --git a\/env\.sample b\/env\.sample$/m, 'the new name is not an independent add');
    assert.deepEqual((await diffNameStatus(dir, 'HEAD')).find((r) => r.path === 'env.sample'),
      { status: 'R', from: '.env', path: 'env.sample' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(':(exclude) pathspecs (one or several) filter paths out of all three diff helpers', async () => {
  await checkRows([
    { name: 'an :(exclude) pathspec filters a path out of ALL THREE diff helpers', run: async () => {
      const ex = [':(exclude)new.txt'];
      const rows = await diffNameStatus(repo, 'HEAD', undefined, ex);
      const paths = rows.map((r) => r.path);
      assert.ok(!paths.includes('new.txt'), `new.txt excluded from name-status: ${paths.join(',')}`);
      assert.ok(paths.includes('keep.txt'), 'the other paths still show');

      const m = await diffNumstat(repo, 'HEAD', undefined, ex);
      assert.equal(m.get('new.txt'), undefined, 'new.txt excluded from numstat');
      assert.ok(m.get('keep.txt'), 'the other paths still show');

      const p = await diffPatch(repo, 'HEAD', undefined, ex);
      assert.doesNotMatch(p, /new\.txt/, 'new.txt excluded from the patch');
      assert.match(p, /keep\.txt/, 'the other paths still show');
    } },
    { name: 'multiple :(exclude) pathspecs compose (the injected-path set is an array)', run: async () => {
      const ex = [':(exclude)new.txt', ':(exclude)gone.txt'];
      const paths = (await diffNameStatus(repo, 'HEAD', undefined, ex)).map((r) => r.path);
      assert.deepEqual(paths, ['keep.txt']);
      assert.doesNotMatch(await diffPatch(repo, 'HEAD', undefined, ex), /gone\.txt|new\.txt/);
    } },
  ]);
});

test('diff helpers pass a timeout to the runner; the default runner kills a hung command', async () => {
  const gi = await import('../src/core/git-info.mjs');
  const seam = gi._testing || gi;
  const seen = [];
  seam.setRunner(async (cmd, args, opts) => { seen.push({ cmd, args, opts }); return { ok: true, stdout: '', stderr: '', code: 0 }; });
  try {
    await gi.diffNameStatus('/tmp/x', 'base');
    await gi.diffNumstat('/tmp/x', 'base');
    await gi.diffPatch('/tmp/x', 'base');
    assert.equal(seen.length, 3);
    for (const s of seen) assert.equal(s.opts.timeout, gi.DIFF_TIMEOUT_MS, `${s.args.join(' ')} is bounded`);
  } finally {
    seam.setRunner(null);
  }
  const t0 = Date.now();
  const r = await seam.defaultRun(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { cwd: process.cwd(), timeout: 150 });
  assert.equal(r.ok, false);
  assert.match(r.stderr, /timed out/);
  assert.ok(Date.now() - t0 < 5000, 'the hung child was killed, not awaited');
});
