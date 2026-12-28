import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { fakeVault } from './helpers/vault-on.mjs';
import { pluginDataDir } from '../src/core/plugins-lock.mjs';

import { readPluginConfig, writePluginConfig, redactedConfig, DEFAULT_PROFILE } from '../src/core/plugin-config.mjs';
import { isVaultRef } from '../src/core/secrets/refs.mjs';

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

