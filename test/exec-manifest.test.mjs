import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';
import { createScopeWatch, writeExecManifest } from '../src/core/graph/exec-manifest.mjs';

const home = useTempHome(after, 'worca-exec-manifest-');
const base = tmpDir('worca-exec-manifest-scope-');
const runRoot = join(base, 'elsewhere', 'abc12345');
const store = join(base, 'store', 'proj-1');
const pipe = join(store, 'pipelines', '06-11-26-quieter-8c0801a5');
const ctx = { projectDir: join(runRoot, 'repos', 'proj-1'), runRoot, pipelineDir: pipe, pipelineId: '06-11-26-quieter-8c0801a5', nodeId: 'n_impl', executionId: 'x:n_impl:1' };
const SID = '0b6f2c1e-1111-4222-8333-944455556666';
const read = (file_path) => ({ name: 'Read', input: { file_path } });
const classify = (p) => {
  const w = createScopeWatch(ctx);
  w.observe({ type: 'tool', calls: [read(p)] });
  const r = w.result({ sessionId: SID });
  return { notable: r.notable.find((x) => x.path === p), expected: r.expected.find((x) => x.path === p) };
};

test('a file in this project\'s store is expected: own-store', () => {
  assert.equal(classify(join(store, 'memory', 'project', 'x.md')).expected?.why, 'own-store');
  assert.equal(classify(join(store, 'plans', 'older-plan-v3.md')).notable?.cross, undefined, 'another run\'s plan stays notable');
  assert.ok(classify(join(store, 'plans', 'older-plan-v3.md')).notable);
});

test('another run\'s pipeline folder stays cross; another project\'s store is plain notable', () => {
  const other = classify(join(store, 'pipelines', '06-11-26-other-11111111', 'plan.md'));
  assert.equal(other.notable?.cross, true);
  const sibling = classify(join(base, 'store', 'proj-2', 'plans', 'y.md'));
  assert.ok(sibling.notable && !sibling.notable.cross && !sibling.expected);
});

test('the runs folder follows WORCA_HOME, whatever the run root is', () => {
  const p = join(home, '.worca-cc', 'runs', 'other', 'f.txt');
  const r = classify(p);
  assert.equal(r.notable?.cross, true);
});

test('a search over the folder of all runs is on record as another run\'s, also when the step had only listed that folder before', () => {
  const runs = join(base, 'home', 'runs');
  const w = createScopeWatch({ ...ctx, projectDir: join(runs, 'abc12345', 'repos', 'proj-1'), runRoot: join(runs, 'abc12345') });
  w.observe({ type: 'tool', calls: [{ name: 'LS', input: { path: runs } }] });
  assert.deepEqual(w.result({ sessionId: SID }).notable, [], 'a listing alone is no notice');
  w.observe({ type: 'tool', calls: [{ name: 'Grep', input: { pattern: 'x', path: runs } }] });
  assert.deepEqual(w.result({ sessionId: SID }).notable.map((x) => [x.path, x.cross]), [[runs, true]]);
});

test('the run log never shows a value of the settings a step ran with: they can hold a key', async () => {
  const pipelineDir = tmpDir('worca-exec-manifest-log-');
  const value = ['not', 'for', 'the', 'log'].join('-');
  await writeExecManifest({ pipelineDir }, { opts: { extraSettings: { env: { TOKEN: value } } } });
  const text = readFileSync(join(pipelineDir, 'executions.ndjson'), 'utf8');
  assert.match(JSON.parse(text).settings.worca, /^[0-9a-f]{64}$/);
  assert.ok(!text.includes(value));
});

