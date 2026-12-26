import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { createAskTools } from './helpers/ask-tools.mjs';
import { defaultToolDeps } from '../src/core/ask/tool-deps.mjs';
import { defaultCommentDeps } from '../src/core/ask/comment-deps.mjs';
import { addDiffComment, addDiffCommentReply, getDiffComment, listDiffComments } from '../src/core/diff-comments.mjs';
import { getDb } from '../src/core/db.mjs';
import { GUARDRAIL_PRESETS } from '../src/core/guardrails.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const PATCH = `diff --git a/src/a.js b/src/a.js
--- a/src/a.js
+++ b/src/a.js
@@ -1,3 +1,4 @@
 keep
-old
+new
+added
 line3
diff --git a/ok.txt b/ok.txt
--- a/ok.txt
+++ b/ok.txt
@@ -1 +1 @@
-before
+after
diff --git a/.env b/.env
--- a/.env
+++ b/.env
@@ -1 +1 @@
-A=ghp_abcdefghijklmnopqrstuvwxyz0123456789
+A=2
`;

async function realTools(extra = {}) {
  const projectDir = tmpDir('worca-dct-proj-');
  const seeded = await seedPipeline(projectDir, { title: 'Run', status: 'done' });
  await writeFile(join(seeded.dir, 'diff-patch.patch'), PATCH, 'utf8');
  const deps = { ...defaultToolDeps({ threadId: 'ask_00000001' }), ...defaultCommentDeps(), ...extra };
  return { tools: createAskTools(deps), run: seeded, deps };
}

test('add_diff_comment: author ask, anchor validated, line_text captured and listed with context; a bad anchor is an AskToolError', async () => {
  await checkRows([
    { name: 'add_diff_comment: author ask, anchor validated, line_text captured, then listed with context', run: async () => {
      const { tools, run } = await realTools();
      const added = await tools.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 3, body: 'flaky' });
      assert.match(added.comment.id, /^dc_[0-9a-f]{8}$/);
      assert.equal(added.comment.author, 'ask');
      assert.equal(added.comment.lineText, 'added');
      assert.equal(added.comment.runId, run.id, 'the reducer poke reads this');
      const listed = await tools.call('list_diff_comments', { id: run.id });
      assert.equal(listed.comments.length, 1);
      assert.equal(listed.comments[0].lineText, 'added');
      assert.deepEqual(listed.comments[0].context, [' keep', '-old', '+new', '+added', ' line3']);
      assert.equal(listed.comments[0].projectKey, null, 'always present so anchors round-trip');
      assert.equal(listed.patchAvailable, true);
    } },
    { name: 'add_diff_comment: a bad anchor is an AskToolError the model can act on', run: async () => {
      const { tools, run } = await realTools();
      for (const [input, re] of [
        [{ id: run.id, path: 'ghost.js', side: 'new', line: 1, body: 'x' }, /not a file of this run's diff/],
        [{ id: run.id, path: 'src/a.js', side: 'new', line: 99, body: 'x' }, /no new-side line 99/],
        [{ id: run.id, path: '.env', side: 'new', line: 1, body: 'x' }, /protected path/],
        [{ id: run.id, path: 'src/a.js', side: 'new', line: 1, body: 'x', memberProjectKey: 'p-00000001' }, /single project/],
      ]) {
        await assert.rejects(() => tools.call('add_diff_comment', input),
          (e) => { assert.equal(e.name, 'AskToolError'); assert.match(e.message, re); return true; }, JSON.stringify(input));
      }
      await assert.rejects(() => tools.call('add_diff_comment', { id: 'aaaaaaaa', path: 'a', side: 'new', line: 1, body: 'x' }),
        { message: 'add_diff_comment: run not found' });
    } },
  ]);
});

test('list_diff_comments: status filter, path filter, and a comment on a NOW-protected file is omitted', async () => {
  const { tools, run } = await realTools();
  const keep = await tools.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 2, body: 'keep' });
  addDiffComment({ storeKey: run.key, pipelineId: run.id, patchText: PATCH,
    path: 'ok.txt', side: 'new', line: 1, body: 'later-protected', author: 'user' });
  assert.equal((await tools.call('list_diff_comments', { id: run.id })).comments.length, 2, 'both visible today');
  const narrowed = createAskTools({
    ...defaultToolDeps({ threadId: 'ask_00000001' }), ...defaultCommentDeps(),
    protectedPaths: [...GUARDRAIL_PRESETS.secure.protectedPaths, 'ok.txt'],
  });
  assert.deepEqual((await narrowed.call('list_diff_comments', { id: run.id })).comments.map((c) => c.body), ['keep']);
  const hidden = listDiffComments(run.key, run.id).find((c) => c.path === 'ok.txt');
  await assert.rejects(() => narrowed.call('resolve_diff_comment', { commentId: hidden.id }),
    { message: 'resolve_diff_comment: comment not found' }, 'a now-protected comment is not echoable by id');
  assert.equal(getDiffComment(hidden.id).resolved, false, 'and it was not mutated either');
  await assert.rejects(() => tools.call('resolve_diff_comment', { commentId: keep.comment.id, resolved: 'false' }),
    { message: 'resolve_diff_comment: resolved must be true or false' });
  assert.equal((await tools.call('list_diff_comments', { id: run.id, status: 'resolved' })).comments.length, 0);
  await tools.call('resolve_diff_comment', { commentId: keep.comment.id });
  assert.equal((await tools.call('list_diff_comments', { id: run.id, status: 'resolved' })).comments.length, 1);
  assert.equal((await tools.call('list_diff_comments', { id: run.id, path: 'src/a.js' })).comments.length, 1);
  await assert.rejects(() => tools.call('list_diff_comments', { id: run.id, status: 'nope' }),
    { message: 'list_diff_comments: status must be all, unresolved or resolved' });
});

test('list_diff_comments: body, line_text and context all go through redact()', async () => {
  const token = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
  const { tools, run } = await realTools({ readDiffPatch: async () => PATCH.replace(' line3', ` line3 ${token}`) });
  await tools.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 4, body: `pasted ${token} by mistake` });
  const out = await tools.call('list_diff_comments', { id: run.id });
  assert.equal(JSON.stringify(out).includes(token), false);
  const [c] = out.comments;
  for (const text of [c.body, c.lineText, c.context.at(-1)]) assert.match(text, /ghp_<redacted>/);
});

test('resolve_diff_comment toggles; delete_diff_comment is permanent; unknown ids are tool errors', async () => {
  const { tools, run } = await realTools();
  const c = (await tools.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'old', line: 2, body: 'x' })).comment;
  assert.equal((await tools.call('resolve_diff_comment', { commentId: c.id })).comment.resolved, true);
  assert.equal((await tools.call('resolve_diff_comment', { commentId: c.id, resolved: false })).comment.resolved, false);
  const gone = await tools.call('delete_diff_comment', { commentId: c.id });
  assert.deepEqual(gone, { ok: true, commentId: c.id, comment: { runId: run.id, storeKey: run.key } });
  assert.equal(getDiffComment(c.id), null);
  await assert.rejects(() => tools.call('delete_diff_comment', { commentId: c.id }),
    { message: 'delete_diff_comment: comment not found' });
  await assert.rejects(() => tools.call('resolve_diff_comment', { commentId: '' }),
    { message: 'resolve_diff_comment: commentId is required' });
  await assert.rejects(() => tools.call('resolve_diff_comment', { commentId: 'nope' }),
    { message: 'resolve_diff_comment: comment not found' });
});

test('list_diff_comments: a patch-less run still lists, just without context', async () => {
  const { run } = await realTools();
  const withPatch = createAskTools({ ...defaultToolDeps({ threadId: 'ask_00000001' }), ...defaultCommentDeps() });
  await withPatch.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 1, body: 'x' });
  const noPatch = createAskTools({
    ...defaultToolDeps({ threadId: 'ask_00000001' }), ...defaultCommentDeps(),
    readDiffPatch: async () => null,
  });
  const out = await noPatch.call('list_diff_comments', { id: run.id });
  assert.equal(out.patchAvailable, false);
  assert.equal(out.comments[0].lineText, 'keep', 'the snapshot is always present');
  assert.equal(out.comments[0].context, undefined, 'context is omitted, never faked');
});

test('the read filter unquotes, so a legacy C-quoted path is still refused', async () => {
  const { tools, run } = await realTools();
  const c = (await tools.call('add_diff_comment',
    { id: run.id, path: 'src/a.js', side: 'new', line: 3, body: 'legacy' })).comment;
  getDb().prepare('UPDATE diff_comments SET old_path = ? WHERE id = ?')
    .run('"a/old\\tsecret.pem"', c.id);

  const listed = await tools.call('list_diff_comments', { id: run.id });
  assert.deepEqual(listed.comments.map((x) => x.id), [],
    'the quoted old path is unquoted before the glob test, so the row is dropped');
  await assert.rejects(() => tools.call('resolve_diff_comment', { commentId: c.id }),
    { message: 'resolve_diff_comment: comment not found' },
    'and it is not echoable by id either');
});

test('a comment in a protected folder stays hidden, stored with or without the a/ or b/ of a diff', async () => {
  const { tools, run } = await realTools({ protectedPaths: ['config/prod/**', 'a/keys/**'] });
  const { comment } = await tools.call('add_diff_comment', { id: run.id, path: 'ok.txt', side: 'new', line: 1, body: 'x' });
  for (const [path, seen] of [['config/prod/db.txt', 0], ['b/config/prod/db.txt', 0], ['a/keys/db.txt', 0], ['b/ok.txt', 1]]) {
    getDb().prepare('UPDATE diff_comments SET path = ? WHERE id = ?').run(path, comment.id);
    assert.equal((await tools.call('list_diff_comments', { id: run.id })).comments.length, seen, path);
  }
});

test('delete_diff_comment applies the SAME protected-path guard as resolve, and never touches a user comment', async () => {
  const { tools, run } = await realTools();
  const doomed = addDiffComment({ storeKey: run.key, pipelineId: run.id, patchText: PATCH,
    path: 'ok.txt', side: 'new', line: 1, body: 'later-protected', author: 'ask' });
  const narrowed = createAskTools({
    ...defaultToolDeps({ threadId: 'ask_00000001' }), ...defaultCommentDeps(),
    protectedPaths: [...GUARDRAIL_PRESETS.secure.protectedPaths, 'ok.txt'],
  });
  await assert.rejects(() => narrowed.call('delete_diff_comment', { commentId: doomed.id }),
    { message: 'delete_diff_comment: comment not found' },
    'a comment the guard hides is not destroyable by id either');
  assert.ok(getDiffComment(doomed.id), 'and the row is still there');
  await assert.rejects(() => narrowed.call('delete_diff_comment', { commentId: 'dc_00000000' }),
    { message: 'delete_diff_comment: comment not found' });

  const mine = addDiffComment({ storeKey: run.key, pipelineId: run.id, patchText: PATCH,
    path: 'src/a.js', side: 'new', line: 2, body: 'my note', author: 'user' });
  await assert.rejects(() => tools.call('delete_diff_comment', { commentId: mine.id }),
    /only comments Ask wrote can be deleted/);
  assert.ok(getDiffComment(mine.id), 'still there');
  assert.equal((await tools.call('resolve_diff_comment', { commentId: mine.id })).comment.resolved, true,
    'resolve is still allowed on a user comment — that is the 90% case');

  const ok = (await tools.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 3, body: 'x' })).comment;
  assert.deepEqual(await tools.call('delete_diff_comment', { commentId: ok.id }),
    { ok: true, commentId: ok.id, comment: { runId: run.id, storeKey: run.key } });
  assert.equal(getDiffComment(ok.id), null);
});

test('list_diff_comments hands the protected filter DOWN, so a guarded row never costs a parse', async () => {
  const { run } = await realTools();
  const real = defaultCommentDeps();
  const base = defaultToolDeps({ threadId: 'ask_00000001' });
  await createAskTools({ ...base, ...real }).call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 2, body: 'keep' });
  addDiffComment({ storeKey: run.key, pipelineId: run.id, patchText: PATCH,
    path: 'ok.txt', side: 'new', line: 1, body: 'later-protected', author: 'user' });
  let opts = null;
  const narrowed = createAskTools({
    ...base,
    comments: { ...real.comments, list: (k, id, o) => { opts = o; return real.comments.list(k, id, o); } },
    protectedPaths: [...GUARDRAIL_PRESETS.secure.protectedPaths, 'ok.txt'],
  });
  const out = await narrowed.call('list_diff_comments', { id: run.id });
  assert.deepEqual(out.comments.map((c) => c.body), ['keep'], 'the guarded row is still omitted');
  assert.equal(opts.keep({ path: 'ok.txt', oldPath: null }), false, 'the caller\'s guard reached the bundle');
  const rows = real.comments.list(run.key, run.id, { patchText: PATCH, keep: (c) => c.path !== 'ok.txt' });
  assert.deepEqual(rows.map((r) => r.path), ['src/a.js']);
  assert.ok(Array.isArray(rows[0].context) && rows[0].context.length, 'the kept row still gets its context');
});

test('reply_to_diff_comment: replies as "ask" under a root, nests in list_diff_comments, one level, guarded by the read filter', async () => {
  const { tools, run } = await realTools();
  const root = (await tools.call('add_diff_comment', { id: run.id, path: 'src/a.js', side: 'new', line: 3, body: 'root' })).comment;
  const r = await tools.call('reply_to_diff_comment', { commentId: root.id, body: '  on it  ' });
  assert.equal(r.comment.parentId, root.id);
  assert.equal(r.comment.author, 'ask');
  assert.equal(r.comment.body, 'on it');
  assert.equal(r.comment.runId, run.id, 'the reducer poke reads this');
  assert.equal(r.comment.storeKey, run.key);
  addDiffCommentReply({ parentId: root.id, body: 'thanks', author: 'user' });
  const listed = await tools.call('list_diff_comments', { id: run.id });
  assert.deepEqual(listed.comments.map((c) => c.id), [root.id], 'roots only at the top');
  assert.equal(listed.comments[0].parentId, null);
  assert.deepEqual(listed.comments[0].replies.map((x) => [x.body, x.author]), [['on it', 'ask'], ['thanks', 'user']]);
  assert.ok(Array.isArray(listed.comments[0].context) && listed.comments[0].context.length,
    'the root keeps its hunk context');
  assert.ok(!('context' in listed.comments[0].replies[0]), 'and a reply carries none');
  const rows = defaultCommentDeps().comments.list(run.key, run.id, { patchText: PATCH });
  const rootRow = rows.find((c) => c.id === root.id);
  const replyRow = rows.find((c) => c.parentId === root.id);
  assert.ok(Array.isArray(rootRow.context) && rootRow.context.length, 'the root row really was parsed');
  assert.ok(!('context' in replyRow), 'a reply never costs a whole-patch parse');
  await assert.rejects(() => tools.call('reply_to_diff_comment', { commentId: r.comment.id, body: 'nested' }),
    { message: /reply_to_diff_comment: replies cannot be nested/ });
  await assert.rejects(() => tools.call('reply_to_diff_comment', { commentId: root.id, body: '  ' }),
    { message: 'reply_to_diff_comment: body is required' });
  await assert.rejects(() => tools.call('reply_to_diff_comment', { commentId: '', body: 'x' }),
    { message: 'reply_to_diff_comment: commentId is required' });
  await assert.rejects(() => tools.call('reply_to_diff_comment', { commentId: 'dc_00000000', body: 'x' }),
    { message: 'reply_to_diff_comment: comment not found' });
  await assert.rejects(() => tools.call('resolve_diff_comment', { commentId: r.comment.id }),
    { message: /resolve_diff_comment: replies cannot be resolved/ }, 'a reply id is refused, not crashed');
  const hidden = addDiffComment({ storeKey: run.key, pipelineId: run.id, patchText: PATCH,
    path: 'ok.txt', side: 'new', line: 1, body: 'later-protected', author: 'user' });
  const narrowed = createAskTools({
    ...defaultToolDeps({ threadId: 'ask_00000001' }), ...defaultCommentDeps(),
    protectedPaths: [...GUARDRAIL_PRESETS.secure.protectedPaths, 'ok.txt'],
  });
  await assert.rejects(() => narrowed.call('reply_to_diff_comment', { commentId: hidden.id, body: 'x' }),
    { message: 'reply_to_diff_comment: comment not found' });
  assert.equal(listDiffComments(run.key, run.id).filter((c) => c.parentId === hidden.id).length, 0, 'and nothing was written');
  assert.deepEqual(await tools.call('delete_diff_comment', { commentId: r.comment.id }),
    { ok: true, commentId: r.comment.id, comment: { runId: run.id, storeKey: run.key } });
});

test('delete_diff_comment refuses an ask ROOT that carries a reply the user wrote, and deletes one whose replies are all its own', async () => {
  const { tools, run } = await realTools();
  const root = (await tools.call('add_diff_comment',
    { id: run.id, path: 'src/a.js', side: 'new', line: 3, body: 'ask root' })).comment;
  const theirs = addDiffCommentReply({ parentId: root.id, body: 'my answer', author: 'user' });
  const ours = (await tools.call('reply_to_diff_comment', { commentId: root.id, body: 'and mine' })).comment;
  await assert.rejects(() => tools.call('delete_diff_comment', { commentId: root.id }),
    { message: 'delete_diff_comment: this comment has replies from the user — delete your own reply instead' });
  assert.ok(getDiffComment(root.id), 'the root is still there');
  assert.ok(getDiffComment(theirs.id), 'and so is the user\'s reply');
  assert.ok(getDiffComment(ours.id), 'nothing at all was deleted');

  await tools.call('delete_diff_comment', { commentId: ours.id });
  assert.equal(getDiffComment(ours.id), null);

  const mine = (await tools.call('add_diff_comment',
    { id: run.id, path: 'src/a.js', side: 'new', line: 2, body: 'ask root 2' })).comment;
  const kid = (await tools.call('reply_to_diff_comment', { commentId: mine.id, body: 'own reply' })).comment;
  assert.deepEqual(await tools.call('delete_diff_comment', { commentId: mine.id }),
    { ok: true, commentId: mine.id, comment: { runId: run.id, storeKey: run.key } });
  assert.equal(getDiffComment(mine.id), null);
  assert.equal(getDiffComment(kid.id), null, 'the cascade took its own reply with it');

  const userRoot = addDiffComment({ storeKey: run.key, pipelineId: run.id, patchText: PATCH,
    path: 'src/a.js', side: 'new', line: 1, body: 'their note', author: 'user' });
  await assert.rejects(() => tools.call('delete_diff_comment', { commentId: userRoot.id }),
    /only comments Ask wrote can be deleted/);
  assert.ok(getDiffComment(userRoot.id), 'still there');
});
