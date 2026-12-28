import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { writeMcpPlugin } from './helpers/mcp-plugin-fixture.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { FLAGS } from '../src/shared/flags/registry.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectStorePath } from '../src/core/store.mjs';
import { addIcon, removeIcon } from '../src/core/agent-icon-store.mjs';
import { createChatContext } from '../src/core/chat/chat-context.mjs';
import { createExtensionPairing } from '../src/core/extension-pairing.mjs';
import { setFlags } from '../src/core/flags.mjs';
import { HOUSE_BRIEF_PINS_FILE, writeHouseBriefPins } from '../src/core/house-brief.mjs';
import { seedPolicyMarketplaces } from '../src/core/policy/local.mjs';
import { normalizePolicyDoc } from '../src/core/policy/registry.mjs';
import { addMarketplace, checkMarketplaceAdd, marketplacesFile, removeMarketplace, writeMarketplaces } from '../src/core/marketplaces.mjs';
import { memoryUsageRoot, recordMemoryUsage } from '../src/core/memory-usage.mjs';
import {
  createProfile, deleteProfile, writePluginConfig, writePluginState, writeTicketUpdates,
} from '../src/core/plugin-config.mjs';
import { linkPlugin, purgePluginData, setPluginEnabled, uninstallPlugin } from '../src/core/plugin-store.mjs';
import { pluginDataDir, pluginsLockFile, writePluginsLock } from '../src/core/plugins-lock.mjs';
import { awayPeopleFile, setAskWeb, setNetworkProxy, setOnboardingPrefs, setPersonNightModeToggle, setTheme, settingsFile } from '../src/core/settings.mjs';
import { writeSidecarSettings } from '../src/egress/store.mjs';

process.env.WORCA_AWAY_PER_PERSON = '1';
useTempHome(after);
const sidecar = tmpDir('worca-damaged-sidecar-');
const folder = tmpDir('worca-damaged-market-');
const plugin = writeMcpPlugin(tmpDir('worca-damaged-plugin-'), { name: 'other', mcpServers: {} });

const PLUGIN = 'acme-tools';
const SCHEMA = [{ key: 'site', type: 'text', label: 'Site' }, { key: 'token', type: 'text', label: 'Token', secret: true }];
const data = (name) => join(pluginDataDir(PLUGIN), name);
const market = (url) => ({ seededBuiltin: true, marketplaces: { a: { id: 'a', url, name: 'A', plugins: [], warnings: [], lastSync: null, addedAt: 'now' } } });
const POLICY = [{ slug: 'acme/gateway', doc: normalizePolicyDoc({ schema: 1, fields: { 'plugins.marketplaces': { kind: 'default', value: ['acme/more'] } } }) }];
const icon = (name, d) => addIcon({ name, markup: `<svg viewBox="0 0 24 24"><path d="${d}" fill="none" stroke="currentColor"/></svg>` });
const chat = () => createChatContext();
const pair = async (origin, act) => {
  const p = createExtensionPairing({ file: () => join(worcaHome(), 'extension-pairings.json') });
  if (act === 'revoke') return p.revoke('ext_1');
  return p.resolve(p.request({ origin, name: 'X', browser: 'chrome' }).requestId, 'approve');
};
const EXT = (c) => `chrome-extension://${c.repeat(32)}`;
const flag = async (patch) => {
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try { return await setFlags(patch); } finally { delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; }
};
const used = (file, note) => recordMemoryUsage([{ file, note, signal: 'read' }]);

