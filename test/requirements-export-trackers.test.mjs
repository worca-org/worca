// test/requirements-export-trackers.test.mjs — which task sources can export (plans/requirements-a6-design.md D1–D3, D11):
// enabled plugin sources with a connection whose capabilities() say export; the answer cached per plugin, source and
// installed version; every source probed at once within 10 s; a failed probe remembered for a minute; the
// default connection; the reach sentences.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile } from '../src/core/plugin-config.mjs';
import { readPluginsLock, writePluginsLock } from '../src/core/plugins-lock.mjs';
import { setBinding } from '../src/core/source-bindings.mjs';
import { PluginOpError } from '../src/core/plugin-shim.mjs';
import { createFeature } from '../src/core/requirements/store.mjs';
import { EXPORT_TIMEOUT_MS, exportTrackers, exportFieldsView, linkExport, _resetExportCaches } from '../src/core/requirements/export.mjs';
import { PROBE_TIMEOUT_MS, PROBE_RETRY_MS, trackersWith, warmTrackerProbe, defaultConnection, reachReason, reachSentence,
  formatOf, DEFAULT_IMPORT_FORMAT, rulesOf, rulesFor } from '../src/core/requirements/trackers.mjs';

useTempHome(after, 'worca-req-export-trackers-');
const JIRA_DIR = fileURLToPath(new URL('../plugins/jira-source', import.meta.url));
const MOCK_DIR = fileURLToPath(new URL('./fixtures/plugins/mock-source', import.meta.url));

/** A fake callSource answering capabilities per plugin; records every call. */
function fakeCall(answers) {
  const calls = [];
  const fn = async (o) => {
    calls.push(o);
    const a = answers[o.plugin];
    if (typeof a === 'function') return a(o);
    if (a instanceof Error) throw a;
    return a;
  };
  fn.calls = calls;
  return fn;
}

before(async () => {
  await linkPlugin('jira-source', JIRA_DIR);
  await linkPlugin('mock-source', MOCK_DIR);
});

test('no profile yet: a multi-profile source is no tracker (and is not even asked)', async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { writeBack: false, export: true }, 'mock-source': { writeBack: true } });
  assert.deepEqual(await exportTrackers({ callSource }), []);
  assert.deepEqual(callSource.calls.map((c) => c.plugin), ['mock-source']);
  assert.deepEqual(callSource.calls[0].args, { inputs: {} });
});

test('a source is a tracker when capabilities say export; probed with its first profile; the answer is cached', async () => {
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  createProfile('jira-source', 'beta', 'jira.beta.test (Data Center)');
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { writeBack: false, export: true }, 'mock-source': { writeBack: true } });
  const t = await exportTrackers({ callSource });
  assert.deepEqual(t.map(({ rules, importFormat, ...row }) => row), [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira', multiProfile: true,
    profiles: [{ id: 'acme', label: 'acme.atlassian.net (Cloud)' }, { id: 'beta', label: 'jira.beta.test (Data Center)' }] }]);
  assert.deepEqual(callSource.calls.map((c) => [c.plugin, c.op, c.profile, c.timeoutMs]),
    [['jira-source', 'capabilities', 'acme', PROBE_TIMEOUT_MS], ['mock-source', 'capabilities', undefined, PROBE_TIMEOUT_MS]]);
  await exportTrackers({ callSource });
  assert.equal(callSource.calls.length, 2, 'cached for the process');
});

test('every source is probed at once, each within 10 s: a slow connector does not hold the others up (D3)', async () => {
  _resetExportCaches();
  assert.deepEqual([PROBE_TIMEOUT_MS, PROBE_RETRY_MS], [10_000, 60_000]);
  let release;
  const gate = new Promise((r) => { release = r; });
  const callSource = fakeCall({ 'jira-source': async () => { await gate; return { export: true }; }, 'mock-source': { writeBack: true } });
  const pending = exportTrackers({ callSource });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(callSource.calls.map((c) => c.plugin), ['jira-source', 'mock-source'], 'both asked before the first answered');
  release();
  assert.deepEqual((await pending).map((x) => x.plugin), ['jira-source'], "listTaskSources' order is kept");
});

