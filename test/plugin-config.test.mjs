import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, statSync, readFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { fakeVault } from './helpers/vault-on.mjs';
import { pluginDataDir } from '../src/core/plugins-lock.mjs';

import {
  readPluginConfig, writePluginConfig, redactedConfig, readPluginState, writePluginState,
  listProfiles, listProfileIds, createProfile, deleteProfile, isValidProfileId, DEFAULT_PROFILE,
  readTicketUpdates, writeTicketUpdates,
} from '../src/core/plugin-config.mjs';
import { purgePluginData } from '../src/core/plugin-store.mjs';
import { isVaultRef, newVaultRef } from '../src/core/secrets/refs.mjs';

useTempHome(after);

const NAME = 'cfg-plugin';
const SCHEMA = [
  { key: 'token', type: 'text', label: 'Token', secret: true, required: true, default: null, help: null, options: [] },
  { key: 'repo', type: 'text', label: 'Repo', secret: false, required: false, default: 'octo/hello', help: null, options: [] },
];

test('writePluginConfig routes secret fields to secrets.json with mode 0600', async () => {
  await writePluginConfig(NAME, SCHEMA, { token: 'ghp_abc123', repo: 'acme/api' });
  const dir = pluginDataDir(NAME);
  const secrets = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8'));
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.deepEqual(secrets, { $format: 'profiles/1', profiles: { default: { token: 'ghp_abc123' } } });
  assert.deepEqual(config, { $format: 'profiles/1', profiles: { default: { repo: 'acme/api' } } });
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'atomic: no temp litter');
});

test('readPluginConfig merges both files and applies schema defaults', async () => {
  assert.deepEqual(readPluginConfig(NAME, SCHEMA), { token: 'ghp_abc123', repo: 'acme/api' });
  await writePluginConfig(NAME, SCHEMA, { repo: null });
  assert.equal(readPluginConfig(NAME, SCHEMA).repo, 'octo/hello');
});

test('{"$env":"VAR"} indirection resolves at read time, stored verbatim', async () => {
  await writePluginConfig(NAME, SCHEMA, { token: { $env: 'WORCA_TEST_TOK' } });
  const onDisk = JSON.parse(readFileSync(join(pluginDataDir(NAME), 'secrets.json'), 'utf8'));
  assert.deepEqual(onDisk.profiles.default.token, { $env: 'WORCA_TEST_TOK' });
  process.env.WORCA_TEST_TOK = 'from-env';
  assert.equal(readPluginConfig(NAME, SCHEMA).token, 'from-env');
  delete process.env.WORCA_TEST_TOK;
  assert.equal(readPluginConfig(NAME, SCHEMA).token, null);
});

test('redactedConfig replaces secrets with { set: true } markers; never the value', async () => {
  await writePluginConfig(NAME, SCHEMA, { token: 's3cr3t', repo: 'acme/api' });
  assert.deepEqual(redactedConfig(NAME, SCHEMA), { token: { set: true }, repo: 'acme/api' });
  await writePluginConfig(NAME, SCHEMA, { token: null });
  assert.deepEqual(redactedConfig(NAME, SCHEMA).token, { set: false });
});

test('echoed { set: true } marker never clobbers the stored secret', async () => {
  await writePluginConfig(NAME, SCHEMA, { token: 'keep-me' });
  await writePluginConfig(NAME, SCHEMA, { token: { set: true }, repo: 'other/repo' });
  assert.equal(readPluginConfig(NAME, SCHEMA).token, 'keep-me');
  assert.equal(readPluginConfig(NAME, SCHEMA).repo, 'other/repo');
});

test('two profiles hold completely independent config, secrets and state', async () => {
  const P = 'multi-plugin';
  await writePluginConfig(P, SCHEMA, { token: 'tok-work', repo: 'acme/work' }, 'work');
  await writePluginConfig(P, SCHEMA, { token: 'tok-client', repo: 'other/client' }, 'client');
  writePluginState(P, { cursor: 'w1' }, 'work');
  writePluginState(P, { cursor: 'c1' }, 'client');

  assert.deepEqual(readPluginConfig(P, SCHEMA, 'work'), { token: 'tok-work', repo: 'acme/work' });
  assert.deepEqual(readPluginConfig(P, SCHEMA, 'client'), { token: 'tok-client', repo: 'other/client' });
  assert.equal(readPluginState(P, 'work').cursor, 'w1');
  assert.equal(readPluginState(P, 'client').cursor, 'c1');
  await writePluginConfig(P, SCHEMA, { repo: 'acme/changed' }, 'work');
  assert.equal(readPluginConfig(P, SCHEMA, 'client').repo, 'other/client');
  assert.equal(readPluginConfig(P, SCHEMA).repo, 'octo/hello');
  assert.deepEqual(redactedConfig(P, SCHEMA, 'client'), { token: { set: true }, repo: 'other/client' });
});

