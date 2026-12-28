import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { syncSnapshot } from '../src/core/git-free/team-branch.mjs';
import { _testing as ghTesting } from '../src/core/git-free/github.mjs';
import { fakeGithub } from './helpers/fake-github.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const gh = await fakeGithub();
ghTesting.setFetch(gh.fetch);
after(() => { ghTesting.reset(); gh.close(); });
const R = '.worca-metrics/runs/2026';

test('syncSnapshot: an unsafe file name in a compare answer writes nothing outside the snapshot', async () => {
  gh.repo('acme/esc', { files: { a: '1' } });
  gh.commit('acme/esc', { branch: 'worca-metrics', orphan: true, files: { [`${R}/09/a.jsonl`]: 'A\n' } });
  const root = tmpDir('worca-gf-esc-');
  const bad = '.worca-metrics/../../esc.jsonl';
  ghTesting.setFetch(async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith('esc.jsonl')) return new Response(JSON.stringify({ type: 'file', path: bad, encoding: 'base64', content: Buffer.from('X\n').toString('base64') }), { status: 200 });
    if (!/\/compare\//.test(u.pathname)) return gh.fetch(url, init);
    const j = await (await gh.fetch(url, init)).json();
    return new Response(JSON.stringify({ ...j, files: [{ filename: bad, status: 'added' }, ...j.files] }), { status: 200 });
  });
  try {
    const dir = join(root, 'snap', 'acme~esc');
    const keep = (p) => p.startsWith('.worca-metrics/');
    await syncSnapshot('acme/esc', 'worca-metrics', dir, { keep });
    gh.commit('acme/esc', { branch: 'worca-metrics', files: { [`${R}/10/b.jsonl`]: 'B\n' } });
    assert.equal((await syncSnapshot('acme/esc', 'worca-metrics', dir, { keep })).changed, true);
    assert.deepEqual([existsSync(join(root, 'esc.jsonl')), existsSync(join(root, 'snap', 'esc.jsonl')), readFileSync(join(dir, ...`${R}/10/b.jsonl`.split('/')), 'utf8')], [false, false, 'B\n']);
  } finally { ghTesting.setFetch(gh.fetch); rmSync(root, { recursive: true, force: true }); }
});

