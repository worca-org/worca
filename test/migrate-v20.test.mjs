import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, _resetForTests, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, shape } from './helpers/db-shape.mjs';
import { createThread, appendMessage, finishMessage, deleteThread } from '../src/core/ask/store.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

const tableNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
const indexNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);

const ids = {};

test('v19 -> v20 creates ask_cost_ledger, backfills costed messages, and a re-run adds nothing', async () => {
  await checkRows([
    { name: 'v19 -> v20 creates ask_cost_ledger and backfills costed messages', run: async () => {
      const db = getDb();
      assert.ok(tableNames(db).includes('ask_cost_ledger'), 'fresh DB gets the table from the ladder');
      assert.ok(indexNames(db).includes('idx_ask_cost_ledger_ts'));
      assert.equal(db.prepare(
        "SELECT tbl_name FROM sqlite_master WHERE type='index' AND name='idx_ask_cost_ledger_ts'"
      ).get().tbl_name, 'ask_cost_ledger', 'the ts index is on ask_cost_ledger');

      const t1 = createThread(); ids.t1 = t1.id;
      const m1 = appendMessage(t1.id, { role: 'assistant', text: '', status: 'streaming', model: 'claude-opus-5-5' });
      finishMessage(m1.id, { text: 'a', blocks: [], status: 'done', reason: null,
        usage: { input: 1000, output: 400, cacheRead: 50, cacheCreation: 50 }, costUsd: 0.42, durationMs: 5 });
      ids.m1 = m1.id;
      const m2 = appendMessage(t1.id, { role: 'assistant', text: '', status: 'streaming' });
      finishMessage(m2.id, { text: 'b', blocks: [], status: 'stopped', reason: 'user',
        usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: null, durationMs: 5 });
      const m3 = appendMessage(t1.id, { role: 'assistant', text: '', status: 'streaming' });
      finishMessage(m3.id, { text: 'c', blocks: [], status: 'done', reason: null,
        usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 0, durationMs: 5 });
      const m4 = appendMessage(t1.id, { role: 'assistant', text: '', status: 'streaming' });
      finishMessage(m4.id, { text: 'd', blocks: [], status: 'done', reason: null,
        usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 0.1, durationMs: 5 });
      db.prepare('UPDATE ask_messages SET created_at = ? WHERE id = ?').run('not-a-date', m4.id);
      const m5 = appendMessage(t1.id, { role: 'assistant', text: '', status: 'streaming' });
      finishMessage(m5.id, { text: 'e', blocks: [], status: 'done', reason: null,
        usage: null, costUsd: 0.08, durationMs: 5 });
      ids.m5 = m5.id;

      const t2 = createThread();
      const m6 = appendMessage(t2.id, { role: 'assistant', text: '', status: 'streaming' });
      finishMessage(m6.id, { text: 'f', blocks: [], status: 'done', reason: null,
        usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 9, durationMs: 5 });
      deleteThread(t2.id);

      db.exec('DROP TABLE IF EXISTS ask_cost_ledger');
      db.exec('PRAGMA user_version = 19');
      _resetForTests();
      const db2 = getDb();

      assert.equal(db2.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.ok(tableNames(db2).includes('ask_cost_ledger'));
      assert.ok(indexNames(db2).includes('idx_ask_cost_ledger_ts'));
      assert.deepEqual(shape(db2), FRESH);

      const rows = db2.prepare('SELECT * FROM ask_cost_ledger').all();
      assert.equal(rows.length, 2, 'only the costed, parseable messages backfill');
      const byMsg = new Map(rows.map((r) => [r.message_id, r]));
      const r1 = byMsg.get(ids.m1);
      assert.ok(r1, 'm1 backfilled');
      assert.equal(r1.thread_id, ids.t1);
      assert.equal(r1.amount_usd, 0.42);
      assert.equal(r1.tokens, 1500);
      assert.equal(r1.model, 'claude-opus-5-5');
      assert.equal(r1.ts, Date.parse(
        db2.prepare('SELECT created_at FROM ask_messages WHERE id = ?').get(ids.m1).created_at));
      const r5 = byMsg.get(ids.m5);
      assert.ok(r5, 'm5 backfilled');
      assert.equal(r5.amount_usd, 0.08);
      assert.equal(r5.tokens, null, 'NULL usage backfills tokens NULL');
      assert.equal(r5.model, null, 'a message without a model backfills model NULL');
    } },
    { name: 're-running the v20 step is a no-op: no duplicate rows', run: () => {
      getDb().exec('PRAGMA user_version = 19');
      _resetForTests();
      const db = getDb();
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ask_cost_ledger').get().n, 2,
        'the NOT EXISTS guard suppresses re-inserts');
    } },
  ]);
});