test('profile roster: create is idempotent, delete removes the data too', async () => {
  const P = 'roster-plugin';
  assert.deepEqual(listProfiles(P), [], 'no profiles until one is created');
  createProfile(P, 'work', 'Work Jira');
  createProfile(P, 'client', 'Client Jira');
  createProfile(P, 'work', 'Work Jira (renamed)');
  assert.deepEqual(listProfiles(P), [
    { id: 'work', label: 'Work Jira (renamed)' },
    { id: 'client', label: 'Client Jira' },
  ]);
  assert.deepEqual(listProfileIds(P), ['work', 'client']);

  await writePluginConfig(P, SCHEMA, { token: 'gone-soon', repo: 'x/y' }, 'client');
  writePluginState(P, { cursor: 'c' }, 'client');
  await deleteProfile(P, 'client');
  assert.deepEqual(listProfileIds(P), ['work']);
  assert.deepEqual(readPluginState(P, 'client'), {}, 'state purged with the profile');
  assert.equal(readPluginConfig(P, SCHEMA, 'client').token, null, 'secret purged with the profile');
  const secrets = JSON.parse(readFileSync(join(pluginDataDir(P), 'secrets.json'), 'utf8'));
  assert.equal('client' in secrets.profiles, false, 'bucket removed, not just emptied');
  if (process.platform !== 'win32') assert.equal(statSync(join(pluginDataDir(P), 'secrets.json')).mode & 0o777, 0o600, 'delete keeps 0600');
});

test('a profile whose files cannot all be read is not removed by half', async () => {
  const P = 'half-plugin';
  createProfile(P, 'work', 'Work');
  await writePluginConfig(P, SCHEMA, { token: 'tok-half', repo: 'x/y' }, 'work');
  writePluginState(P, { cursor: 'c' }, 'work');
  writeTicketUpdates(P, 'work', 'jira', TU_REC);
  const at = (name) => join(pluginDataDir(P), name);
  const texts = () => Object.fromEntries(readdirSync(pluginDataDir(P)).sort().map((name) => [name, readFileSync(at(name), 'utf8')]));
  const whole = texts();
  assert.equal(Object.keys(whole).length, 5);
  for (const name of Object.keys(whole)) {
    writeFileSync(at(name), '{');
    await assert.rejects(deleteProfile(P, 'work'), { code: 'JSON_UNREADABLE' });
    assert.deepEqual(texts(), { ...whole, [name]: '{' }, `${name} cannot be read`);
    writeFileSync(at(name), whole[name]);
  }
});

test('two settings of one plugin saved at the same time are both kept', async () => {
  const P = 'twice-plugin';
  const fields = ['site', 'repo'].map((key) => ({ key, type: 'text', label: key }));
  await Promise.all([writePluginConfig(P, fields, { site: 'acme.example' }), writePluginConfig(P, fields, { repo: 'acme/twice' })]);
  assert.deepEqual(readPluginConfig(P, fields), { site: 'acme.example', repo: 'acme/twice' });
});

test('a setting that turns secret, and back, stands in one file only and reads as last saved', async () => {
  const P = 'turned-plugin';
  const field = (secret) => [{ key: 'token', type: 'text', label: 'Token', secret }];
  const holding = () => ['config.json', 'secrets.json'].filter((name) => readFileSync(join(pluginDataDir(P), name), 'utf8').includes('"token"'));
  for (const [secret, value, file] of [[false, 'one', 'config.json'], [true, 'two', 'secrets.json'], [false, 'three', 'config.json']]) {
    await writePluginConfig(P, field(secret), { token: value });
    assert.equal(readPluginConfig(P, field(secret)).token, value);
    assert.deepEqual(holding(), [file]);
  }
});

