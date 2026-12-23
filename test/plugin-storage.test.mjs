// test/plugin-storage.test.mjs — the plugin storage report and cleanup (marketplace housekeeping, Part B).
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { scanPluginStorage, cleanPluginStorage } from '../src/core/plugin-storage.mjs';
import { pluginsRoot, writePluginsLock } from '../src/core/plugins-lock.mjs';
import { writeMarketplaces } from '../src/core/marketplaces.mjs';
import { repoCacheDir, repoSnapshotRoot } from '../src/core/plugin-repo.mjs';
import { worcaHome } from '../src/core/projects.mjs';

useTempHome(after);
const scratch = tmpDir('worca-cc-plugin-storage-');
after(() => rmSync(scratch, { recursive: true, force: true }));

const SHA = 'a'.repeat(40);
const USED_URL = 'https://example.com/acme/used';
const SECRET_URL = 'https://user:hunter2pass@example.com/acme/private';
const put = (p, text = 'x'.repeat(100)) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); };
const cache = (url, { origin = url, kind = 'git' } = {}) => {
  const dir = kind === 'git' ? repoCacheDir(url) : repoSnapshotRoot(url);
  put(join(dir, 'objects', 'blob'));
  if (kind === 'git') put(join(dir, 'config'), `[core]\n\tbare = true\n[remote "origin"]\n\turl = ${origin}\n`);
  return dir;
};

beforeEach(() => {
  rmSync(pluginsRoot(), { recursive: true, force: true });
  rmSync(join(worcaHome(), 'runs'), { recursive: true, force: true });
  mkdirSync(pluginsRoot(), { recursive: true });
  writePluginsLock({});
  writeMarketplaces({ seededBuiltin: true, marketplaces: {} });
});

function install(name, { revs = ['aaaaaaa', 'bbbbbbb'], current = 'aaaaaaa', pinned = SHA, repo = USED_URL } = {}) {
  for (const r of revs) put(join(pluginsRoot(), name, 'versions', r, 'file'));
  symlinkSync(join(pluginsRoot(), name, 'versions', current), join(pluginsRoot(), name, 'current'));
  const lock = JSON.parse(readFileSync(join(pluginsRoot(), 'plugins.lock.json'), 'utf8'));
  lock[name] = { repo, subdir: '', pinnedSha: pinned, version: '1.0.0', enabled: true };
  writePluginsLock(lock);
}

test('report: caches in use (also when only .git differs) and unused, trash, tree and unusual stems; sizes; no folder names', async () => {
  install('alpha');
  cache(USED_URL);
  writeMarketplaces({ seededBuiltin: true, marketplaces: { m1: { id: 'm1', name: 'Acme', url: `${USED_URL}.git`, plugins: [] } } });
  const stray = join(pluginsRoot(), '.cache', 'whatever-stem.git');
  put(join(stray, 'objects', 'blob'));
  put(join(stray, 'config'), '[remote "origin"]\n\turl = https://example.com/gone/repo\n');
  put(join(pluginsRoot(), '.cache', 'old-1234.git.trash-ab12', 'blob'));
  put(join(pluginsRoot(), '.cache', 'snap.tree', 'sha', 'f'));
  put(join(pluginsRoot(), '.cache', 'note.txt'));
  const r = await scanPluginStorage();
  assert.equal(r.caches.length, 4);
  const used = r.caches.filter((c) => c.inUse);
  assert.equal(used.length, 1);
  assert.deepEqual(used[0].usedBy.sort(), ['marketplace Acme', 'plugin alpha']);
  assert.equal(r.caches.filter((c) => c.deletable).length, 3);
  assert.ok(r.caches.every((c) => /^[0-9a-f]{12}$/.test(c.id) && c.bytes > 0));
  assert.deepEqual(r.versions.map((v) => [v.id, v.deletable]), [['alpha/bbbbbbb', true]]);
  assert.equal(r.totals.cleanableBytes, r.caches.filter((c) => c.deletable).reduce((n, c) => n + c.bytes, 0) + r.versions[0].bytes);
  const text = JSON.stringify(r);
  for (const c of ['whatever-stem', 'trash-ab12', basename(repoCacheDir(USED_URL))]) assert.ok(!text.includes(c), `no folder name: ${c}`);
});