test('the cache is per installed version: a new version is asked again', async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true }, 'mock-source': { writeBack: true } });
  await exportTrackers({ callSource });
  const lock = readPluginsLock();
  writePluginsLock({ ...lock, 'jira-source': { ...lock['jira-source'], version: '9.9.9' } });
  await exportTrackers({ callSource });
  assert.deepEqual(callSource.calls.filter((c) => c.plugin === 'jira-source').length, 2);
  writePluginsLock(lock);
});

test('the cache follows what is installed: an update to a new commit, a link or a re-link is asked again; an unchanged lock is not', async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true }, 'mock-source': { writeBack: true } });
  const asked = () => callSource.calls.filter((c) => c.plugin === 'jira-source').length;
  const lock = readPluginsLock();
  const linked = lock['jira-source'];
  const { linked: _wasLinked, ...unlinked } = linked;
  const installed = { ...unlinked, repo: 'https://example.test/jira.git', pinnedSha: 'a'.repeat(40) };
  writePluginsLock({ ...lock, 'jira-source': installed });
  await exportTrackers({ callSource });
  await exportTrackers({ callSource });
  assert.equal(asked(), 1, 'an unchanged lock is answered from the cache');
  writePluginsLock({ ...lock, 'jira-source': { ...installed, pinnedSha: 'b'.repeat(40) } });
  await exportTrackers({ callSource });
  assert.equal(asked(), 2, 'an update to a new commit (same version) is asked again');
  writePluginsLock({ ...lock, 'jira-source': { ...linked, installedAt: '2026-10-28T10:00:00.000Z' } });
  await exportTrackers({ callSource });
  assert.equal(asked(), 3, 'a link (same version) is asked again');
  writePluginsLock({ ...lock, 'jira-source': { ...linked, installedAt: '2026-10-28T11:00:00.000Z' } });
  await exportTrackers({ callSource });
  assert.equal(asked(), 4, 'a re-link (same version) is asked again');
  await exportTrackers({ callSource });
  assert.equal(asked(), 4, 'and then cached again');
  writePluginsLock(lock);
});

test('a missing op means no export (cached); a failed probe is remembered for a minute, then asked again; any other answer is no', async () => {
  _resetExportCaches();
  let clock = 1_000_000;
  let jira = new PluginOpError('network', 'Jira unreachable: fetch failed');
  const callSource = fakeCall({ 'jira-source': () => { if (jira instanceof Error) throw jira; return jira; },
    'mock-source': new PluginOpError('unimplemented', 'connector does not implement op "capabilities"') });
  const d = { callSource, now: () => clock };
  const asked = () => callSource.calls.filter((c) => c.plugin === 'jira-source').length;
  assert.deepEqual(await exportTrackers(d), []);
  jira = { export: true };
  clock += 30_000;
  assert.deepEqual(await exportTrackers(d), [], 'within the minute the failure stands: no export for that connection');
  assert.equal(asked(), 1, 'and the source is not asked again');
  jira = { writeBack: true, export: 'yes' };
  clock += 31_000;
  assert.deepEqual(await exportTrackers(d), [], 'export must be true, not truthy');
  assert.equal(asked(), 2, 'asked again once the minute is over');
  jira = { export: true };
  clock += 61_000;
  assert.deepEqual(await exportTrackers(d), [], 'the "no" above was cached');
  _resetExportCaches();
  assert.deepEqual((await exportTrackers(d)).map((x) => x.plugin), ['jira-source']);
  assert.equal(callSource.calls.filter((c) => c.plugin === 'mock-source').length, 2, 'unimplemented was cached until the reset');
});