test('the roster reserves "default": the shared bucket is never creatable or deletable', async () => {
  const P = 'reserved-plugin';
  assert.throws(() => createProfile(P, DEFAULT_PROFILE), /reserved/);
  await assert.rejects(async () => deleteProfile(P, DEFAULT_PROFILE), /reserved/);
  await writePluginConfig(P, SCHEMA, { token: 'shared' });
  assert.equal(readPluginConfig(P, SCHEMA).token, 'shared', 'the shared bucket is intact');
  assert.deepEqual(listProfiles(P), [], 'nothing was enrolled');
});

test('a legacy flat file with a field KEYED "profiles" reads as data, not as the envelope', async () => {
  const P = 'legacy-profiles-key';
  const LEGACY_SCHEMA = [
    { key: 'baseUrl', type: 'text', label: 'Base URL', secret: false },
    { key: 'profiles', type: 'text', label: 'Profiles var', secret: false },
  ];
  mkdirSync(pluginDataDir(P), { recursive: true });
  writeFileSync(join(pluginDataDir(P), 'config.json'),
    JSON.stringify({ baseUrl: 'https://x.test', profiles: { $env: 'WORCA_TEST_PROFILES' } }));

  process.env.WORCA_TEST_PROFILES = 'a,b';
  assert.deepEqual(readPluginConfig(P, LEGACY_SCHEMA), { baseUrl: 'https://x.test', profiles: 'a,b' });
  await writePluginConfig(P, LEGACY_SCHEMA, { baseUrl: 'https://y.test' });
  const onDisk = JSON.parse(readFileSync(join(pluginDataDir(P), 'config.json'), 'utf8'));
  assert.deepEqual(onDisk.profiles.default,
    { baseUrl: 'https://y.test', profiles: { $env: 'WORCA_TEST_PROFILES' } });
  assert.deepEqual(readPluginConfig(P, LEGACY_SCHEMA), { baseUrl: 'https://y.test', profiles: 'a,b' });
  delete process.env.WORCA_TEST_PROFILES;

  const Q = 'legacy-profiles-only';
  mkdirSync(pluginDataDir(Q), { recursive: true });
  writeFileSync(join(pluginDataDir(Q), 'config.json'),
    JSON.stringify({ profiles: { $env: 'WORCA_TEST_PROFILES' } }));
  process.env.WORCA_TEST_PROFILES = 'kept';
  assert.equal(readPluginConfig(Q, LEGACY_SCHEMA).profiles, 'kept');
  delete process.env.WORCA_TEST_PROFILES;
});

test('legacy state whose lone "profiles" key even LOOKS like the envelope reads as data (the $format marker decides)', () => {
  const P = 'legacy-profiles-state';
  mkdirSync(pluginDataDir(P), { recursive: true });
  writeFileSync(join(pluginDataDir(P), 'state.json'),
    JSON.stringify({ profiles: { work: { cursor: 'w9' }, client: { cursor: 'c4' } } }));

  assert.deepEqual(readPluginState(P),
    { profiles: { work: { cursor: 'w9' }, client: { cursor: 'c4' } } },
    'the connector reads back exactly what it stored');
  assert.deepEqual(readPluginState(P, 'work'), {}, 'no phantom "work" bucket is minted');

  writePluginState(P, { etag: 'abc' });
  const onDisk = JSON.parse(readFileSync(join(pluginDataDir(P), 'state.json'), 'utf8'));
  assert.equal(onDisk.$format, 'profiles/1');
  assert.deepEqual(onDisk.profiles.default,
    { profiles: { work: { cursor: 'w9' }, client: { cursor: 'c4' } } , etag: 'abc' });
  assert.deepEqual(readPluginState(P).etag, 'abc');
  assert.deepEqual(readPluginState(P).profiles.work.cursor, 'w9');
});

test('profile ids are path-safe: traversal and junk are rejected', () => {
  for (const bad of ['../evil', 'a/b', 'UPPER', '', ' ', 'x'.repeat(65), '-lead']) {
    assert.equal(isValidProfileId(bad), false, `${JSON.stringify(bad)} must be rejected`);
  }
  assert.equal(isValidProfileId(DEFAULT_PROFILE), true);
  assert.throws(() => readPluginConfig('any-plugin', SCHEMA, '../escape'), /invalid profile id/);
  assert.throws(() => createProfile('any-plugin', 'a/b'), /invalid profile id/);
});

