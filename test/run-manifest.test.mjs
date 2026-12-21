// test/run-manifest.test.mjs — writeRunManifest: the run root is the run's agents' to write, so what they plant beside
// run.json must never decide where the manifest's bytes go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';
import {
  CLAUDE_MD_FENCE_END, _resetManifestWarnsForTests, claudeMdFenceBegin, copyRunManifestTo, readRunManifest,
  rescueModifiedMounts, runManifestPath, scanStrayEntries, updateRunManifest, writeRunManifest,
} from '../src/core/run-manifest.mjs';

const LINKS = { skip: process.platform === 'win32' ? 'symlinks need privileges on Windows' : false };

test('a manifest lands whole in a run root it makes, replaces the last one and leaves no temp file', async () => {
  const root = join(tmpDir('worca-run-manifest-'), 'run00001');
  assert.equal(await writeRunManifest(root, { pipelineId: 'run00001', members: ['a', 'b'] }), true);
  assert.equal(await writeRunManifest(root, { pipelineId: 'run00001' }), true);
  assert.deepEqual(await readRunManifest(root), { pipelineId: 'run00001' });
  assert.deepEqual(readdirSync(root), ['run.json']);
});

test('a link an agent plants at run.json.tmp, or at run.json itself, is never written through', LINKS, async () => {
  for (const planted of ['run.json.tmp', 'run.json']) {
    const root = tmpDir('worca-run-manifest-');
    const victim = join(tmpDir('worca-run-manifest-victim-'), 'victim');
    writeFileSync(victim, 'mine');
    symlinkSync(victim, join(root, planted));
    assert.equal(await writeRunManifest(root, { pipelineId: 'run00002' }), true, planted);
    assert.equal(readFileSync(victim, 'utf8'), 'mine', planted);
    assert.ok(lstatSync(runManifestPath(root)).isFile(), `${planted}: run.json is a regular file`);
    assert.deepEqual(await readRunManifest(root), { pipelineId: 'run00002' }, planted);
  }
});

/** A private file of Worca's, as JSON an agent must never get to read through one of its own folders. */
function privateFile() {
  const file = join(tmpDir('worca-run-manifest-private-'), 'credentials.json');
  writeFileSync(file, JSON.stringify({ apiToken: 'canary' }));
  return file;
}

test('a link planted at run.json is no manifest: an update never carries what it points at into run.json', LINKS, async () => {
  const root = tmpDir('worca-run-manifest-');
  symlinkSync(privateFile(), runManifestPath(root));
  assert.equal(await readRunManifest(root), null);
  assert.equal(await updateRunManifest(root, { warnings: ['x'] }), true);
  assert.ok(lstatSync(runManifestPath(root)).isFile());
  assert.deepEqual(JSON.parse(readFileSync(runManifestPath(root), 'utf8')), { warnings: ['x'] });
});

test('a pipe planted at run.json is no manifest, answered at once', LINKS, async () => {
  const root = tmpDir('worca-run-manifest-');
  const file = runManifestPath(root);
  execFileSync('mkfifo', [file]);
  let timer;
  const stuck = new Promise((r) => { timer = setTimeout(r, 3000, 'still waiting on the pipe'); });
  try {
    assert.equal(await Promise.race([readRunManifest(root), stuck]), null);
    assert.equal(await Promise.race([copyRunManifestTo(root, tmpDir('worca-run-manifest-pipe-')), stuck]), false);
  } finally {
    clearTimeout(timer);
    closeSync(openSync(file, constants.O_RDWR | constants.O_NONBLOCK));   // lets a reader stuck on the pipe go
  }
});

test('a run.json far past any real size is not read into memory', async () => {
  const root = tmpDir('worca-run-manifest-');
  writeFileSync(runManifestPath(root), JSON.stringify({ pipelineId: 'x', pad: 'y'.repeat(9 * 1024 * 1024) }));
  assert.ok((await readRunManifest(root)) === null);
});