test('a single-profile source that can export is one connection named after it; a disabled plugin is left out', async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true }, 'mock-source': { writeBack: true, export: true } });
  const t = await exportTrackers({ callSource });
  assert.deepEqual(t.map((x) => [x.plugin, x.name, x.multiProfile, x.profiles]), [
    ['jira-source', 'Jira', true, [{ id: 'acme', label: 'acme.atlassian.net (Cloud)' }, { id: 'beta', label: 'jira.beta.test (Data Center)' }]],
    ['mock-source', 'Mock Tasks', false, [{ id: null, label: 'Mock Tasks' }]],
  ]);
  const lock = readPluginsLock();
  writePluginsLock({ ...lock, 'mock-source': { ...lock['mock-source'], enabled: false } });
  assert.deepEqual((await exportTrackers({ callSource })).map((x) => x.plugin), ['jira-source']);
  writePluginsLock(lock);
});

test('defaultConnection (D2): the scope\'s bound profile, else the first tracker\'s first profile', () => {
  const trackers = [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira', multiProfile: true, profiles: [{ id: 'acme', label: 'a' }, { id: 'beta', label: 'b' }] },
    { plugin: 'mock-source', sourceId: 'mock', name: 'Mock Tasks', multiProfile: false, profiles: [{ id: null, label: 'Mock Tasks' }] }];
  const scope = { scopeType: 'project', scopeKey: 'shop-1' };
  assert.deepEqual(defaultConnection(scope, trackers), { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' });
  setBinding({ scopeType: 'project', scopeKey: 'shop-1', plugin: 'jira-source', sourceId: 'jira' }, 'beta');
  assert.deepEqual(defaultConnection(scope, trackers), { plugin: 'jira-source', sourceId: 'jira', profile: 'beta' });
  assert.deepEqual(defaultConnection({ scopeType: 'project', scopeKey: 'other' }, trackers.slice(1)), { plugin: 'mock-source', sourceId: 'mock', profile: null });
  assert.equal(defaultConnection(scope, []), null);
});

test('reach sentences (D11): the token, a minute, else the plugin\'s own words without the final period', () => {
  assert.equal(EXPORT_TIMEOUT_MS, 60_000);
  assert.equal(reachReason(new PluginOpError('auth', 'Jira token invalid or expired')), 'the API token was refused');
  assert.equal(reachReason(new PluginOpError('timeout', 'plugin "jira-source" op "createTicket" exceeded 60000ms (child killed)')), 'it did not answer within a minute');
  assert.equal(reachReason(new PluginOpError('network', 'Jira unreachable: fetch failed.')), 'Jira unreachable: fetch failed');
  assert.equal(reachSentence('Jira', new PluginOpError('auth', 'x')), 'Worca could not reach Jira: the API token was refused.');
});

test('A6.1 D2: one capabilities call answers export and import; a source that only imports is an import source, not an export tracker', async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true, import: true }, 'mock-source': { writeBack: true, import: true } });
  assert.deepEqual((await trackersWith('import', { callSource })).map((x) => x.plugin), ['jira-source', 'mock-source']);
  assert.deepEqual((await exportTrackers({ callSource })).map((x) => x.plugin), ['jira-source']);
  assert.equal(callSource.calls.length, 2, 'one probe per source answers both');
  _resetExportCaches();
  const truthy = fakeCall({ 'jira-source': { import: 'yes' }, 'mock-source': {} });
  assert.deepEqual(await trackersWith('import', { callSource: truthy }), [], 'import must be true, not truthy');
});

test('A6.1: import follows what is installed too: a link that adds import is asked again, and one probe still answers both', async () => {
  _resetExportCaches();
  let answer = { export: false, import: false };
  const callSource = fakeCall({ 'jira-source': () => answer, 'mock-source': {} });
  const asked = () => callSource.calls.filter((c) => c.plugin === 'jira-source').length;
  const lock = readPluginsLock();
  const linked = lock['jira-source'];
  assert.deepEqual(await trackersWith('import', { callSource }), [], 'the old connector imports nothing');
  answer = { export: true, import: true };
  assert.deepEqual(await trackersWith('import', { callSource }), [], 'an unchanged lock is answered from the cache');
  assert.equal(asked(), 1);
  writePluginsLock({ ...lock, 'jira-source': { ...linked, installedAt: '2026-10-28T12:00:00.000Z' } });
  assert.deepEqual((await trackersWith('import', { callSource })).map((x) => x.plugin), ['jira-source'], 'a re-link is asked again');
  assert.deepEqual((await exportTrackers({ callSource })).map((x) => x.plugin), ['jira-source'], 'export reads the same answer');
  assert.equal(asked(), 2, 'one probe per install answers export and import');
  writePluginsLock(lock);
});

