// test/plugin-listing.test.mjs — marketplaceStateOf / flaggedPlugins (Part A of marketplace housekeeping).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { marketplaceStateOf, marketplaceStateText, flaggedPlugins } from '../src/core/plugin-listing.mjs';
import { marketplacesOrNull, readMarketplacesStrict } from '../src/core/marketplaces.mjs';
import { readPluginsLockStrict, pluginsRoot } from '../src/core/plugins-lock.mjs';
import { listInstalledPlugins } from '../src/core/plugin-store.mjs';

useTempHome(after);
const synced = (plugins, extra = {}) => ({ id: 'm1', name: 'Mkt', lastSync: { sha: 'a'.repeat(40) }, plugins, ...extra });

test('marketplaceStateOf covers every branch', () => {
  const lock = { marketplace: 'm1' };
  assert.equal(marketplaceStateOf('a', lock, { m1: synced([{ name: 'a' }]) }), null, 'listed');
  assert.deepEqual(marketplaceStateOf('a', lock, { m1: synced([{ name: 'b' }]) }),
    { state: 'unlisted', marketplace: 'm1', marketplaceName: 'Mkt' });
  assert.equal(marketplaceStateOf('a', lock, { m1: synced([]) })?.state, 'unlisted', 'empty snapshot after a success');
  assert.equal(marketplaceStateOf('a', lock, { m1: { id: 'm1', lastSync: null, plugins: [] } }), null, 'never synced');
  assert.deepEqual(marketplaceStateOf('a', lock, {}), { state: 'marketplace-removed', marketplace: 'm1', marketplaceName: null });
  assert.equal(marketplaceStateOf('a', {}, { m1: synced([]) }), null, 'no marketplace');
  assert.equal(marketplaceStateOf('a', { marketplace: 'm1', linked: true }, {}), null, 'linked');
  assert.equal(marketplaceStateOf('a', lock, null), null, 'null registry');
  assert.equal(marketplaceStateOf('a', lock, { m1: synced([], { lastError: { message: 'x' } }) })?.state, 'unlisted', 'lastError plays no part');
  assert.match(marketplaceStateText(marketplaceStateOf('a', lock, { m1: synced([]) })), /no longer listed by marketplace Mkt/);
  assert.match(marketplaceStateText(marketplaceStateOf('a', lock, {})), /its marketplace was removed \(m1\)/);
});

test('corrupt lock or registry: flaggedPlugins throws, registry reads null, rows carry no state', () => {
  mkdirSync(pluginsRoot(), { recursive: true });
  writeFileSync(join(pluginsRoot(), 'plugins.lock.json'), JSON.stringify({ a: { marketplace: 'm1', version: '1.0.0' } }));
  writeFileSync(join(pluginsRoot(), 'marketplaces.json'), JSON.stringify({ marketplaces: { m1: synced([]) } }));
  assert.deepEqual(flaggedPlugins().map((f) => f.name), ['a']);
  assert.equal(listInstalledPlugins({ registry: marketplacesOrNull() })[0].marketplaceState.state, 'unlisted');
  assert.equal(listInstalledPlugins()[0].marketplaceState, null, 'no registry: no state');

  writeFileSync(join(pluginsRoot(), 'marketplaces.json'), '{not json');
  assert.throws(() => flaggedPlugins(), { code: 'STATE_UNREADABLE' });
  assert.throws(() => readMarketplacesStrict(), { code: 'STATE_UNREADABLE' });
  assert.equal(marketplacesOrNull(), null);
  assert.equal(listInstalledPlugins({ registry: marketplacesOrNull() })[0].marketplaceState, null);

  writeFileSync(join(pluginsRoot(), 'marketplaces.json'), '{}');
  writeFileSync(join(pluginsRoot(), 'plugins.lock.json'), '[1]');
  assert.throws(() => readPluginsLockStrict(), { code: 'STATE_UNREADABLE' });
  assert.throws(() => flaggedPlugins(), /nothing was removed/);
});

test('orphans are flagged only with includeOrphans; a missing lock beside an installed folder is refused', () => {
  writeFileSync(join(pluginsRoot(), 'plugins.lock.json'), JSON.stringify({ a: { marketplace: 'gone' }, b: { marketplace: 'm1' } }));
  writeFileSync(join(pluginsRoot(), 'marketplaces.json'), JSON.stringify({ marketplaces: { m1: synced([]) } }));
  assert.deepEqual(flaggedPlugins().map((f) => f.name), ['b']);
  assert.deepEqual(flaggedPlugins({ includeOrphans: true }).map((f) => f.name), ['a', 'b']);
  rmSync(join(pluginsRoot(), 'plugins.lock.json'));
  assert.deepEqual(readPluginsLockStrict(), {}, 'a missing lock with nothing installed is empty');
  mkdirSync(join(pluginsRoot(), 'zed', 'current'), { recursive: true });
  assert.throws(() => readPluginsLockStrict(), { code: 'STATE_UNREADABLE' });
});
