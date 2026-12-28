import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { secretFileRefusals, recordedSecretFile, _resetSecretFiles } from '../src/core/secret-files.mjs';
import { sealEgressSecret, _resetSealedEgressSecret, sidecarApiConfig } from '../src/core/egress-sidecar-client.mjs';
import { _resetSealedGithubAppKey } from '../src/core/github-app.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dir = tmpDir('worca-secret-files-');
after(() => rmSync(dir, { recursive: true, force: true }));
const AGENTS = { WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: '/data/agent-home' };
const SECRET = 's'.repeat(40);
const posix = process.platform === 'win32' ? 'POSIX modes' : false;
const saved = {};
beforeEach(() => {
  _resetSecretFiles(); _resetSealedEgressSecret(); _resetSealedGithubAppKey();
  for (const k of ['WORCA_EGRESS_SECRET', 'WORCA_EGRESS_SECRET_FILE', 'WORCA_EGRESS_API_URL', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_GH_APP_ID', 'WORCA_GH_APP_KEY_FILE']) {
    if (!(k in saved)) saved[k] = process.env[k];
    delete process.env[k];
  }
});
after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

test('the egress secret file: read once, out of the environment, and refused at boot when agents could read it', { skip: posix }, () => {
  const file = join(dir, 'egress_secret');
  writeFileSync(file, SECRET); chmodSync(file, 0o644);
  Object.assign(process.env, AGENTS, { WORCA_EGRESS_SECRET_FILE: file, WORCA_EGRESS_SECRET: '', WORCA_EGRESS_API_URL: 'http://egress:3129' });
  sealEgressSecret();
  assert.equal(process.env.WORCA_EGRESS_SECRET_FILE, undefined, 'no child learns the path');
  assert.equal(process.env.WORCA_EGRESS_SECRET, undefined);
  assert.equal(sidecarApiConfig().secret, SECRET);
  assert.equal(recordedSecretFile('WORCA_EGRESS_SECRET_FILE').mode, 0o644);
  assert.equal(secretFileRefusals().length, 1);
  const sealedAs = (mode) => { _resetSecretFiles(); chmodSync(file, mode); process.env.WORCA_EGRESS_SECRET_FILE = file; sealEgressSecret(); };
  for (const mode of [0o640, 0o620, 0o604, 0o602]) {
    sealedAs(mode);
    assert.equal(secretFileRefusals({ probe: () => null, fsType: () => null }).length, 1, mode.toString(8));
  }
  sealedAs(0o600);
  assert.equal(secretFileRefusals({ uid: process.getuid() + 1, probe: () => null, fsType: () => null }).length, 1, 'owned by another user');
  assert.equal(secretFileRefusals({ probe: () => () => true, fsType: () => null }).length, 1, 'an agent user could read it all the same');
  assert.deepEqual(secretFileRefusals(), [], '0600, owned by this process: boots');
});