// ---- the import key format a source declares in capabilities() (GitHub import D1) ----
const GITHUB_FORMAT = { keyPattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}#[1-9]\\d{0,9}$', keyExample: 'octo/shop#12', upperCase: false, oneProject: true };

test('formatOf: no importFormat is the Jira default (SHOP-124 ok, shop-124 ok, octo/shop#1 refused)', () => {
  for (const raw of [undefined, null, {}, 'x']) {
    const f = formatOf(raw);
    assert.deepEqual({ ...f }, { keyPattern: DEFAULT_IMPORT_FORMAT.keyPattern, keyFlags: 'i', keyExample: 'SHOP-124', upperCase: true, oneProject: false });
    assert.deepEqual(['SHOP-124', 'shop-124', 'octo/shop#1'].map((k) => f.re.test(k)), [true, true, false]);
    assert.ok(Object.isFrozen(f));
  }
  const gh = formatOf(GITHUB_FORMAT);
  assert.deepEqual({ ...gh }, { ...GITHUB_FORMAT, keyFlags: '' });
  assert.deepEqual(['octo/Shop#12', 'SHOP-124', 'octo/shop#0'].map((k) => gh.re.test(k)), [true, false, false]);
});

test('formatOf: a bad, overlong or non-string pattern falls back to the default; never throws', () => {
  for (const keyPattern of ['([', 'a'.repeat(301), 42, null, '']) {
    const f = formatOf({ ...GITHUB_FORMAT, keyPattern });
    assert.deepEqual([f.keyPattern, f.keyFlags, f.keyExample, f.upperCase], [DEFAULT_IMPORT_FORMAT.keyPattern, 'i', 'SHOP-124', true], String(keyPattern).slice(0, 10));
    assert.equal(f.oneProject, true, 'oneProject is kept: it is not about the key');
  }
  assert.equal(formatOf({ ...GITHUB_FORMAT, keyExample: 'x'.repeat(41) }).keyExample, 'SHOP-124', 'an overlong example');
  assert.equal(formatOf({ ...GITHUB_FORMAT, keyExample: 'a\nb' }).keyExample, 'SHOP-124', 'an example on two lines');
  assert.deepEqual([formatOf({ ...GITHUB_FORMAT, upperCase: 'yes', oneProject: 1 }).upperCase, formatOf({ oneProject: 1 }).oneProject], [false, false], 'only true counts');
});

test("trackersWith('import') carries the source's importFormat; a probe answer is kept", async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true, import: true }, 'mock-source': { import: true, importFormat: GITHUB_FORMAT } });
  const t = await trackersWith('import', { callSource });
  assert.deepEqual(t.map((x) => [x.plugin, x.importFormat.keyExample, x.importFormat.oneProject]), [['jira-source', 'SHOP-124', false], ['mock-source', 'octo/shop#12', true]]);
  assert.ok(t[1].importFormat.re.test('octo/shop#12'));
  assert.equal(JSON.stringify(t[1].importFormat).includes('"re"'), false, 'the compiled RegExp is not serialised');
  await trackersWith('import', { callSource });
  assert.equal(callSource.calls.length, 2, 'the format is kept with the probe answer');
  assert.equal((await trackersWith('import', { callSource }))[1].importFormat.keyExample, 'octo/shop#12');
});