const STORES = [
  ['the settings', settingsFile, () => setTheme('dark'), [
    ['a setting', () => setTheme('light')],
    ['a nested setting', () => setAskWeb({ enabled: false, allowedDomains: [] })],
    ['a flag', () => flag({ [FLAGS[0].key]: null })],
    ['what the start itself writes', () => setOnboardingPrefs({ setupChecked: true })],
    ['the company proxy', () => setNetworkProxy({ noProxy: 'acme.example' })],
  ]],
  ['the Away switches', awayPeopleFile, () => setPersonNightModeToggle('ada@acme.dev', 'on'), [
    ['another person\'s switch', () => setPersonNightModeToggle('bob@acme.dev', 'on')],
  ]],
  ['the installed plugins', pluginsLockFile, () => writePluginsLock({ [PLUGIN]: { enabled: true } }), [
    ['turning one off', () => setPluginEnabled(PLUGIN, false)],
    ['removing one', () => uninstallPlugin(PLUGIN)],
    ['deleting the data of one', () => purgePluginData(PLUGIN)],
    ['linking a folder', () => linkPlugin('other', plugin)],
    ['a write of the whole file', () => writePluginsLock({})],
  ]],
  ['the marketplaces', marketplacesFile, () => writeMarketplaces(market('https://github.com/o/r')), [
    ['adding one, before anything is fetched', () => checkMarketplaceAdd('https://github.com/o/r2')],
    ['adding one', () => addMarketplace(folder)],
    ['removing one', () => removeMarketplace('a')],
    ['adding what a team policy asks for', () => seedPolicyMarketplaces(POLICY, { add: async (url) => ({ id: 'x', url }) })],
  ]],
  ['the shared icons', () => join(worcaHome(), 'agent-icons', 'index.json'), () => icon('one', 'M1 1h9'), [
    ['adding one', () => icon('two', 'M2 2h9')],
    ['removing one', () => removeIcon('ci_000000000000')],
  ]],
  ['a plugin\'s settings', () => data('config.json'), () => writePluginConfig(PLUGIN, SCHEMA, { site: 'a' }), [
    ['saving them', () => writePluginConfig(PLUGIN, SCHEMA, { site: 'b' })],
  ]],
  ['a plugin\'s keys', () => data('secrets.json'), () => writePluginConfig(PLUGIN, SCHEMA, { token: 'k-1' }), [
    ['saving one', () => writePluginConfig(PLUGIN, SCHEMA, { token: 'k-2' })],
    ['removing a profile', () => deleteProfile(PLUGIN, 'team')],
  ]],
  ['a plugin\'s profiles', () => data('profiles.json'), () => createProfile(PLUGIN, 'team', 'Team'), [
    ['adding one', () => createProfile(PLUGIN, 'home', 'Home')],
    ['removing one', () => deleteProfile(PLUGIN, 'team')],
  ]],
  ['a plugin\'s state', () => data('state.json'), () => writePluginState(PLUGIN, { cursor: 1 }), [
    ['its next step', () => writePluginState(PLUGIN, { cursor: 2 }, 'team')],
  ]],
  ['a plugin\'s ticket updates', () => data('ticket-updates.json'), () => writeTicketUpdates(PLUGIN, 'default', 's1', { on: true }), [
    ['another source\'s', () => writeTicketUpdates(PLUGIN, 'default', 's2', { on: true })],
  ]],
  ['the paired browsers', () => join(worcaHome(), 'extension-pairings.json'), () => pair(EXT('a')), [
    ['pairing another one', () => pair(EXT('b'))],
    ['ending a pairing', () => pair(null, 'revoke')],
  ]],
  ['what each chat was told', () => join(worcaHome(), 'chat-context.json'), () => chat().set('slack:1', { active_project: 'p' }), [
    ['another chat\'s project', () => chat().set('slack:2', { active_project: 'q' })],
    ['a muted message', () => chat().incrementMuted('slack:1')],
  ]],
  ['a project\'s pinned lines', () => join(projectStorePath('p-1'), HOUSE_BRIEF_PINS_FILE), () => writeHouseBriefPins('p-1', ['keep me']), [
    ['new pins', () => writeHouseBriefPins('p-1', ['new'])],
  ]],
  ['how often notes are used', () => join(memoryUsageRoot(), 'global.json'), () => used('global', 'global:a'), [
    ['the next count', () => used('global', 'global:b')],
  ]],
  ['the sidecar\'s proxy', () => join(sidecar, 'proxy-settings.json'), () => writeSidecarSettings(sidecar, { upstream: 'http://proxy.acme.example:8080' }), [
    ['a new proxy', () => writeSidecarSettings(sidecar, { auth: 'ntlm' })],
  ]],
];

const halves = (text) => [text.slice(0, text.length >> 1), text.replace(/\}\s*$/, ',}\n'), '[]\n', 'null\n'];

test('a damaged file keeps what it holds, in every store', async () => {
  for (const [store, fileOf, fill, changes] of STORES) {
    mkdirSync(dirname(fileOf()), { recursive: true });
    await fill();
    const good = readFileSync(fileOf(), 'utf8');
    for (const [what, change] of changes) {
      for (const text of halves(good)) {
        writeFileSync(fileOf(), text);
        await assert.rejects(async () => change(), (err) => {
          assert.equal(err.code, 'JSON_UNREADABLE', `${what}: ${err.stack}`);
          assert.equal(err.file, fileOf(), what);
          return true;
        }, `${what} over ${JSON.stringify(text)}`);
        assert.equal(readFileSync(fileOf(), 'utf8'), text, `${what}: the file is left as it was`);
      }
      writeFileSync(fileOf(), good);
    }
  }
});

test('a file that cannot be opened for a moment stops the change: read as empty, the save after it would lose the rest', async (t) => {
  let locked = null;
  for (const name of ['openSync', 'readFileSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (path, ...args) => {
      if (path !== locked) return real(path, ...args);
      locked = null;
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    });
  }
  syncBuiltinESMExports();
  try {
    for (const [store, fileOf, fill, changes] of STORES) {
      await fill();
      const good = readFileSync(fileOf(), 'utf8');
      for (const [what, change] of changes) {
        locked = fileOf();
        await assert.rejects(async () => change(), { code: 'JSON_UNREADABLE' }, `${store}: ${what}`);
        assert.equal(locked, null, `${store}: ${what} read the file`);
        assert.equal(readFileSync(fileOf(), 'utf8'), good, `${store}: ${what}`);
      }
    }
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