test('readPluginState defaults to {}; writePluginState shallow-merges atomically', () => {
  assert.deepEqual(readPluginState(NAME), {});
  writePluginState(NAME, { cursor: 'abc', etag: 'W/"1"' });
  writePluginState(NAME, { cursor: 'def' });
  assert.deepEqual(readPluginState(NAME), { cursor: 'def', etag: 'W/"1"' });
  assert.equal(existsSync(join(pluginDataDir(NAME), 'state.json')), true);
  assert.deepEqual(readdirSync(pluginDataDir(NAME)).filter((f) => f.endsWith('.tmp')), []);
});

const TU_REC = { projects: [{ value: 'SHOP', label: 'Shop' }],
  rules: [{ project: '', moment: 'finished', target: { kind: 'category', value: 'done' } }],
  savedAt: '2026-10-29T10:42:00.000Z', savedBy: 'local' };

test('ticket updates: null until saved; one record per profile and source, in the profiles/1 envelope', () => {
  const P = 'tu-plugin';
  assert.equal(readTicketUpdates(P, 'acme', 'jira'), null, 'nothing saved: legacy');
  writeTicketUpdates(P, 'acme', 'jira', TU_REC);
  writeTicketUpdates(P, 'acme', 'other', { ...TU_REC, projects: [] });
  writeTicketUpdates(P, 'beta', 'jira', { ...TU_REC, savedBy: 'ann' });
  assert.deepEqual(readTicketUpdates(P, 'acme', 'jira'), TU_REC);
  assert.deepEqual(readTicketUpdates(P, 'acme', 'other').projects, []);
  assert.equal(readTicketUpdates(P, 'beta', 'jira').savedBy, 'ann');
  assert.equal(readTicketUpdates(P, 'beta', 'other'), null);
  assert.equal(readTicketUpdates(P, undefined, 'jira'), null, 'no profile = the default bucket, empty here');
  const onDisk = JSON.parse(readFileSync(join(pluginDataDir(P), 'ticket-updates.json'), 'utf8'));
  assert.equal(onDisk.$format, 'profiles/1');
  assert.deepEqual(Object.keys(onDisk.profiles).sort(), ['acme', 'beta']);
  assert.deepEqual(Object.keys(onDisk.profiles.acme).sort(), ['jira', 'other']);
  assert.deepEqual(readdirSync(pluginDataDir(P)).filter((f) => f.endsWith('.tmp')), [], 'atomic: no temp litter');
  assert.throws(() => writeTicketUpdates(P, 'acme', '', TU_REC), /task source/);
  assert.throws(() => writeTicketUpdates(P, '../x', 'jira', TU_REC), /invalid profile id/);
  assert.throws(() => writeTicketUpdates(P, 'acme', 'jira', null), /must be an object/);
  assert.equal(readTicketUpdates(P, 'acme', '__proto__'), null, 'own keys only');
});

test("ticket updates: deleteProfile drops that profile's records and keeps the others", async () => {
  const P = 'tu-del';
  createProfile(P, 'acme', 'Acme');
  createProfile(P, 'beta', 'Beta');
  writeTicketUpdates(P, 'acme', 'jira', TU_REC);
  writeTicketUpdates(P, 'beta', 'jira', TU_REC);
  await deleteProfile(P, 'acme');
  assert.equal(readTicketUpdates(P, 'acme', 'jira'), null);
  assert.deepEqual(readTicketUpdates(P, 'beta', 'jira'), TU_REC);
  const onDisk = JSON.parse(readFileSync(join(pluginDataDir(P), 'ticket-updates.json'), 'utf8'));
  assert.deepEqual(Object.keys(onDisk.profiles), ['beta']);
});

test("ticket updates: purge removes the file with the plugin's data", async () => {
  const P = 'tu-orphan';
  writeTicketUpdates(P, 'acme', 'jira', TU_REC);
  assert.ok(existsSync(join(pluginDataDir(P), 'ticket-updates.json')));
  await purgePluginData(P);
  assert.equal(existsSync(join(pluginDataDir(P), 'ticket-updates.json')), false);
  assert.equal(readTicketUpdates(P, 'acme', 'jira'), null);
});

const VDIR = mkdtempSync(join(tmpdir(), 'worca-plugin-vault-'));
after(() => rmSync(VDIR, { recursive: true, force: true }));
const { vaultOn, vaultOf } = fakeVault(VDIR);
const VP = 'vault-plugin';
const secretsText = (name) => readFileSync(join(pluginDataDir(name), 'secrets.json'), 'utf8');
const bucket = (name, profile = DEFAULT_PROFILE) => JSON.parse(secretsText(name)).profiles[profile];
const pluginEntries = async (prefix) => (await vaultOf().list()).filter((e) => e.store === 'plugin' && !e.droppedAt && e.field.startsWith(prefix));

