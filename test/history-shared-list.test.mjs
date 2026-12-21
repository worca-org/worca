// test/history-shared-list.test.mjs
// GET /api/history and the PR enrichment share one History build: callers that meet a running build join it, a
// finished build is reused for about two seconds, and any database write since the build started gives a fresh one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb, dbPath, closeDb, onDbClose } from '../src/core/db.mjs';
import { listAllPipelinesShared } from '../src/core/artifacts.mjs';

useTempHome(after, 'worca-cc-shared-list-');
const proj = tmpDir('worca-cc-shared-list-proj-');
after(() => closeDb());

let seeded = null;
async function seed() {
  if (!seeded) seeded = await seedPipeline(proj, { title: 'first title', status: 'done' });
  return seeded;
}
const retitle = (id, title) => getDb().prepare('UPDATE pipelines SET title = ? WHERE id = ?').run(title, id);
const titleOf = (rows, id) => rows.find((r) => r.id === id)?.title;

test('two shared calls with no write between them run one build, joined while it runs and reused once it ended', async () => {
  await seed();
  closeDb();   // no earlier build of this file
  const a = listAllPipelinesShared();
  const b = listAllPipelinesShared();
  assert.equal(a, b, 'the second call joins the running build');
  const rows = await a;
  assert.equal(await listAllPipelinesShared(), rows, 'a finished build is reused');
});

test('a row written through getDb() gives a fresh build, also when the write lands while a build runs', async () => {
  const { id } = await seed();
  const before = await listAllPipelinesShared();
  retitle(id, 'after a finished build');
  const fresh = await listAllPipelinesShared();
  assert.notEqual(fresh, before);
  assert.equal(titleOf(fresh, id), 'after a finished build');

  const running = listAllPipelinesShared();
  retitle(id, 'during a build');
  const next = listAllPipelinesShared();
  assert.notEqual(next, running, 'a caller after the write never joins the older build');
  assert.equal(titleOf(await next, id), 'during a build');
  await running;
});

test('a commit from another connection (the CLI, a chat tool) gives a fresh build', async () => {
  const { id } = await seed();
  const before = await listAllPipelinesShared();
  const other = new DatabaseSync(dbPath());
  try { other.prepare('UPDATE pipelines SET title = ? WHERE id = ?').run('from another process', id); } finally { other.close(); }
  const fresh = await listAllPipelinesShared();
  assert.notEqual(fresh, before);
  assert.equal(titleOf(fresh, id), 'from another process');
});

test('a finished build older than the window is built again, though nothing was written', async (t) => {
  await seed();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const before = await listAllPipelinesShared();
  t.mock.timers.tick(1000);
  assert.equal(await listAllPipelinesShared(), before, 'still inside the window');
  t.mock.timers.tick(2500);
  assert.notEqual(await listAllPipelinesShared(), before, 'the window ended');
});

test('closing the database forgets the shared build, and its close hooks run', async () => {
  await seed();
  const before = await listAllPipelinesShared();
  let closed = 0;
  onDbClose(() => { closed += 1; });
  closeDb();
  assert.equal(closed, 1);
  assert.notEqual(await listAllPipelinesShared(), before);
});

test('a failed build is not kept: the next caller builds again', async () => {
  await seed();
  closeDb();
  const db = getDb();
  const prepare = db.prepare.bind(db);
  let fail = true;
  db.prepare = (sql) => {
    if (fail && /FROM pipelines\s+WHERE archived_at/.test(sql)) { fail = false; throw new Error('disk gone'); }
    return prepare(sql);
  };
  try {
    await assert.rejects(listAllPipelinesShared(), /disk gone/);
    assert.ok((await listAllPipelinesShared()).length >= 1, 'the next call builds');
  } finally {
    delete db.prepare;
  }
});
