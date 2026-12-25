// test/damaged-json-stores.test.mjs — a JSON file Worca keeps and a person can open: one typing error in it must not cost
// what it holds. Every store that reads its file, changes it and writes it back refuses while the file cannot be read,
// leaves its bytes alone, and works again once the file is corrected. The rule itself: test/json-file.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs, { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeMcpPlugin } from './helpers/mcp-plugin-fixture.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { FLAGS } from '../src/shared/flags/registry.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectStorePath } from '../src/core/store.mjs';
import { addIcon, listIcons, removeIcon } from '../src/core/agent-icon-store.mjs';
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
import { linkPlugin, setPluginEnabled, uninstallPlugin } from '../src/core/plugin-store.mjs';
import { pluginDataDir, pluginsLockFile, writePluginsLock } from '../src/core/plugins-lock.mjs';
import {
  awayPeopleFile, getWorcaRoot, readSettings, setAskWeb, setNetworkProxy, setOnboardingPrefs, setPersonNightModeToggle, setTheme, settingsFile,
} from '../src/core/settings.mjs';
import { writeSidecarSettings } from '../src/egress/store.mjs';

process.env.WORCA_AWAY_PER_PERSON = '1';
const REPO = fileURLToPath(new URL('../', import.meta.url));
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
/** setFlags, which a test has to be allowed (HOME is this file's own). */
const flag = async (patch) => {
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try { return await setFlags(patch); } finally { delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; }
};
const used = (file, note) => recordMemoryUsage([{ file, note, signal: 'read' }]);

/** [the store, its file, what fills it, what changes it: [what a person does, the call]] */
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

/** What a person's edit can leave: half the file, a comma too many, an object where Worca wrote text or the other way. */
const halves = (text) => [text.slice(0, text.length >> 1), text.replace(/\}\s*$/, ',}\n'), '[]\n', 'null\n'];

for (const [store, fileOf, fill, changes] of STORES) {
  test(`a damaged file keeps what it holds: ${store}`, async () => {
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
  });
}

test('a file that cannot be opened for a moment stops the change: read as empty, the save after it would lose the rest', async (t) => {
  let locked = null;
  for (const name of ['openSync', 'readFileSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (path, ...args) => {
      if (path !== locked) return real(path, ...args);
      locked = null;   // only the first time: a virus scanner or a backup had it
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

test('a change that was refused is not kept in memory either', async () => {
  const file = join(worcaHome(), 'extension-pairings.json');
  rmSync(file, { force: true });
  const p = createExtensionPairing({ file: () => file });
  const { entry } = p.resolve(p.request({ origin: EXT('c'), name: 'X', browser: 'chrome' }).requestId, 'approve');
  const paired = readFileSync(file, 'utf8');
  writeFileSync(file, paired.slice(0, -4));
  assert.throws(() => p.revoke(entry.id), { code: 'JSON_UNREADABLE' });
  assert.deepEqual(p.list().paired.map((e) => e.id), [entry.id], 'still shown, so it can be ended later');
  const other = { ...JSON.parse(paired).paired[0], id: 'ext_other', origin: EXT('d') };
  writeFileSync(file, JSON.stringify({ version: 1, paired: [...JSON.parse(paired).paired, other] }));
  assert.equal(p.revoke(entry.id).id, entry.id);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).paired, [other], 'what a person changed in the file counts');
  writeFileSync(file, JSON.stringify({ version: 1, paired: [] }));
  assert.equal(p.revoke(other.id).id, other.id, 'one taken out of the file by hand: its open sockets are to be closed too');
  assert.deepEqual([p.list().paired, p.revoke(other.id)], [[], null]);

  const chats = join(worcaHome(), 'chat-context.json');
  rmSync(chats, { force: true });
  const c = chat();
  c.set('slack:9', { active_project: 'p' });
  const told = readFileSync(chats, 'utf8');
  writeFileSync(chats, told.slice(0, -4));
  assert.throws(() => c.set('slack:9', { mute_until: '2999-01-01T00:00:00.000Z' }), { code: 'JSON_UNREADABLE' });
  assert.equal(c.isMuted('slack:9'), false, 'the person was told it did not work');
  writeFileSync(chats, told.replace('"slack:9"', '"slack:8"'));
  c.set('slack:9', { active_project: 'q' });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(chats, 'utf8')).chats), ['slack:8', 'slack:9'], 'what a person changed in the file counts');
});

test('the pairings file moved away: the browsers stay paired until the next change, which still ends or replaces one, and count again once it is back', () => {
  const file = join(worcaHome(), 'extension-pairings.json');
  rmSync(file, { force: true });
  let at = Date.now();
  const p = createExtensionPairing({ file: () => file, now: () => at });
  const approve = () => {
    const { requestId, pollKey } = p.request({ origin: EXT('e'), name: 'X', browser: 'chrome' });
    return { ...p.resolve(requestId, 'approve'), token: p.poll(requestId, { origin: EXT('e'), pollKey }).body.token };
  };
  const first = approve();
  const kept = readFileSync(file, 'utf8');
  const works = (token) => p.verify(EXT('e'), token) !== null;

  rmSync(file);
  at += 6 * 60_000;
  assert.equal(works(first.token), true);
  assert.equal(fs.existsSync(file), false, 'the stamp of its last use writes no file that names nobody');
  writeFileSync(file, kept);
  at += 6 * 60_000;
  assert.equal(works(first.token), true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).paired[0].lastUsedAt, new Date(at).toISOString());

  rmSync(file);
  const second = approve();
  assert.deepEqual(second.replaced, [first.entry.id], 'the sockets of the old token are closed');
  assert.deepEqual([works(first.token), works(second.token)], [false, true]);
  rmSync(file);
  assert.equal(p.revoke(second.entry.id).id, second.entry.id);
  assert.deepEqual([works(second.token), p.list().paired], [false, []]);
});

