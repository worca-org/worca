import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { _resetManifestWarnsForTests, copyRunManifestTo, readRunManifest, runManifestPath, scanStrayEntries, writeRunManifest } from '../src/core/run-manifest.mjs';

useTempHome(after);
const LINKS = { skip: process.platform === 'win32' ? 'symlinks need privileges on Windows' : false };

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

function privateFile() {
  const file = join(tmpDir('worca-run-manifest-private-'), 'credentials.json');
  writeFileSync(file, JSON.stringify({ apiToken: 'canary' }));
  return file;
}

test('what is kept of a run root never holds the target of a planted link', LINKS, async () => {
  _resetManifestWarnsForTests();
  const secret = privateFile();
  const root = tmpDir('worca-run-manifest-');
  const pipelineDir = tmpDir('worca-run-manifest-pipe-');
  symlinkSync(secret, runManifestPath(root));
  await warnsOf(async () => { assert.equal(await copyRunManifestTo(root, pipelineDir), false); });
  assert.ok(!existsSync(join(pipelineDir, 'run.json')), 'neither the text nor the link');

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

async function warnsOf(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => { lines.push(a.join(' ')); };
  try { await fn(); } finally { console.warn = orig; }
  return lines;
}

