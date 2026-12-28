import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';

import { readGuardrailSet, writeGuardrailSet, deleteGuardrailSet, guardrailSetReferences, ReferencedError, defaultGuardrailSetId } from '../src/core/guardrail-store.mjs';
import { guardrailsToPermissionRules } from '../src/core/guardrails.mjs';
import { askPathDenied } from '../src/core/ask/deny-rules.mjs';
import { checkRows } from './helpers/rows.mjs';
import { getDb, _resetForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const homes = [];
async function freshHome() {
  const dir = tmpDir('worca-cc-grdb-');
  homes.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
  return dir;
}
beforeEach(freshHome);
after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true })));
});

test('defaultGuardrailSetId: Normal on a fresh install, the recorded default on an upgraded one', () => {
  assert.equal(defaultGuardrailSetId(), 'normal', 'a fresh store has no recorded default');
  getDb().prepare('INSERT INTO store_meta (key, kind, data) VALUES (?, ?, ?)').run('guardrails:default', 'setting', '"permissive"');
  assert.equal(defaultGuardrailSetId(), 'permissive', 'an install upgraded from before v81 keeps Permissive');
  getDb().prepare('UPDATE store_meta SET data = ? WHERE key = ?').run('42', 'guardrails:default');
  assert.equal(defaultGuardrailSetId(), 'normal', 'a malformed row falls back to Normal');
});

test('deleteGuardrailSet: pinned by a resume_point -> ReferencedError; the historical guardrails_id COLUMN never blocks', async () => {
  const saved = await writeGuardrailSet({ name: 'Pinned', settings: {} });
  getDb().prepare(
    "INSERT INTO pipelines (id, project_key, status, resume_point, guardrails_id) VALUES ('p1', 'k1', 'paused', ?, ?)"
  ).run(JSON.stringify({ version: 1, guardrailsId: saved.id }), saved.id);
  getDb().prepare(
    "INSERT INTO pipelines (id, project_key, status, guardrails_id) VALUES ('p2', 'k1', 'done', ?)"
  ).run(saved.id);
  await assert.rejects(() => deleteGuardrailSet(saved.id), (err) => {
    assert.equal(err.name, 'ReferencedError');
    assert.equal(err.code, 'REFERENCED');
    assert.deepEqual(err.references, [{ id: saved.id, referencedBy: ['pipeline p1'] }]);
    assert.ok(err instanceof ReferencedError);
    return true;
  });
  assert.ok(await readGuardrailSet(saved.id), 'nothing deleted');
  assert.deepEqual(await guardrailSetReferences(saved.id),
    [{ id: saved.id, referencedBy: ['pipeline p1'] }]);
  getDb().prepare("UPDATE pipelines SET resume_point = NULL, status = 'done' WHERE id = 'p1'").run();
  assert.deepEqual(await guardrailSetReferences(saved.id), [], 'no pins left');
  assert.equal(await deleteGuardrailSet(saved.id), true, 'historical column references never block deletion');
});

const HOME = '/home/u';
const everywhere = (glob) => (/^(\/\/|~\/)/.test(glob) ? glob : `//**/${glob.replace(/^\*\*\//, '')}`);
const pathDenied = (tool, path, deny) => !!askPathDenied(path, { home: HOME,
  rules: deny.filter((r) => r.startsWith(`${tool}(`)).map((r) => `Read(${everywhere(r.slice(tool.length + 1, -1))})`) });
const bashDenied = (cmd, deny) => deny.some((r) => r === `Bash(${cmd})` || (r.startsWith('Bash(') && r.endsWith(':*)') && `${cmd} `.startsWith(`${r.slice(5, -3)} `)));

const EVERY_SET = {
  commands: ['security find-generic-password -s x', 'worca secrets export --yes', 'env -i PATH=/bin worca secrets export', 'env -i', 'env --ignore-environment ls'],
  files: ['/srv/worca/worca-vault.enc', '/srv/worca/proxy-login.json'],
};
const NORMAL_TOO = {
  commands: ['git push', 'git push origin main', 'npm publish', 'npm publish --tag next'],
  files: ['/repo/.env', '/repo/sub/.env.local', '/repo/certs/server.key', '/srv/worca/worca-cc.db', `${HOME}/.worca-cc/settings.json`, '/srv/box/.worca-cc/settings.json', '/srv/box/.worca-cc/mcp/servers.json'],
};
const SECURE_TOO = {
  commands: ['curl', 'curl https://x.example', 'ssh', 'ssh host', 'gh', 'gh pr create', 'git fetch', 'git fetch origin'],
  files: [`${HOME}/.ssh/config`, `${HOME}/.aws/credentials`],
};
const WORK = { commands: ['npm test', 'git commit -m x', 'git status'], files: ['/repo/src/a.js'] };

test('Normal and Secure refuse the commands and files they promise to, and let ordinary work through', async () => {
  const custom = await writeGuardrailSet({ name: 'Mine', settings: { deny: ['Bash(rm:*)'] } });
  const rows = [];
  for (const [id, refused] of [['normal', [EVERY_SET, NORMAL_TOO]], ['secure', [EVERY_SET, NORMAL_TOO, SECURE_TOO]], [custom.id, [EVERY_SET]]]) {
    const { deny } = guardrailsToPermissionRules((await readGuardrailSet(id)).settings);
    for (const group of [EVERY_SET, NORMAL_TOO, SECURE_TOO, WORK]) {
      const want = refused.includes(group);
      for (const cmd of group.commands) rows.push({ name: `${id}: ${cmd}`, run: () => assert.equal(bashDenied(cmd, deny), want) });
      for (const file of group.files) rows.push({ name: `${id}: ${file}`, run: () => assert.deepEqual(['Read', 'Edit'].map((tool) => pathDenied(tool, file, deny)), [want, want]) });
    }
  }
  await checkRows(rows);
});