test('vault on: a secret is a vault reference, read back by readPluginConfig, masked by redactedConfig, kept by the echo', () => vaultOn(async () => {
  await writePluginConfig(VP, SCHEMA, { token: 'ghp-vault-0001', repo: 'acme/api' });
  assert.ok(!secretsText(VP).includes('ghp-vault-0001'));
  const ref = bucket(VP).token;
  assert.ok(isVaultRef(ref), ref);
  assert.deepEqual(readPluginConfig(VP, SCHEMA), { token: 'ghp-vault-0001', repo: 'acme/api' });
  assert.deepEqual(redactedConfig(VP, SCHEMA).token, { set: true });
  await writePluginConfig(VP, SCHEMA, { token: { set: true }, repo: 'acme/other' });
  assert.equal(bucket(VP).token, ref, 'the set-marker keeps the reference');
  await writePluginConfig(VP, SCHEMA, { token: ` ${ref}\n` });
  assert.equal(bucket(VP).token, ref, 'a padded echo keeps the trimmed reference');
  assert.deepEqual((await pluginEntries(`${VP}/`)).map((e) => e.ref), [ref], '… and its entry');
  await writePluginConfig(VP, SCHEMA, { token: 'ghp-vault-0002' });
  const next = bucket(VP).token;
  assert.ok(isVaultRef(next) && next !== ref);
  assert.deepEqual((await pluginEntries(`${VP}/`)).map((e) => e.ref), [next], 'the replaced entry was released');
}));

test('vault on: a save that a damaged config.json refuses puts nothing in the vault', () => vaultOn(async () => {
  const [name, file] = ['damaged-plugin', join(pluginDataDir('damaged-plugin'), 'config.json')];
  await writePluginConfig(name, SCHEMA, { token: 'ghp-vault-0003', repo: 'acme/api' });
  const [good, held] = [readFileSync(file, 'utf8'), await pluginEntries(`${name}/`)];
  writeFileSync(file, good.slice(0, -4));
  await assert.rejects(writePluginConfig(name, SCHEMA, { token: 'ghp-vault-0004' }), { code: 'JSON_UNREADABLE' });
  assert.deepEqual(await pluginEntries(`${name}/`), held);
  writeFileSync(file, good);
}));

test('vault on: a {$env} secret is stored verbatim with no entry and reads process.env', () => vaultOn(async () => {
  process.env.WORCA_TEST_VAULT_ENV_TOK = 'from-env-0003';
  try {
    await writePluginConfig('env-vault-plugin', SCHEMA, { token: { $env: 'WORCA_TEST_VAULT_ENV_TOK' } });
    assert.deepEqual(bucket('env-vault-plugin').token, { $env: 'WORCA_TEST_VAULT_ENV_TOK' });
    assert.equal(readPluginConfig('env-vault-plugin', SCHEMA).token, 'from-env-0003');
    assert.equal((await pluginEntries('env-vault-plugin/')).length, 0);
  } finally { delete process.env.WORCA_TEST_VAULT_ENV_TOK; }
}));

test('vault on: a pasted foreign reference is refused VAULT_REF_REFUSED and secrets.json is unchanged', () => vaultOn(async () => {
  await writePluginConfig('ref-plugin', SCHEMA, { token: 'tok-ref-0004' });
  const bytes = secretsText('ref-plugin');
  await assert.rejects(writePluginConfig('ref-plugin', SCHEMA, { token: ` ${newVaultRef()}` }),
    (err) => err.name === 'SettingsVaultError' && err.code === 'VAULT_REF_REFUSED');
  assert.equal(secretsText('ref-plugin'), bytes);
}));

