// test/chat-widgets-readers.test.mjs — the real readers of the server's widget check (plan 01 C4, README S5):
// what a row may bind or open. A real run and attachment on a temp home.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { recordArtifact } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { createThread, appendMessage, addAttachment } from '../src/core/ask/store.mjs';
import { widgetTargetReaders } from '../src/core/chat-widgets/readers.mjs';

useTempHome(after);
const projectDir = mkdtempSync(join(tmpdir(), 'worca-widget-readers-'));
after(() => rmSync(projectDir, { recursive: true, force: true }));

const r = widgetTargetReaders();
const setRow = (sql, id) => getDb().prepare(sql).run(id);

test('a run and its file: there, exact path only, and a malformed id is not there', async () => {
  const run = await seedPipeline(projectDir, { title: 'R', status: 'done' });
  writeFileSync(join(run.dir, 'plan.md'), '# plan');
  recordArtifact(run.id, 'plan', 'plan.md');
  assert.equal(r.run(run.id), true);
  assert.equal(await r.artifact(run.id, 'plan.md'), true);
  assert.equal(await r.artifact(run.id, 'x/plan.md'), false, 'the resolver\'s suffix match opens another path: refused');
  assert.equal(await r.artifact(run.id, 'nope.md'), false);
  assert.equal(await r.artifact(run.id, ''), false);
  // The row lookup lower-cases the id; the reader still wants the run id's own form.
  assert.equal(r.run(run.id.toUpperCase()), false);
  assert.equal(await r.artifact(run.id.toUpperCase(), 'plan.md'), false);
  assert.equal(r.run('0badc0de'), false);
});

test('a deleted run and a test try are not in reach', async () => {
  const run = await seedPipeline(projectDir, { title: 'D', status: 'done' });
  writeFileSync(join(run.dir, 'plan.md'), '# plan');
  recordArtifact(run.id, 'plan', 'plan.md');
  setRow("UPDATE pipelines SET deleted_at = '2026-12-01T00:00:00Z' WHERE id = ?", run.id);
  assert.equal(r.run(run.id), false);
  assert.equal(await r.artifact(run.id, 'plan.md'), false);
  setRow('UPDATE pipelines SET deleted_at = NULL, is_test = 1 WHERE id = ?', run.id);
  assert.equal(r.run(run.id), false);
  assert.equal(await r.artifact(run.id, 'plan.md'), false);
  setRow('UPDATE pipelines SET is_test = 0 WHERE id = ?', run.id);
  assert.equal(r.run(run.id), true, 'the same run back in reach');
});

test('an attachment only in its own chat, and only under the store\'s id form', () => {
  const own = createThread();
  const other = createThread();
  const m = appendMessage(own.id, { role: 'user', blocks: [{ kind: 'text', text: 'x' }] });
  const att = addAttachment(own.id, m.id ?? m, { name: 'n.md', text: 'hello' });
  assert.equal(r.attachment(own.id, att.id), true);
  assert.equal(r.attachment(other.id, att.id), false);
  getDb().prepare('UPDATE ask_attachments SET id = ? WHERE id = ?').run('att_nothex!', att.id);
  assert.equal(r.attachment(own.id, 'att_nothex!'), false, 'a row this store never minted is not there');
  assert.equal(r.attachment(own.id, 7), false);
});

test('groups and proposals: none until 01-4', async () => {
  assert.equal(r.sequence('seq_0123456789ab'), false);
  assert.deepEqual(await r.proposal('ask_00000000', 'propose_run', {}),
    { ok: false, errors: ['buttons are not available yet; leave buttons out'] });
});
