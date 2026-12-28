import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createThread } from '../src/core/ask/store.mjs';
import { createAskTools } from './helpers/ask-tools.mjs';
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
    await assert.rejects(() => git(args), { name: 'AskToolError' });
  }

  for (const args of [['rev-parse', ':0:.env'], ['rev-parse', 'leak:.env'], ['show', ':/.env'],
    ['rev-parse', ':(top).env'], ['log', '-L1,1:.env']]) {
    await assert.rejects(() => git(args), { name: 'AskToolError' });
  }

  const envSha = String(g(['rev-parse', 'leak:.env']).stdout).trim();
  const readmeSha = String(g(['rev-parse', 'main:README.md']).stdout).trim();
  await assert.rejects(() => git(['diff', readmeSha, envSha]), { name: 'AskToolError' });
  await assert.rejects(() => git(['diff', `${readmeSha}..${envSha}`]), { name: 'AskToolError' });
  await assert.rejects(() => git(['grep', '-n', 'PASSWORD', envSha]), { name: 'AskToolError' });
  await assert.rejects(() => git(['show', envSha]), { name: 'AskToolError' });
  g(['tag', '-a', '-m', 'a tag on a file', 'env-tag', envSha]);
  await assert.rejects(() => git(['show', 'env-tag']), { name: 'AskToolError' });
  await assert.rejects(() => git(['show', 'leak^{tree}']), { name: 'AskToolError' });
  await assert.rejects(() => git(['ls-tree', '-r', '--format=%(objectname)%(path)', 'leak']), { name: 'AskToolError' });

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