// ---- the tracker-neutral rules a source declares in capabilities() (GitHub issues D3, D4) ----
const JIRA_RULES = { repoScoped: false, projectWord: 'project', ticketWord: 'ticket', shortName: null, sectionTargets: [], worcaLabel: true,
  priority: true, issueTypeOptional: false, editableTitle: false, maxText: null };
const GITHUB_RAW = { repoScoped: true, projectWord: 'repository', ticketWord: 'issue', shortName: 'GitHub',
  exportRules: { sectionTargets: ['comment', 'skip'], worcaLabel: false, priority: false, issueTypeOptional: true, editableTitle: true, maxText: 65536 } };
const GITHUB_RULES = { repoScoped: true, projectWord: 'repository', ticketWord: 'issue', shortName: 'GitHub', sectionTargets: ['comment', 'skip'],
  worcaLabel: false, priority: false, issueTypeOptional: true, editableTitle: true, maxText: 65536 };

test('T1.1 rulesOf: no declaration is today\'s Jira behaviour, frozen', () => {
  for (const raw of [undefined, null, {}, 'x', 7, { exportRules: 'x' }]) {
    const r = rulesOf(raw);
    assert.deepEqual(r, JIRA_RULES);
    assert.ok(Object.isFrozen(r));
  }
  assert.notEqual(rulesOf(undefined).sectionTargets, rulesOf(undefined).sectionTargets, 'no shared array to mutate');
});

test('T1.2 rulesOf: GitHub\'s capability normalises; junk falls back to the defaults', () => {
  assert.deepEqual(rulesOf(GITHUB_RAW), GITHUB_RULES);
  const junk = rulesOf({ repoScoped: 'yes', projectWord: '', ticketWord: 'x'.repeat(41), shortName: 7,
    exportRules: { sectionTargets: ['nope', 'skip', 3, 'skip'], worcaLabel: 'no', priority: 0, issueTypeOptional: 1, editableTitle: 'true', maxText: 999 } });
  assert.deepEqual(junk, { ...JIRA_RULES, sectionTargets: ['skip'] });
  for (const maxText of [10_000_001, 1500.5, '65536', NaN, Infinity, null]) assert.equal(rulesOf({ exportRules: { maxText } }).maxText, null, String(maxText));
  assert.deepEqual([1_000, 10_000_000].map((maxText) => rulesOf({ exportRules: { maxText } }).maxText), [1_000, 10_000_000]);
  assert.deepEqual(rulesOf({ exportRules: { sectionTargets: 'comment' } }).sectionTargets, []);
  assert.deepEqual([rulesOf({ exportRules: { worcaLabel: false, priority: false } }).worcaLabel, rulesOf({ exportRules: { worcaLabel: true } }).worcaLabel], [false, true]);
  assert.equal(rulesOf({ projectWord: 'x'.repeat(40) }).projectWord.length, 40);
});

test('T1.3 trackersWith carries rules (and importFormat) for export and import; rulesFor reads the cached probe and never throws', async () => {
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true, import: true }, 'mock-source': { writeBack: true, export: true, import: true, ...GITHUB_RAW } });
  const exp = await trackersWith('export', { callSource });
  assert.deepEqual(exp.map((x) => [x.plugin, { ...x.rules }]), [['jira-source', JIRA_RULES], ['mock-source', GITHUB_RULES]]);
  assert.deepEqual(exp.map((x) => x.importFormat.keyExample), ['SHOP-124', 'SHOP-124']);
  const imp = await trackersWith('import', { callSource });
  assert.deepEqual(imp.map((x) => x.rules.repoScoped), [false, true]);
  assert.equal(callSource.calls.length, 2, 'the rules ride on the one cached probe');
  assert.deepEqual(await rulesFor({ plugin: 'mock-source', sourceId: 'mock', profile: null }, { callSource }), GITHUB_RULES);
  assert.deepEqual(await rulesFor({ plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }, { callSource }), JIRA_RULES);
  assert.equal(callSource.calls.length, 2, 'rulesFor asked nothing more');
  for (const conn of [{ plugin: 'gone-plugin', sourceId: 'x', profile: null }, null, undefined, {}]) assert.deepEqual(await rulesFor(conn, { callSource }), JIRA_RULES);
});