test('a corrected file works again at once, and an empty or a missing one is a fresh start', async () => {
  for (const [store, fileOf, fill] of STORES) {
    await fill();
    const good = readFileSync(fileOf(), 'utf8');
    writeFileSync(fileOf(), good.slice(0, -4));
    await assert.rejects(async () => fill(), { code: 'JSON_UNREADABLE' }, store);
    writeFileSync(fileOf(), good);
    await fill();
    for (const empty of ['', ' \n', '\uFEFF', '{}', null]) {
      if (empty === null) rmSync(fileOf()); else writeFileSync(fileOf(), empty);
      await fill();
      assert.ok(Object.keys(JSON.parse(readFileSync(fileOf(), 'utf8'))).length, `${store} after ${JSON.stringify(empty)}`);
    }
  }
});

test('a key of the wrong shape counts as damage: what stands there is not dropped by the next change', async () => {
  const wrong = [
    ['the settings', { theme: 'dark', models: { 'my-model': { label: 'Mine' } } }],
    ['the settings', { theme: 'dark', providers: 'sk-acme-0001' }],
    ['the marketplaces', { seededBuiltin: true, marketplaces: ['https://github.com/o/r'] }],
    ['the shared icons', { icons: { ci_1: { name: 'one' } } }],
    ['the paired browsers', { version: 1, paired: { ext_1: {} } }],
    ['what each chat was told', { chats: ['slack:1'] }],
    ['a project\'s pinned lines', { pinned: 'keep me' }],
    ['how often notes are used', { schema: 2, notes: {} }],
  ];
  for (const [store, value] of wrong) {
    const [, fileOf, fill] = STORES.find(([name]) => name === store);
    const text = JSON.stringify(value);
    mkdirSync(dirname(fileOf()), { recursive: true });
    writeFileSync(fileOf(), text);
    await assert.rejects(async () => fill(), { code: 'JSON_UNREADABLE' }, store);
    assert.equal(readFileSync(fileOf(), 'utf8'), text, store);
    rmSync(fileOf());
  }
});

test('reading goes on over a damaged file, as if there was none', () => {
  for (const [, fileOf] of STORES) { mkdirSync(dirname(fileOf()), { recursive: true }); writeFileSync(fileOf(), '{"a":'); }
  assert.deepEqual(readSettings(), {});
  assert.deepEqual(listIcons(), []);
  assert.equal(chat().isMuted('slack:1'), false);
  const p = createExtensionPairing({ file: () => join(worcaHome(), 'extension-pairings.json') });
  assert.deepEqual(p.list(), { paired: [], pending: [] });
  assert.equal(p.verify(EXT('a'), 'wex_x'), null);
});

test('a byte-order mark in front is no damage: every reader passes over it, and the next save keeps the rest', async () => {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), `\uFEFF${JSON.stringify({ root: folder, theme: 'dark' })}`);
  assert.equal(getWorcaRoot(), folder);
  assert.equal(readSettings().theme, 'dark');
  await setTheme('light');
  assert.deepEqual(JSON.parse(readFileSync(settingsFile(), 'utf8')), { root: folder, theme: 'light' });
  rmSync(settingsFile());
});

test('Worca starts over a damaged settings file, says so once, and writes nothing to it', async () => {
  const home = tmpDir('worca-damaged-start-');
  const file = join(home, '.worca-cc', 'settings.json');
  const text = '{\n  "theme": "dark",\n  "providers": { "openai": { "apiKey": "sk-acme-0001" } },\n}\n';
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const env = { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_MOCK: '1', PORT: '0' };
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'ui/server.mjs'], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    const listening = new Promise((up) => {
      for (const s of [child.stdout, child.stderr]) s.on('data', (b) => { out += b; if (/listening on/.test(out)) up(true); });
      child.on('exit', () => up(false));
    });
    assert.ok(await listening, out);
    assert.equal(out.match(/settings\.json is not valid JSON \(line 4, column 1\)/g)?.length, 1, out);
    assert.match(out, /automations and their webhooks wait until settings\.json is corrected and Worca is started again/);
    assert.ok(!out.includes('sk-acme-0001'), 'never what stands in it');
    child.kill();
    await once(child, 'exit');
  } finally { child.kill('SIGKILL'); }
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('one damaged usage file costs only its own counts', async () => {
  const file = (name) => join(memoryUsageRoot(), name);
  for (const f of ['global.json', join('projects', 'p-1.json')]) rmSync(file(f), { force: true });
  mkdirSync(memoryUsageRoot(), { recursive: true });
  writeFileSync(file('global.json'), '{"schema":1,');
  await assert.rejects(recordMemoryUsage([{ file: 'global', note: 'global:a', signal: 'read' }, { file: 'p-1', note: 'project:b', signal: 'read' }]),
    { code: 'JSON_UNREADABLE' });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file(join('projects', 'p-1.json')), 'utf8')).notes), ['project:b']);
  assert.equal(readFileSync(file('global.json'), 'utf8'), '{"schema":1,');
});