test('what is kept of a run root never holds the target of a planted link', LINKS, async () => {
  _resetManifestWarnsForTests();
  const secret = privateFile();
  const root = tmpDir('worca-run-manifest-');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  symlinkSync(secret, runManifestPath(root));
  await warnsOf(async () => { assert.equal(await copyRunManifestTo(root, pipelineDir), false); });
  assert.ok(!existsSync(join(pipelineDir, 'run.json')), 'neither the text nor the link');

  // Strays: a file and a folder an agent left outside repos/, each with a link in it.
  symlinkSync(secret, join(root, 'notes.json'));
  mkdirSync(join(root, 'scratch'));
  writeFileSync(join(root, 'scratch', 'mine.md'), 'kept');
  symlinkSync(secret, join(root, 'scratch', 'deep.json'));
  assert.equal((await scanStrayEntries({ runRoot: root, pipelineDir })).length, 2);
  assert.equal(readFileSync(join(pipelineDir, 'stray', 'scratch', 'mine.md'), 'utf8'), 'kept');
  for (const rel of ['notes.json', 'scratch/deep.json']) {
    const kept = join(pipelineDir, 'stray', rel);
    assert.ok(lstatSync(kept).isSymbolicLink(), `${rel}: the link itself is kept`);
    assert.equal(readlinkSync(kept), secret, rel);
  }
});

test('the copy of run.json and a rescued CLAUDE.md section are never written through a link planted in the pipeline folder', LINKS, async () => {
  const root = tmpDir('worca-run-manifest-');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  const victim = join(tmpDir('worca-run-manifest-victim-'), 'victim');
  writeFileSync(victim, 'mine');
  await writeRunManifest(root, { pipelineId: 'run00004' });
  symlinkSync(victim, join(pipelineDir, 'run.json'));
  assert.equal(await copyRunManifestTo(root, pipelineDir), true);
  assert.deepEqual(JSON.parse(readFileSync(join(pipelineDir, 'run.json'), 'utf8')), { pipelineId: 'run00004' });

  const source = join(tmpDir('worca-run-manifest-src-'), 'section.md');
  writeFileSync(source, 'as Worca wrote it\n');
  writeFileSync(join(root, 'CLAUDE.md'), `${claudeMdFenceBegin('run00004')}\nedited by the agent\n${CLAUDE_MD_FENCE_END}\n`);
  mkdirSync(join(pipelineDir, 'stray', 'runRoot'), { recursive: true });
  symlinkSync(victim, join(pipelineDir, 'stray', 'runRoot', 'CLAUDE.md'));
  const warnings = await rescueModifiedMounts({ baseDir: root, pipelineDir, scope: 'runRoot', pipelineId: 'run00004', entries: [{ path: 'CLAUDE.md', source, kind: 'claudeMdSection' }] });
  assert.equal(warnings.length, 1);
  assert.equal(readFileSync(join(pipelineDir, 'stray', 'runRoot', 'CLAUDE.md'), 'utf8'), 'edited by the agent\n');
  assert.equal(readFileSync(victim, 'utf8'), 'mine');
});

/** A folder of Worca's with a file an agent wants to replace, and a pipeline folder with a link to it planted at `at`. */
function plantedFolder(at) {
  const home = tmpDir('worca-run-manifest-home-');
  writeFileSync(join(home, 'settings.json'), 'mine');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  mkdirSync(join(pipelineDir, at, '..'), { recursive: true });
  symlinkSync(home, join(pipelineDir, at));
  return { pipelineDir, untouched: () => assert.deepEqual(readdirSync(home).map((n) => [n, readFileSync(join(home, n), 'utf8')]), [['settings.json', 'mine']], at) };
}

test('a stray is never kept through a link planted at stray/, and the warning does not say it was rescued', LINKS, async () => {
  const root = tmpDir('worca-run-manifest-');
  writeFileSync(join(root, 'settings.json'), '{"agent":true}');
  mkdirSync(join(root, 'deep'));
  writeFileSync(join(root, 'deep', 'settings.json'), '{"agent":true}');
  const { pipelineDir, untouched } = plantedFolder('stray');
  const warnings = await scanStrayEntries({ runRoot: root, pipelineDir });
  untouched();
  assert.equal(warnings.length, 2);
  for (const w of warnings) {
    assert.match(w, /not kept: `.*stray` is not a real folder/);
    assert.doesNotMatch(w, /rescued/);
  }
});