test('clean removes unused caches and old versions only; current, the pin and a version a run names stay', async () => {
  install('alpha', { revs: ['aaaaaaa', 'bbbbbbb', 'ccccccc', 'ddddddd'], current: 'aaaaaaa', pinned: `${'b'.repeat(7)}${'0'.repeat(33)}` });
  cache(USED_URL);
  const dead = cache('https://example.com/acme/dead');
  put(join(worcaHome(), 'runs', 'r1', 'mcp.json'), JSON.stringify({ cmd: join(pluginsRoot(), 'alpha', 'versions', 'ccccccc', 'srv.js') }));
  const r = await scanPluginStorage();
  assert.deepEqual(r.versions.map((v) => [v.rev, v.deletable, v.reason]),
    [['bbbbbbb', false, 'the pinned version'], ['ccccccc', false, 'in use by a run'], ['ddddddd', true, null]]);
  const out = await cleanPluginStorage({ caches: true, versions: true });
  assert.deepEqual(out.failed, []);
  assert.deepEqual(out.deleted.map((d) => d.kind).sort(), ['cache', 'version']);
  assert.ok(existsSync(repoCacheDir(USED_URL)));
  assert.ok(!existsSync(dead));
  assert.ok(existsSync(join(pluginsRoot(), 'alpha', 'versions', 'aaaaaaa')));
  assert.ok(existsSync(join(pluginsRoot(), 'alpha', 'versions', 'bbbbbbb')));
  assert.ok(existsSync(join(pluginsRoot(), 'alpha', 'versions', 'ccccccc')));
  assert.ok(!existsSync(join(pluginsRoot(), 'alpha', 'versions', 'ddddddd')));
  assert.ok(out.freedBytes > 0);
});

test('items: in use, unknown and malformed refuse everything; an item that became used after the report is refused', async () => {
  const dead = cache('https://example.com/acme/dead');
  const other = cache('https://example.com/acme/other');
  cache(USED_URL);
  install('alpha');
  const r = await scanPluginStorage();
  const id = (u) => r.caches.find((c) => c.url === u).id;
  const deadId = id('https://example.com/acme/dead');
  const usedId = id(USED_URL);
  await assert.rejects(cleanPluginStorage({ items: [{ kind: 'cache', id: deadId }, { kind: 'cache', id: usedId }] }), { code: 'IN_USE' });
  await assert.rejects(cleanPluginStorage({ items: [{ kind: 'cache', id: deadId }, { kind: 'cache', id: 'nope' }] }), { code: 'NOT_FOUND' });
  await assert.rejects(cleanPluginStorage({ items: [{ kind: 'cache', id: deadId }, { kind: 'version', id: 'x' }] }), { code: 'BAD_REQUEST' });
  assert.ok(existsSync(dead) && existsSync(other), 'a refused list deletes nothing');
  writeMarketplaces({ seededBuiltin: true, marketplaces: { m: { id: 'm', name: 'M', url: 'https://example.com/acme/dead', plugins: [] } } });
  await assert.rejects(cleanPluginStorage({ items: [{ kind: 'cache', id: deadId }] }), { code: 'IN_USE' });
  const ok = await cleanPluginStorage({ items: [{ kind: 'cache', id: id('https://example.com/acme/other') }] });
  assert.equal(ok.deleted.length, 1);
  assert.ok(!existsSync(other));
});

test('corrupt lock or registry, and a missing lock beside installed folders: refused, files intact', async () => {
  cache('https://example.com/acme/dead');
  writeFileSync(join(pluginsRoot(), 'plugins.lock.json'), '{oops');
  await assert.rejects(scanPluginStorage(), { code: 'STATE_UNREADABLE' });
  await assert.rejects(cleanPluginStorage({ caches: true }), { code: 'STATE_UNREADABLE' });
  assert.equal(readFileSync(join(pluginsRoot(), 'plugins.lock.json'), 'utf8'), '{oops');
  writePluginsLock({});
  writeFileSync(join(pluginsRoot(), 'marketplaces.json'), 'nope');
  await assert.rejects(scanPluginStorage(), { code: 'STATE_UNREADABLE' });
  writeMarketplaces({ seededBuiltin: true, marketplaces: {} });
  rmSync(join(pluginsRoot(), 'plugins.lock.json'));
  mkdirSync(join(pluginsRoot(), 'zed', 'current'), { recursive: true });
  await assert.rejects(cleanPluginStorage({ caches: true }), { code: 'STATE_UNREADABLE' });
  assert.ok(existsSync(repoCacheDir('https://example.com/acme/dead')));
});

