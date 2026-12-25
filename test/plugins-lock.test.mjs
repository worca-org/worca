// test/plugins-lock.test.mjs — plugin path helpers + plugins.lock.json IO (spec §5).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import {
  pluginsRoot, pluginDir, pluginsLockFile,
  readPluginsLock, writePluginsLock, enabledPlugins,
} from '../src/core/plugins-lock.mjs';

useTempHome(after);

test('pluginDir rejects names that could escape the plugins root', () => {
  assert.throws(() => pluginDir('../evil'), /invalid plugin name/);
  assert.throws(() => pluginDir('a/b'), /invalid plugin name/);
  assert.throws(() => pluginDir(''), /invalid plugin name/);
});

test('readPluginsLock: missing file -> {}; corrupt/non-object -> {}', () => {
  assert.deepEqual(readPluginsLock(), {});
  mkdirSync(pluginsRoot(), { recursive: true });
  writeFileSync(pluginsLockFile(), '{oops');
  assert.deepEqual(readPluginsLock(), {});
  writeFileSync(pluginsLockFile(), '[1,2]');
  assert.deepEqual(readPluginsLock(), {});
  rmSync(pluginsLockFile());   // no write goes over it
});

test('round-trip preserves entries INCLUDING unknown keys', () => {
  const lock = {
    'github-source': {
      repo: 'https://github.com/denislavprinov/maestro-plugins', subdir: 'github-source',
      pinnedSha: 'a'.repeat(40), version: '0.1.0', enabled: true,
      installedAt: '2026-07-12T10:00:00Z',
      futureField: { keep: 'me' }, // written by a newer worca-cc version — must survive
    },
  };
  writePluginsLock(lock);
  assert.deepEqual(readPluginsLock(), lock);
});

test('writePluginsLock is temp+rename atomic: no .tmp litter, valid JSON on disk', () => {
  writePluginsLock({ a: { enabled: false } });
  const files = readdirSync(pluginsRoot());
  assert.deepEqual(files.filter((f) => f.endsWith('.tmp')), []); // temp file renamed away
  assert.ok(files.includes('plugins.lock.json'));
  assert.deepEqual(JSON.parse(readFileSync(pluginsLockFile(), 'utf8')), { a: { enabled: false } });
  assert.equal(existsSync(pluginsLockFile()), true);
});

test('enabledPlugins: the names that are not switched off, sorted, in a list of the caller\'s own', () => {
  writePluginsLock({ zeta: { enabled: true }, off: { enabled: false }, alpha: {}, empty: null });
  assert.deepEqual(enabledPlugins(), ['alpha', 'zeta']);
  assert.deepEqual(enabledPlugins({ blank: true }), ['alpha', 'empty', 'zeta'], 'an entry that holds nothing, for the readers that count it');
  enabledPlugins().pop();
  assert.deepEqual(enabledPlugins(), ['alpha', 'zeta']);
  writePluginsLock({ alpha: { enabled: false } });
  assert.deepEqual(enabledPlugins(), [], 'read again after every write');
  writeFileSync(pluginsLockFile(), '{oops');
  assert.deepEqual(enabledPlugins(), []);
});