test('a rescued file or CLAUDE.md section is never written through a link planted at stray/ or at its scope', LINKS, async () => {
  const src = tmpDir('worca-run-manifest-src-');
  writeFileSync(join(src, 'section.md'), 'as Worca wrote it\n');
  mkdirSync(join(src, 'skill'));
  writeFileSync(join(src, 'skill', 'settings.json'), 'as Worca wrote it');
  for (const at of ['stray', 'stray/runRoot']) {
    const root = tmpDir('worca-run-manifest-');
    writeFileSync(join(root, 'settings.json'), `${claudeMdFenceBegin('run00005')}\nedited by the agent\n${CLAUDE_MD_FENCE_END}\n`);
    mkdirSync(join(root, 'runRoot'));
    writeFileSync(join(root, 'runRoot', 'settings.json'), 'edited by the agent');
    const { pipelineDir, untouched } = plantedFolder(at);
    const warnings = await rescueModifiedMounts({ baseDir: root, pipelineDir, scope: 'runRoot', pipelineId: 'run00005', entries: [
      { path: 'settings.json', source: join(src, 'section.md'), kind: 'claudeMdSection' },
      { path: 'runRoot', source: join(src, 'skill'), kind: 'skill' },
    ] });
    untouched();
    assert.equal(warnings.length, 2, at);
    for (const w of warnings) {
      assert.match(w, /^agent modified .*not kept: `.*` is not a real folder/, at);
      assert.doesNotMatch(w, /rescued/, at);
    }
  }
});

