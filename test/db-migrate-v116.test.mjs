import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb, migrate, SCHEMA_VERSION, _resetForTests } from '../src/core/db.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedOldShaperWork } from './helpers/old-shaper-seed.mjs';

useTempHome(after);
const homes = [];
after(() => { _resetForTests(); for (const h of homes) { try { chmodSync(h, 0o755); } catch {} rmSync(h, { recursive: true, force: true }); } });

function v115File({ seed }) {
  const home = mkdtempSync(join(tmpdir(), 'worca-cc-v116-'));
  homes.push(home);
  process.env.WORCA_HOME = home;
  _resetForTests();
  const db = getDb();
  if (seed) seedOldShaperWork(db, { folders: false });
  const file = db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main').file;
  db.exec('PRAGMA user_version = 115');
  _resetForTests();
  return file;
}
const notices = (db) => db.prepare("SELECT message FROM notifications WHERE title = 'Old Shaper work closed'").all();

test('with old work: the backup exists before the first change', () => {
  const file = v115File({ seed: true });
  const db = getDb();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(db.prepare("SELECT status FROM pipelines WHERE id = 'r_paused'").get().status, 'stopped');
  const bak = new DatabaseSync(`${file}.pre-v116.bak`, { readOnly: true });
  try {
    assert.equal(bak.prepare('PRAGMA user_version').get().user_version, 115);
    assert.equal(bak.prepare("SELECT status FROM pipelines WHERE id = 'r_paused'").get().status, 'paused');
  } finally { bak.close(); }
  assert.equal(notices(db).length, 1);
  assert.equal(JSON.parse(db.prepare("SELECT data FROM store_meta WHERE key = 'old-shaper-closed'").get().data).backup, `${file}.pre-v116.bak`);
});

test('with old work and no room for the backup: the upgrade refuses, and nothing changes', () => {
  const file = v115File({ seed: true });
  const dir = join(file, '..');
  const plain = new DatabaseSync(file);
  plain.exec('PRAGMA journal_mode = DELETE');
  plain.close();
  chmodSync(dir, 0o555);
  const db = new DatabaseSync(file);
  try {
    assert.throws(() => migrate(db));
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 115);
    assert.equal(db.prepare("SELECT status FROM pipelines WHERE id = 'r_paused'").get().status, 'paused');
  } finally { db.close(); chmodSync(dir, 0o755); }
});