test('vault on: deleteProfile releases that profile\'s entries and keeps the other profile\'s', () => vaultOn(async () => {
  const P2 = 'profiles-vault';
  createProfile(P2, 'work', 'Work');
  createProfile(P2, 'client', 'Client');
  await writePluginConfig(P2, SCHEMA, { token: 'tok-work-0005' }, 'work');
  await writePluginConfig(P2, SCHEMA, { token: 'tok-client-0006' }, 'client');
  assert.equal((await pluginEntries(`${P2}/`)).length, 2);
  await deleteProfile(P2, 'client');
  assert.deepEqual((await pluginEntries(`${P2}/`)).map((e) => e.field), [`${P2}/work/token`]);
  assert.equal(readPluginConfig(P2, SCHEMA, 'work').token, 'tok-work-0005');
  const { LOCKLESS_GRACE_MS } = await import('../src/core/secrets/store-vault.mjs');
  const realNow = Date.now;
  Date.now = () => realNow() + LOCKLESS_GRACE_MS + 1;
  try { await writePluginConfig(P2, SCHEMA, { token: 'tok-work-0007' }, 'work'); } finally { Date.now = realNow; }
  assert.deepEqual((await vaultOf().list()).filter((e) => e.field === `${P2}/client/token`), [], 'marked entries included');
}));

test('vault on: a save or a deleted profile of one plugin leaves a dropped entry that another plugin\'s file names again', () => vaultOn(async () => {
  const { LOCKLESS_GRACE_MS } = await import('../src/core/secrets/store-vault.mjs');
  await writePluginConfig('scope-other', SCHEMA, { token: 'tok-other-0001' });
  const text = secretsText('scope-other');
  const ref = bucket('scope-other').token;
  await writePluginConfig('scope-other', SCHEMA, { token: 'tok-other-0002' });
  writeFileSync(join(pluginDataDir('scope-other'), 'secrets.json'), text);
  createProfile('scope-own', 'work', 'Work');
  await writePluginConfig('scope-own', SCHEMA, { token: 'tok-own-0003' });
  await writePluginConfig('scope-own', SCHEMA, { token: 'tok-own-0004' }, 'work');
  const realNow = Date.now;
  Date.now = () => realNow() + LOCKLESS_GRACE_MS + 1;
  try {
    for (const [how, act] of [['save', () => writePluginConfig('scope-own', SCHEMA, { token: 'tok-own-0005' })], ['deleted profile', () => deleteProfile('scope-own', 'work')]]) {
      await act();
      assert.ok((await vaultOf().list()).some((e) => e.ref === ref), how);
    }
  } finally { Date.now = realNow; }
}));

test('a key replaced or removed after the vault was turned off is dropped from the vault too', () => vaultOn(async () => {
  const { setSecretVaultEnabled } = await import('../src/core/settings.mjs');
  const P = 'vault-off-plugin';
  await writePluginConfig(P, SCHEMA, { token: 'tok-off-0001' });
  await writePluginConfig(P, SCHEMA, { token: 'tok-off-0002' }, 'work');
  assert.equal((await pluginEntries(`${P}/`)).length, 2);
  await setSecretVaultEnabled(false);
  try {
    await writePluginConfig(P, SCHEMA, { token: 'tok-off-0003' });
    await writePluginConfig(P, SCHEMA, { token: null }, 'work');
  } finally { await setSecretVaultEnabled(true); }
  assert.equal(bucket(P).token, 'tok-off-0003', 'saved with the vault off');
  assert.deepEqual(await pluginEntries(`${P}/`), []);
}));

test('vault on: a secrets.json that cannot be read after a save makes the vault give up no key', (t) => vaultOn(async () => {
  const P = 'unread-plugin';
  await writePluginConfig(P, SCHEMA, { token: 'tok-unread-0001' });
  const file = join(pluginDataDir(P), 'secrets.json');
  const real = fs.renameSync;
  t.mock.method(console, 'warn', () => {});
  const rename = t.mock.method(fs, 'renameSync', (from, to) => { real(from, to); if (to === file) writeFileSync(file, '{'); });
  await writePluginConfig(P, SCHEMA, { token: 'tok-unread-0002' });
  rename.mock.restore();
  assert.equal(readFileSync(file, 'utf8'), '{');
  assert.equal((await pluginEntries(`${P}/`)).length, 2, 'the replaced key and the new one');
}));

test('vault on: a data folder that cannot be deleted keeps its keys', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a folder this user may not write in' }, () => vaultOn(async () => {
  const P = 'stuck-plugin';
  await writePluginConfig(P, SCHEMA, { token: 'tok-stuck-0001' });
  chmodSync(pluginDataDir(P), 0o500);
  try { await assert.rejects(purgePluginData(P), { code: /^E(ACCES|NOTEMPTY|PERM)$/ }); } finally { chmodSync(pluginDataDir(P), 0o700); }
  assert.equal(readPluginConfig(P, SCHEMA).token, 'tok-stuck-0001');
}));