test('what a stray folder holds that cannot be kept is named, and the rest of it is kept', LINKS, async () => {
  const root = tmpDir('worca-run-manifest-');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  mkdirSync(join(root, 'scratch', 'bin'), { recursive: true });
  writeFileSync(join(root, 'scratch', 'bin', 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  execFileSync('mkfifo', [join(root, 'scratch', 'a-pipe')]);
  symlinkSync(join(root, 'repos', 'x'), join(root, 'here'));
  const warnings = await scanStrayEntries({ runRoot: root, pipelineDir });
  assert.equal(readFileSync(join(pipelineDir, 'stray', 'scratch', 'bin', 'run.sh'), 'utf8'), '#!/bin/sh\n');
  assert.equal(lstatSync(join(pipelineDir, 'stray', 'scratch', 'bin', 'run.sh')).mode & 0o777, 0o755);
  assert.equal(existsSync(join(pipelineDir, 'stray', 'scratch', 'a-pipe')), false);
  assert.match(warnings.find((w) => w.includes('`scratch`')), /rescued to `.*`; not kept: `scratch\/a-pipe`\.$/);
  assert.match(warnings.find((w) => w.includes('`here`')), /kept as the link it is \(to `.*repos\/x`\), not what it points at/);
});

/** Run fn with console.warn captured; answers the lines it printed. */
async function warnsOf(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => { lines.push(a.join(' ')); };
  try { await fn(); } finally { console.warn = orig; }
  return lines;
}

test('a manifest that cannot be written answers false and never throws', async () => {
  _resetManifestWarnsForTests();
  const dir = tmpDir('worca-run-manifest-');
  mkdirSync(join(dir, 'run.json'));   // a folder sits where the file goes
  const warned = await warnsOf(async () => {
    assert.equal(await writeRunManifest(dir, {}), false);
    assert.equal(await writeRunManifest(dir, {}), false);
    assert.equal(await writeRunManifest('', {}), false);
  });
  assert.deepEqual(readdirSync(dir), ['run.json'], 'the temp file is removed');
  // run.json drives resume, the boot sweep and Archive: a lost write leaves one line, and a broken root cannot flood the log.
  assert.equal(warned.length, 1, warned.join('\n'));
  assert.match(warned[0], new RegExp(`^\\[run-manifest\\] run\\.json write dropped \\(${dir.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\): \\S`));
});

test('a manifest copy that cannot land answers false and warns once; a run root with no manifest copies nothing quietly', async () => {
  _resetManifestWarnsForTests();
  const root = join(tmpDir('worca-run-manifest-'), 'run00003');
  assert.equal(await writeRunManifest(root, { pipelineId: 'run00003' }), true);
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  mkdirSync(join(pipelineDir, 'run.json'));   // a folder sits where the copy goes
  const warned = await warnsOf(async () => {
    assert.equal(await copyRunManifestTo(root, pipelineDir), false);
    assert.equal(await copyRunManifestTo(root, pipelineDir), false);
  });
  _resetManifestWarnsForTests();
  const quiet = await warnsOf(async () => {
    assert.equal(await copyRunManifestTo(tmpDir('worca-run-manifest-empty-'), tmpDir('worca-run-manifest-pipe-')), false);
  });
  assert.deepEqual(quiet, []);
  assert.equal(warned.length, 1, warned.join('\n'));
  assert.match(warned[0], /^\[run-manifest\] run\.json copy dropped \(.+\): \S/);
  const ok = tmpDir('worca-run-manifest-pipe-');
  assert.equal(await copyRunManifestTo(root, ok), true);
  assert.deepEqual(JSON.parse(readFileSync(join(ok, 'run.json'), 'utf8')), { pipelineId: 'run00003' });
});

test('a rescued script keeps its mode; a project\'s own link at CLAUDE.md is followed; a pipe in a mount or at CLAUDE.md is never waited on', LINKS, async () => {
  const src = tmpDir('worca-run-manifest-src-');
  const root = tmpDir('worca-run-manifest-');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  writeFileSync(join(src, 'section.md'), 'as Worca wrote it\n');
  for (const [at, run] of [[join(src, 'skill'), 'exit 0\n'], [join(root, 'skill'), 'exit 1\n']]) { mkdirSync(at); writeFileSync(join(at, 'run.sh'), run, { mode: 0o755 }); }
  writeFileSync(join(src, 'skill', 'empty'), '');            // the size of a pipe: the bytes are compared
  execFileSync('mkfifo', [join(root, 'skill', 'empty')]);
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'agents.md'), `${claudeMdFenceBegin('run00006')}\nedited by the agent\n${CLAUDE_MD_FENCE_END}\n`);
  symlinkSync(join('docs', 'agents.md'), join(root, 'CLAUDE.md'));
  execFileSync('mkfifo', [join(root, 'PIPE.md')]);
  const source = join(src, 'section.md');
  const rescue = rescueModifiedMounts({ baseDir: root, pipelineDir, scope: 'runRoot', pipelineId: 'run00006', entries: [
    { path: 'skill', source: join(src, 'skill'), kind: 'skill' },
    { path: 'CLAUDE.md', source, kind: 'claudeMdSection' },
    { path: 'PIPE.md', source, kind: 'claudeMdSection' },
  ] });
  let timer;
  try {
    const warnings = await Promise.race([rescue, new Promise((r) => { timer = setTimeout(r, 3000, 'still waiting on a pipe'); })]);
    assert.equal(warnings.length, 2, String(warnings));
    assert.match(warnings[0], /rescued the 2 changed file\(s\) .*\(not copied: .*`empty`\)/);
    assert.match(warnings[1], /modified the worca-cc CLAUDE\.md section/);
  } finally {
    clearTimeout(timer);
    for (const p of [join(root, 'skill', 'empty'), join(root, 'PIPE.md')]) closeSync(openSync(p, constants.O_RDWR | constants.O_NONBLOCK));   // lets a reader that did wait go
  }
  const kept = join(pipelineDir, 'stray', 'runRoot');
  assert.equal(lstatSync(join(kept, 'skill', 'run.sh')).mode & 0o777, 0o755);
  assert.equal(readFileSync(join(kept, 'CLAUDE.md'), 'utf8'), 'edited by the agent\n');
});

test('a mount rescued twice (a pause, then the end of the run) keeps its links both times', LINKS, async () => {
  const src = tmpDir('worca-run-manifest-src-');
  const root = tmpDir('worca-run-manifest-');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  for (const at of [join(src, 'skill'), join(root, 'skill')]) { mkdirSync(at); writeFileSync(join(at, 'SKILL.md'), 'as Worca wrote it\n'); }
  const link = join(root, 'skill', 'latest');
  const entries = [{ path: 'skill', source: join(src, 'skill'), kind: 'skill' }];
  for (const target of ['one.md', 'two.md']) {
    rmSync(link, { force: true });
    symlinkSync(target, link);
    const [w] = await rescueModifiedMounts({ baseDir: root, pipelineDir, scope: 'runRoot', pipelineId: 'run00007', entries });
    assert.match(w, /rescued the 1 changed file\(s\)/);
    assert.doesNotMatch(w, /not copied/);
    assert.equal(readlinkSync(join(pipelineDir, 'stray', 'runRoot', 'skill', 'latest')), target);
  }
});
