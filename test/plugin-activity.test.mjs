// test/plugin-activity.test.mjs — shared plugin work vs an exclusive storage cleanup, across processes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { withPluginActivity, withPluginStorageExclusive } from '../src/core/plugin-activity.mjs';
import { pluginsRoot } from '../src/core/plugins-lock.mjs';

const home = useTempHome(after);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('two shared operations overlap; markers are removed afterwards', async () => {
  let both = 0;
  let peak = 0;
  const op = (kind) => withPluginActivity(kind, async () => { peak = Math.max(peak, ++both); await sleep(400); both--; });
  await Promise.all([op('install'), op('sync')]);
  assert.equal(peak, 2);
  assert.deepEqual(readdirSync(join(pluginsRoot(), '.busy', 'ops')), []);
});

test('exclusive is refused beside a shared operation, naming the work; nested shared work completes inside it', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const shared = withPluginActivity('sync', async () => {
    await withPluginActivity('install', async () => {});   // nested: reuses the marker
    await held;
  });
  await sleep(50);
  await assert.rejects(withPluginStorageExclusive(async () => 'x'), (e) => e.code === 'PLUGINS_BUSY' && /a marketplace sync is in progress/.test(e.message));
  release();
  await shared;
  assert.equal(await withPluginStorageExclusive(async () => 'done'), 'done');
});

test('a dead process\'s marker is ignored', async () => {
  const dir = join(pluginsRoot(), '.busy', 'ops');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'sync-deadbeef.lock'), JSON.stringify({ pid: 2 ** 22 - 3, token: 't', at: new Date().toISOString() }));
  assert.equal(await withPluginStorageExclusive(async () => 'ok'), 'ok');
});

test('a live marker in another process refuses the cleanup', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withPluginActivity } from ${JSON.stringify(new URL('../src/core/plugin-activity.mjs', import.meta.url).href)};
    await withPluginActivity('update', () => new Promise((r) => { process.stdout.write('held\\n'); process.stdin.on('data', r); }));
  `], { env: { ...process.env, WORCA_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((r) => child.stdout.once('data', r));
  await assert.rejects(withPluginStorageExclusive(async () => 'x'), (e) => e.code === 'PLUGINS_BUSY' && /a plugin update is in progress/.test(e.message));
  child.stdin.end('go\n');
  await new Promise((r) => child.on('exit', r));
  assert.equal(await withPluginStorageExclusive(async () => 'ok'), 'ok');
});
