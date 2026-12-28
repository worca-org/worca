import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let proj, srv, base, homeDir, worcaHomeDir;
const prevEnv = {
  HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME,
  WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
};
const jfetch = async (path, opts) => {
  const r = await fetch(`${base}${path}`, opts);
  return { status: r.status, body: await r.json().catch(() => null) };
};
const post = (path, body) => jfetch(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

before(async () => {
  homeDir = tmpDir('worca-cc-apimodels-home-');
  worcaHomeDir = tmpDir('worca-cc-apimodels-whome-');
  process.env.HOME = homeDir; process.env.USERPROFILE = homeDir;
  process.env.WORCA_HOME = worcaHomeDir;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  _resetForTests();
  proj = tmpDir('worca-cc-apimodels-proj-');
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await Promise.all([proj, homeDir, worcaHomeDir].map((d) => rm(d, { recursive: true, force: true })));
});

test('POST /api/models/export-plugin keeps harness and connection and leaves secrets out', async () => {
  const { normalizeManifest } = await import('../src/core/plugin-manifest.mjs');
  for (const body of [
    { id: 'cx', engine: 'codex', upstream: { provider: 'openai', api: 'openai-responses', model: 'gpt-x' } },
    { id: 'cp1', engine: 'copilot' },
    { id: 'gw2', upstream: {
      provider: 'openai', api: 'openai-chat', model: 'm', apiKey: 'sk-lit-1234',
      baseUrl: 'https://user:pw-secret-31@gw.example/v1',
      headers: {
        'X-Api-Key': 'hdr-secret-77', 'X-Auth-Key': 'auth-secret-66', 'X-Team': 'a',
        'Ocp-Apim-Subscription-Key': 'sub-secret-55', 'X-Ref': '${TEAM_REF}',
      },
    } },
    { id: 'gw4', upstream: {
      provider: 'openai', api: 'openai-chat', model: 'm', baseUrl: 'https://tok-secret-21@gw4.example/v1',
      headers: { 'X-Api-Key': 'hdr-secret-78' },
    } },
    { id: 'gw5', upstream: {
      provider: 'openai', api: 'openai-chat', model: 'm', baseUrl: 'https://:pw-only-13@gw5.example/v1',
      headers: { 'X-Access-Key': 'acc-secret-44', 'X-Keyboard-Layout': 'us', 'X-Credential': 'cred-secret-33', Cookie: 'sid=ck-secret-22' },
    } },
    { id: 'gw3', upstream: {
      provider: 'openai', api: 'openai-chat', model: 'm', apiKey: '${GW_KEY}', headers: { 'X-Auth-Token': '${GW_TOKEN}' },
    } },
  ]) {
    const r = await post('/api/models', body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  const dest = join(proj, 'export', 'harness-models');
  const r = await post('/api/models/export-plugin', {
    name: 'harness-models', dest, models: [{ id: 'cx' }, { id: 'cp1' }, { id: 'gw2' }, { id: 'gw3' }, { id: 'gw4' }, { id: 'gw5' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const manifestText = readFileSync(join(dest, 'worca-cc-plugin.json'), 'utf8');
  const readme = readFileSync(join(dest, 'README.md'), 'utf8');
  const manifest = JSON.parse(manifestText);
  const byId = Object.fromEntries(manifest.models.map((m) => [m.id, m]));

  assert.equal(byId.cx.engine, 'codex');
  assert.deepEqual(byId.cx.upstream, { provider: 'openai', api: 'openai-responses', model: 'gpt-x' });
  assert.equal(byId.cp1.engine, 'copilot');
  assert.equal('efforts' in byId.cp1, false, 'its own harness\'s full list is left out');
  assert.equal('engine' in byId.gw2, false, 'Claude Code is the default harness');
  assert.equal('apiKey' in byId.gw2.upstream, false, 'a literal provider key never travels');
  assert.equal(byId.gw2.upstream.baseUrl, 'https://gw.example/v1', 'the URL travels without its user and password');
  assert.deepEqual(byId.gw2.upstream.headers, { 'X-Team': 'a', 'X-Ref': '${TEAM_REF}' });
  assert.equal(byId.gw3.upstream.apiKey, '${GW_KEY}');
  assert.deepEqual(byId.gw3.upstream.headers, { 'X-Auth-Token': '${GW_TOKEN}' });
  assert.equal(byId.gw4.upstream.baseUrl, 'https://gw4.example/v1');
  assert.equal('headers' in byId.gw4.upstream, false, 'no empty headers object when every header was a secret');
  assert.equal(byId.gw5.upstream.baseUrl, 'https://gw5.example/v1');
  assert.deepEqual(byId.gw5.upstream.headers, { 'X-Keyboard-Layout': 'us' });
  assert.deepEqual(r.body.omitted, [
    { id: 'gw2', what: 'provider key' }, { id: 'gw2', what: 'base URL credentials' },
    { id: 'gw2', what: 'header X-Api-Key' }, { id: 'gw2', what: 'header X-Auth-Key' },
    { id: 'gw2', what: 'header Ocp-Apim-Subscription-Key' },
    { id: 'gw4', what: 'base URL credentials' }, { id: 'gw4', what: 'header X-Api-Key' },
    { id: 'gw5', what: 'base URL credentials' }, { id: 'gw5', what: 'header X-Access-Key' },
    { id: 'gw5', what: 'header X-Credential' }, { id: 'gw5', what: 'header Cookie' },
  ]);
  for (const secret of [
    /sk-lit-1234/, /hdr-secret-7[78]/, /auth-secret-66/, /sub-secret-55/, /pw-secret-31/, /tok-secret-21/, /pw-only-13/,
    /acc-secret-44/, /cred-secret-33/, /ck-secret-22/,
  ]) {
    assert.doesNotMatch(manifestText, secret);
    assert.doesNotMatch(readme, secret);
  }
  assert.equal(normalizeManifest(manifest).ok, true);
});