test('links: a .cache linked outside, a linked version and a leftover current → dev folder never delete anything outside', async () => {
  const outside = join(scratch, 'outside');
  put(join(outside, 'keep.txt'));
  install('alpha');
  symlinkSync(join(outside), join(pluginsRoot(), 'alpha', 'versions', 'linked'));
  mkdirSync(join(pluginsRoot(), 'ghost', 'data'), { recursive: true });
  symlinkSync(outside, join(pluginsRoot(), 'ghost', 'current'));
  const r = await scanPluginStorage();
  assert.equal(r.versions.find((v) => v.rev === 'linked')?.deletable, false);
  const out = await cleanPluginStorage({ versions: true, leftovers: true });
  assert.deepEqual(out.failed, []);
  assert.ok(existsSync(join(outside, 'keep.txt')), 'the dev folder survives');
  assert.ok(!existsSync(join(pluginsRoot(), 'ghost')));
  assert.ok(existsSync(join(pluginsRoot(), 'alpha', 'versions', 'linked')));
  // a .cache that is itself a link elsewhere
  rmSync(join(pluginsRoot(), '.cache'), { recursive: true, force: true });
  const elsewhere = join(scratch, 'elsewhere-cache');
  put(join(elsewhere, 'x.git', 'config'), '[remote "origin"]\n\turl = https://example.com/x/y\n');
  symlinkSync(elsewhere, join(pluginsRoot(), '.cache'));
  const r2 = await scanPluginStorage();
  assert.ok(r2.caches.every((c) => !c.deletable && /outside/.test(c.reason)));
  await cleanPluginStorage({ caches: true });
  assert.ok(existsSync(join(elsewhere, 'x.git', 'config')));
});

test('leftovers: counted, deleted with confirm-free API; trash and unusual stems are listed and deleted; dry run changes nothing', async () => {
  mkdirSync(join(pluginsRoot(), 'ghost', 'data'), { recursive: true });
  writeFileSync(join(pluginsRoot(), 'ghost', 'data', 'secrets.json'), JSON.stringify({ $format: 'profiles/1', profiles: { default: { token: 'SECRET-VALUE-123' } } }));
  writeFileSync(join(pluginsRoot(), 'ghost', 'data', 'config.json'), '{}');
  put(join(pluginsRoot(), '.cache', 'z.git.trash-0a0a', 'blob'));
  const r = await scanPluginStorage();
  assert.deepEqual(r.leftovers.map((l) => [l.plugin, l.secrets, l.hasConfig, l.hasFolder]), [['ghost', 1, true, true]]);
  assert.ok(!JSON.stringify(r).includes('SECRET-VALUE-123'));
  const dry = await cleanPluginStorage({ caches: true, leftovers: true, dryRun: true });
  assert.equal(dry.deleted.length, 2);
  assert.ok(existsSync(join(pluginsRoot(), 'ghost')));
  const out = await cleanPluginStorage({ caches: true, leftovers: true });
  assert.equal(out.deleted.length, 2);
  assert.ok(!existsSync(join(pluginsRoot(), 'ghost')) && !existsSync(join(pluginsRoot(), '.cache', 'z.git.trash-0a0a')));
});

test('a URL with credentials appears nowhere in the report or in error text', async () => {
  cache(SECRET_URL);
  const r = await scanPluginStorage();
  const text = JSON.stringify(r);
  assert.ok(!text.includes('hunter2pass'));
  assert.ok(r.caches[0].url.includes('***@'));
  const folder = basename(repoCacheDir(SECRET_URL));
  assert.ok(!text.includes(folder));
});

test('leftovers by id: one that appears after the list is never deleted, and a listed one that vanished refuses the whole list', async () => {
  for (const n of ['ghost', 'late']) mkdirSync(join(pluginsRoot(), n, 'data'), { recursive: true });
  const listed = [{ kind: 'leftover', id: 'ghost' }];
  // `late` stands for a plugin removed (data kept) between the confirm and the delete: it was never listed.
  const out = await cleanPluginStorage({ items: listed });
  assert.deepEqual(out.deleted.map((d) => d.id), ['ghost']);
  assert.ok(existsSync(join(pluginsRoot(), 'late')), 'the unlisted leftover is untouched');
  const again = await cleanPluginStorage({ items: listed }).catch((e) => e);
  assert.equal(again.code, 'NOT_FOUND', 'a listed leftover that is gone refuses the list');
  assert.ok(existsSync(join(pluginsRoot(), 'late')));
});
