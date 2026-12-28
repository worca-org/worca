import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, realpath } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { getDb, _resetForTests, tx, SCHEMA_VERSION } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { _resetMigrateFromFsCallCount } from '../src/core/migrate-fs-to-db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const homes = [];
async function freshHome() {
  const dir = await realpath(tmpDir('worca-cc-db-'));
  homes.push(dir);
  _resetForTests();
  _resetMigrateFromFsCallCount();
  process.env.WORCA_HOME = dir;
  return dir;
}

beforeEach(async () => {
  await freshHome();
});

after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true })));
});

test('tx() commits, rolls back on throw, and refuses nesting', async () => {
  await checkRows([
    { name: 'tx() commits on success', run: () => {
      const db = getDb();
      const out = tx(() => {
        db.prepare("INSERT INTO store_meta (key, kind, data) VALUES (?, ?, ?)")
          .run('k-commit', 'project', '{"name":"x"}');
        return 'done';
      });
      assert.equal(out, 'done', 'tx() returns the callback result');
      const row = db.prepare('SELECT kind FROM store_meta WHERE key = ?').get('k-commit');
      assert.equal(row.kind, 'project', 'the inserted row is committed');
    } },
    { name: 'tx() rolls back on throw', run: () => {
      const db = getDb();
      assert.throws(() => {
        tx(() => {
          db.prepare("INSERT INTO store_meta (key, kind, data) VALUES (?, ?, ?)")
            .run('k-rollback', 'project', '{}');
          throw new Error('boom');
        });
      }, /boom/, 'the original error propagates');
      const row = db.prepare('SELECT key FROM store_meta WHERE key = ?').get('k-rollback');
      assert.equal(row, undefined, 'the partial write was rolled back');
    } },
    { name: 'tx() is not nestable by default (single-level transaction)', run: () => {
      const db = getDb();
      assert.throws(() => {
        tx(() => {
          tx(() => {});
        });
      }, /transaction already active|nested/i);
    } },
  ]);
});

test('a start waits while another process holds the database: it does not give up at once', async (t) => {
  mkdirSync(worcaHome(), { recursive: true });
  const holder = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('CREATE TABLE held (a); BEGIN EXCLUSIVE; INSERT INTO held VALUES (1)');
    console.log('held');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, 300);
  `, join(worcaHome(), 'worca-cc.db')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise((r) => holder.once('close', r));
  await Promise.race([once(holder.stdout, 'data'), ended]);
  const wait = Atomics.wait;
  const gaveUp = t.mock.method(Atomics, 'wait', (...args) => wait(...args));
  const { user_version } = getDb().prepare('PRAGMA user_version').get();
  assert.equal(user_version, SCHEMA_VERSION);
  assert.equal(gaveUp.mock.callCount(), 0, 'the first try waited for the lock');
  assert.equal(await ended, 0);
});

