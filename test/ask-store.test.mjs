import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createConversation } from '../src/core/chat/conversations.mjs';
import { askRoot, attachmentsDir, createThread, getThread, deleteThread, sweepEmptyThreads, appendMessage, listMessages, addAttachment, readAttachmentText, attachmentPath } from '../src/core/ask/store.mjs';

const HOME = useTempHome(after);

test('appendMessage: concurrent writer processes lose no row (the tx takes the write lock up front)', async () => {
  const t = createThread({ model: 'claude-opus-5-5', effort: 'high' });
  const storeUrl = new URL('../src/core/ask/store.mjs', import.meta.url).href;
  const KIDS = 3;
  const PER_KID = 40;
  const childScript = `
    const delay = Math.max(0, Number(process.env.__ASK_START_AT__) - Date.now());
    import(${JSON.stringify(storeUrl)}).then(({ appendMessage }) => {
      setTimeout(() => {
        try {
          for (let i = 0; i < ${PER_KID}; i++) {
            appendMessage(process.env.__ASK_THREAD__, { role: 'user', text: process.env.__ASK_TAG__ + ':' + i });
          }
          process.exit(0);
        } catch (err) { console.error(String((err && err.message) || err)); process.exit(1); }
      }, delay);
    }).catch((err) => { console.error(String((err && err.message) || err)); process.exit(1); });
  `;
  const startAt = Date.now() + 300;
  const kids = Array.from({ length: KIDS }, (_, k) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', childScript], {
      env: { ...process.env, WORCA_HOME: HOME, __ASK_START_AT__: String(startAt), __ASK_THREAD__: t.id, __ASK_TAG__: `k${k}` },
    });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code, err: err.trim().split('\n').filter(Boolean).pop() || '' }));
  }));
  const results = await Promise.all(kids);
  assert.deepEqual(results.map((r) => [r.code, r.err]), Array.from({ length: KIDS }, () => [0, '']),
    'no writer is refused: with busy_timeout the loser queues, it does not fail');
  const rows = listMessages(t.id);
  assert.equal(rows.length, KIDS * PER_KID, 'every append landed');
  assert.deepEqual(rows.map((m) => m.seq), Array.from({ length: KIDS * PER_KID }, (_, i) => i + 1), 'seqs are unique and gapless');
  for (let k = 0; k < KIDS; k++) {
    assert.equal(rows.filter((m) => m.text.startsWith(`k${k}:`)).length, PER_KID, `writer k${k} kept all its rows`);
  }
});

test('an id the store never minted is refused by deleteThread (rm -rf never leaves askRoot) and by the attachment write/read paths', async () => {
  await checkRows([
    { name: 'deleteThread refuses an id the store never minted — the rm -rf can never leave askRoot()', run: () => {
      const home = worcaHome();
      const keeper = createThread();
      const km = appendMessage(keeper.id, { role: 'user', text: 'keep me' });
      addAttachment(keeper.id, km.id, { name: 'k.md', text: 'keep' });
      const db = getDb();
      const old = '2000-01-01T00:00:00.000Z';
      for (const bad of ['..', '', '../..']) {
        db.prepare('INSERT INTO ask_threads (id, created_at, updated_at) VALUES (?, ?, ?)').run(bad, old, old);
      }
      assert.equal(deleteThread('..'), false, 'a traversal id is refused outright');
      assert.equal(deleteThread(''), false);
      const inChannel = createThread();
      createConversation({ plugin: 'slack-chat', channelId: 'main', platform: 'slack', parentChatId: 'C1', chatId: 'T1', ownerUserId: 'U1', worcaIdentity: 'local', askThreadId: inChannel.id });
      db.prepare('UPDATE ask_threads SET created_at = ?, updated_at = ? WHERE id = ?').run(old, old, inChannel.id);
      assert.equal(sweepEmptyThreads({ olderThanMs: 24 * 60 * 60 * 1000 }), 0, 'the sweep counts only rows it really deleted');
      assert.ok(getThread(inChannel.id), 'a chat that a channel is bound to stays, although it is old and empty');
      assert.ok(existsSync(home), 'the worca home survives');
      assert.ok(existsSync(join(home, 'worca-cc.db')), 'and so does the database');
      assert.ok(existsSync(join(askRoot(), keeper.id)), "another thread's attachment root survives");
      assert.ok(getThread(keeper.id), 'and its rows');
      db.prepare('DELETE FROM ask_threads WHERE id IN (?, ?, ?)').run('..', '', '../..');
    } },
    { name: 'the attachment WRITE and READ paths refuse an id the store never minted', run: () => {
      const home = worcaHome();
      const db = getDb();
      const old = '2000-01-01T00:00:00.000Z';
      const badThreads = ['..', '../../etc'];
      for (const bad of badThreads) {
        db.prepare('INSERT INTO ask_threads (id, created_at, updated_at) VALUES (?, ?, ?)').run(bad, old, old);
        assert.throws(() => attachmentsDir(bad), /thread id/, `attachmentsDir refuses ${bad}`);
        assert.throws(() => addAttachment(bad, null, { name: 'x.txt', text: 'SECRET' }), /thread id/, `addAttachment refuses ${bad}`);
      }
      assert.ok(!existsSync(join(askRoot(), '..', 'att')), 'nothing was written next to the ask root');
      assert.ok(!existsSync(join(home, '..', 'etc', 'att')), 'and nothing outside the worca home');

      const t = createThread();
      const m = appendMessage(t.id, { role: 'user', text: 'hi' });
      const good = addAttachment(t.id, m.id, { name: 'k.md', text: 'keep' });
      const outside = '../../../server-notes';
      writeFileSync(join(attachmentsDir(t.id), `${outside}.txt`), 'SECRET');
      db.prepare('INSERT INTO ask_attachments (id, thread_id, message_id, name, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(outside, t.id, m.id, 'notes', 0, old);
      assert.equal(readAttachmentText(t.id, outside), null, 'an attachment id that leads to a file outside the chat reads nothing');
      assert.equal(attachmentPath(t.id, outside), null, 'and gives no path');
      assert.deepEqual(readAttachmentText(t.id, good.id), { ...good, text: 'keep' }, 'a real attachment still reads');

      db.prepare('DELETE FROM ask_attachments WHERE id = ?').run(outside);
      db.prepare('DELETE FROM ask_threads WHERE id IN (?, ?)').run(...badThreads);
    } },
  ]);
});