test('a Worca home typed in another spelling: the run\'s own files are not outside, and another run\'s stay cross', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-exec-manifest-typed-');
  const top = join(disk, '.worca-cc');
  mkdirSync(join(top, 'runs', 'abc12345'), { recursive: true }); mkdirSync(join(disk, 'Shop'));
  for (const { how, path } of typed) {
    await withEnv({ WORCA_HOME: path }, async () => {
      const at = join(path, '.worca-cc');
      const mine = { ...ctx, projectDir: join(path, 'Shop'), runRoot: join(at, 'runs', 'abc12345'), pipelineDir: join(at, 'store', 'proj-1', 'pipelines', 'p1'),
        outputs: { plan: { path: join(at, 'store', 'proj-1', 'plans', 'mine.md') } } };
      const w = createScopeWatch(mine);
      for (const dir of [disk, path]) w.observe({ type: 'tool', calls: [read(join(dir, 'Shop', 'a.mjs'))] });
      for (const home of [top, at]) {
        w.observe({ type: 'tool', calls: ['runs/abc12345/repos/a.mjs', 'store/proj-1/plans/mine.md', 'store/proj-1/plans/other.md', 'runs/other/f.txt'].map((p) => read(join(home, ...p.split('/')))) });
      }
      const { notable } = w.result({ sessionId: SID });
      assert.deepEqual(notable.map((x) => [x.path, x.cross ?? false]), [[join(at, 'store', 'proj-1', 'plans', 'other.md'), false], [join(at, 'runs', 'other', 'f.txt'), true]], how);
    });
  }
});

test('a temp folder and a Claude folder typed in another spelling: the run\'s own session is expected, another session\'s files stay cross', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-exec-manifest-session-');
  const other = SID.replace('0b6f', '1b6f');
  for (const { how, path } of typed) {
    await withEnv({ TMPDIR: path, CLAUDE_CONFIG_DIR: path }, async () => {
      const w = createScopeWatch(ctx);
      const files = [['claude-501', 'slug'], ['projects', 'slug']].map((at) => (sid) => join(disk, ...at, sid, 'f.txt'));
      w.observe({ type: 'tool', calls: files.flatMap((f) => [read(f(SID)), read(f(other))]) });
      const { notable, expected } = w.result({ sessionId: SID });
      assert.deepEqual([expected.map((x) => x.why).sort(), notable.map((x) => x.cross)], [['own-scratch', 'own-session'], [true, true]], how);
    });
  }
});

test('a link an agent put in place of a folder of its run: what it reads behind it is on record', { skip: process.platform === 'win32' && 'links' }, () => {
  const top = tmpDir('worca-exec-manifest-link-'); const out = tmpDir('worca-exec-manifest-out-');
  const runRoot = join(top, 'runs', 'abc12345');
  mkdirSync(join(runRoot, 'repos'), { recursive: true });
  for (const name of ['repos/m', 'memory']) symlinkSync(out, join(runRoot, name));
  const w = createScopeWatch({ ...ctx, projectDir: join(runRoot, 'repos', 'm'), runRoot, memoryMount: join(runRoot, 'memory'), repos: [{ dir: join(runRoot, 'repos', 'm') }] });
  const secret = join(realpathSync(out), 'secret.txt');
  w.observe({ type: 'tool', calls: [read(secret), read(join(runRoot, 'repos', 'm', 'a.mjs'))] });
  const all = w.result({ sessionId: SID });
  assert.deepEqual([...all.notable, ...all.expected].map((x) => x.path), [secret]);
});

test("a settings-free spawn's manifest says so; any other manifest is unchanged", async () => {
  const { readFileSync } = await import('node:fs');
  const { writeExecManifest, EXEC_MANIFEST_FILE } = await import('../src/core/graph/exec-manifest.mjs');
  const dir = tmpDir('worca-exec-manifest-mode-');
  const mctx = { pipelineDir: dir, projectDir: dir, nodeId: 'n', executionId: 'x:n:1' };
  const lines = async (opts) => {
    await writeExecManifest(mctx, { opts, prompt: 'p', systemPrompt: 's' });
    const all = readFileSync(join(dir, EXEC_MANIFEST_FILE), 'utf8').trim().split('\n');
    return JSON.parse(all[all.length - 1]);
  };
  const plain = await lines({});
  assert.equal('noCheckoutSettings' in plain.settings, false);
  const free = await lines({ noCheckoutSettings: true, noSettingSources: true });
  assert.equal(free.settings.noCheckoutSettings, true);
  assert.notEqual(free.settings.worca, plain.settings.worca);
  assert.equal((await lines({ noCheckoutSettings: false })).settings.worca, plain.settings.worca);
});
