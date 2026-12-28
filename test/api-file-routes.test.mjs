import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { startLiveApp } from './helpers/live-app.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { recordArtifact } from '../src/core/artifacts.mjs';
import { snapshotAskFiles } from '../src/core/ask-files.mjs';
import { addAttachment, appendMessage, attachmentPath, createThread } from '../src/core/ask/store.mjs';
import { addProject } from '../src/core/projects.mjs';

useTempHome(after);
const { ask } = await startLiveApp(after);

const PRIVATE = 'private-to-this-person';
const shipped = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').slice(0, 200);

function folderWithPrivateNeighbours(folder) {
  writeFileSync(join(folder, 'good.txt'), 'good');
  writeFileSync(join(folder, 'unlisted.txt'), PRIVATE);
  writeFileSync(join(folder, '..', 'private.txt'), PRIVATE);
  symlinkSync(join(folder, '..', 'private.txt'), join(folder, 'link-out.txt'));
}

test('no file route leaves its folder', { skip: process.platform === 'win32' && 'needs links' }, async () => {
  const repo = realpathSync(templateRepo('files', { into: join(tmpDir('worca-cc-files-'), 'repo'), files: { 'a.txt': 'a' }, user: true }));
  folderWithPrivateNeighbours(repo);
  rmSync(join(repo, 'unlisted.txt'));
  appendFileSync(join(repo, '.git', 'config'), `# ${PRIVATE}\n`);
  const project = await addProject({ name: 'files', path: repo });

  const { id, key, dir } = await seedPipeline(repo, { title: 'files', status: 'done' });
  folderWithPrivateNeighbours(dir);
  for (const rel of ['good.txt', 'link-out.txt', '../private.txt']) recordArtifact(id, 'result', rel);
  mkdirSync(join(dir, 'work'));
  writeFileSync(join(dir, 'work', 'a.txt'), 'good');
  await snapshotAskFiles({ refs: [{ path: 'data.a', rel: 'a.txt', accept: [] }], roots: [join(dir, 'work')], destDir: join(dir, 'ask-files', 'ask1') });
  writeFileSync(join(dir, 'ask-files', 'private.txt'), PRIVATE);

  const thread = createThread({ title: 'files' }).id;
  const message = appendMessage(thread, { role: 'user', text: 'x' }).id;
  const [good, swapped] = ['good', 'swapped'].map((name) => addAttachment(thread, message, { name: `${name}.txt`, text: 'good' }).id);
  writeFileSync(join(dirname(attachmentPath(thread, good)), 'private.txt'), PRIVATE);
  writeFileSync(join(dirname(attachmentPath(thread, good)), '..', 'private.txt'), PRIVATE);
  const swappedFile = attachmentPath(thread, swapped);
  rmSync(swappedFile);
  symlinkSync(join(dir, 'unlisted.txt'), swappedFile);

  const climb = (name) => [`../${name}`, `%2e%2e/${name}`, `..%2F${name}`, `%2e%2e%2f${name}`, `x/../../${name}`, `..%5C${name}`];
  const planted = [...climb('private.txt'), '.git/config', 'unlisted.txt', 'link-out.txt'];
  const absolute = (folder) => encodeURIComponent(join(folder, '..', 'private.txt'));
  const tools = `scope=project&projectKey=${key}`;
  for (const [address, goodPath, badPaths, secret] of [
    [`/api/runs/${id}/artifact?rel=`, 'good.txt', [...planted, absolute(dir)], PRIVATE],
    [`/api/runs/${id}/artifact-raw/`, 'good.txt', [...planted, absolute(dir)], PRIVATE],
    [`/api/runs/${id}/ask-files/`, 'ask1/0', ['ask1/private.txt', 'ask1/..%2Fprivate.txt', '..%2F/unlisted.txt', '..%2Fask1/0', '../unlisted.txt'], PRIVATE],
    [`/api/ask/threads/${thread}/attachments/`, good, [...climb('private.txt'), 'private.txt', swapped], PRIVATE],
    [`/api/tools/file?${tools}&path=`, 'good.txt', [...planted, absolute(repo)], PRIVATE],
    [`/api/tools/raw/${encodeURIComponent(tools)}/`, 'good.txt', [...planted, absolute(repo)], PRIVATE],
    ['/src/shared/', 'is.mjs', climb('core/db.mjs'), shipped('src/core/db.mjs')],
    ['/vendor/hljs/languages/', 'json.min.js', [...climb('core.min.js'), ...climb('../package.json')], '"@highlightjs/cdn-assets"'],
    ['/', 'app.js', [...climb('server.mjs'), ...climb('../package.json')], shipped('ui/server.mjs')],
  ]) {
    assert.equal((await ask('GET', address + goodPath)).status, 200, address + goodPath);
    for (const bad of badPaths) {
      const r = await ask('GET', address + bad);
      assert.ok(!r.text.includes(secret), `${address}${bad} shows a private file`);
      // Why: Any address that is no file and no API gets the app page itself.
      if (address !== '/') assert.ok(r.status >= 400 && r.status < 500, `${address}${bad}: ${r.status}`);
    }
  }
});