test('T1.3b rulesFor: an unreachable connector answers the defaults, not an error', async () => {
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': new PluginOpError('network', 'down'), 'mock-source': new PluginOpError('network', 'down') });
  assert.deepEqual(await rulesFor({ plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }, { callSource }), JIRA_RULES);
});

// ---- the server warms the probe at start (registerRequirementsRoutes' server, on 'listening', flag requirements) ----
test('warmTrackerProbe: off asks nothing; on starts the probe without waiting for it, and the first view finds the answer cached', async () => {
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  _resetExportCaches();
  const callSource = fakeCall({ 'jira-source': { export: true, import: true }, 'mock-source': { writeBack: true } });
  assert.equal(warmTrackerProbe({ enabled: false, d: { callSource } }), null);
  assert.equal(callSource.calls.length, 0);
  let release;
  const held = new Promise((r) => { release = r; });
  const slow = fakeCall({ 'jira-source': async () => { await held; return { export: true, import: true }; }, 'mock-source': { writeBack: true } });
  const warm = warmTrackerProbe({ enabled: true, d: { callSource: slow } });
  assert.ok(warm && typeof warm.then === 'function');
  assert.ok(slow.calls.some((c) => c.op === 'capabilities'), 'the probe was started synchronously and the caller was not made to wait');
  release();
  await warm;
  const after = await trackersWith('import', { callSource: slow });
  assert.deepEqual(after.map((t) => t.plugin), ['jira-source']);
  assert.equal(slow.calls.filter((c) => c.plugin === 'jira-source').length, 1, 'the view did not probe again');
});

test('warmTrackerProbe never throws or rejects; a failure is logged once, with its first line only', async () => {
  _resetExportCaches();
  const logged = [];
  const boom = { callSource: async () => { throw new Error('first line\nsecond line with a secret'); } };
  // trackersWith swallows a probe failure itself; a throw from the listing is the only way out, so force one
  const bad = { callSource: boom.callSource, now: () => { throw new Error('clock\nsecret'); } };
  const p1 = warmTrackerProbe({ enabled: true, d: bad, log: (m) => logged.push(m) });
  await p1;
  const p2 = warmTrackerProbe({ enabled: true, d: bad, log: (m) => logged.push(m) });
  await p2;
  assert.equal(logged.length, 1, 'logged once, not twice');
  assert.match(logged[0], /clock/);
  assert.ok(logged.every((m) => !/secret/.test(m)));
});

test('a source that has no fields or link op (R-jira-18): the fields read is readFailed, a pasted link is not connected, neither is a 5xx', async () => {
  _resetExportCaches();
  const callSource = fakeCall({
    'jira-source': (o) => {
      if (o.op === 'capabilities') return { export: true };
      throw new PluginOpError('unimplemented', `connector does not implement op "${o.op}"`);
    },
    'mock-source': { writeBack: true },
  });
  const f = createFeature({ scopeType: 'project', scopeKey: 'shop-trackers', title: 'No ops', description: 'd' });
  const conn = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };
  for (const body of [{ mode: 'existing', ...conn, key: 'SHOP-1' }, { mode: 'new', ...conn, project: 'SHOP', issueType: '1' }]) {
    const v = await exportFieldsView(f.seq, body, { callSource });
    assert.deepEqual([v.readFailed, v.targets, v.required, v.remembered], [true, [], [], null]);
    assert.deepEqual(v.sections.map((x) => x.key), [], 'a feature with an empty spec has no section to map');
  }
  assert.ok(callSource.calls.some((c) => c.op === 'exportFields'));
  await assert.rejects(linkExport(f.seq, { url: 'https://jira.test/browse/SHOP-1' }, { callSource }), (e) => e.code === 'BAD_REQUEST' && e.data.notConnected === true);
  assert.ok(callSource.calls.some((c) => c.op === 'linkKey'));
});
