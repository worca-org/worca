// src/core/ask/comment-tools.mjs
// The chat's tools for the line comments on a run's diff (docs/chat.md): list, add, reply, resolve, delete.
// No imports: the store comes in through deps.comments (comment-deps.mjs). A comment on a protected path is neither shown nor
// changed.

/** The diff comment tools. Listed in every chat. */
export function commentToolFamily({ deps, L, SCHEMA, str, AskToolError, resolveRow, isProtectedBasename, unquoteToken, unquoteDiffPath }) {
  // The History store key of a pipelines row — the same mapping lookupPipelineRow
  // reverses. Comments are keyed the way History is.
  const storeKeyOf = (row) => ((row.target === 'workspace' || row.workspace_key)
    ? `workspaces/${row.workspace_key}` : row.project_key);

  /**
   * Return exactly what changed — never the whole run, never the patch. runId and
   * storeKey are here because the parent process turns a successful write into the
   * diff-comments-changed poke by reading them back out of the tool result
   * (events.mjs); they are useful to the model too, since they say which run a
   * comment belongs to.
   */
  const shapeComment = (c) => ({
    id: c.id, runId: c.pipelineId, storeKey: c.storeKey, path: c.path, projectKey: c.projectKey,
    side: c.side, line: c.line,
    lineText: deps.redact(c.lineText), body: deps.redact(c.body), author: c.author,
    resolved: c.resolved, resolvedAt: c.resolvedAt, sentRunId: c.sentRunId, createdAt: c.createdAt,
    parentId: c.parentId ?? null,
  });

  // Comment failures are model-actionable -> AskToolError text, never a crash.
  const asCommentError = (tool, err) => (err && err.name === 'DiffCommentError'
    ? new AskToolError(`${tool}: ${err.message}`) : err);

  // Does this path hit the protected floor? UNQUOTE FIRST: git C-quotes any name
  // holding '"', '\\', a tab or a control byte (and, in patches persisted before
  // core.quotePath=false was pinned, any non-ASCII name), and a stored path can
  // carry that literal — `"a/old\tsecret.pem"` does not match `*.pem`. Both the
  // prefixed and the stripped form are tested: a `--- `-derived path keeps its a/
  // or b/ prefix while a `rename from`-derived one does not, and stripping blindly
  // would weaken the slash-anchored `**/secrets/**` pattern.
  const guardedPath = (p) => {
    if (!p) return false;
    const s = String(p);
    const inner = unquoteToken(s);
    const real = inner === null ? s : unquoteDiffPath(inner);
    return isProtectedBasename(real, deps.protectedPaths)
      || isProtectedBasename(real.replace(/^[ab]\//, ''), deps.protectedPaths);
  };

  // The read filter shared by EVERY tool that echoes or mutates a comment by id
  // (D5: "the read is the authority"). BOTH rename sides: -M makes a rename+edit
  // one section under its NEW name, and old_path is persisted for exactly this
  // check — which must keep working once the patch itself is gone.
  const commentBlocked = (c) => !!c && (guardedPath(c.path) || guardedPath(c.oldPath));
  const redactLines = (lines) => (deps.redactLines ? deps.redactLines(lines) : lines.map((l) => deps.redact(l)));

  const defs = [
    { name: 'list_diff_comments',
      description: 'List the internal review comments anchored to a run\'s diff lines as THREADS, ordered by file then line then when they were written. Every entry is a thread\'s first comment and carries that thread\'s replies nested under `replies`, oldest first; a reply is never returned on its own at the top level, and a thread\'s replies share its anchor and its resolved state. status filters them (all | unresolved | resolved, default all); path narrows to one file. Every comment carries line_text — the snapshot of the line it was anchored to, taken when it was written, so it stays readable even though the source branch has moved on. When the patch is still readable, a few surrounding hunk lines come with each thread root. Comments on credential files are never listed.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('run id'), projectKey: SCHEMA.s('scope to a project'), workspaceId: SCHEMA.s('scope to a workspace'),
        status: SCHEMA.s('all | unresolved | resolved (default all)'), path: SCHEMA.s('only this file path') }, ['id']) },
    { name: 'add_diff_comment',
      description: 'Add an internal comment (authored by you) on one line of a run\'s diff. side is "old" for a removed line — give its OLD line number — and "new" for an added or context line. A workspace run also needs memberProjectKey, naming which member project the file belongs to; it is never guessed. The anchor is checked against the stored patch, so an unknown file, side or line is refused rather than saved wrong.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('run id'), projectKey: SCHEMA.s('scope to a project'), workspaceId: SCHEMA.s('scope to a workspace'),
        memberProjectKey: SCHEMA.s('workspace runs: which member project owns this file (from get_run_diff files[].projectKey)'),
        path: SCHEMA.s('file path as it appears in the diff'), side: SCHEMA.s('"old" or "new"'),
        line: SCHEMA.i('line number on that side', 1, Number.MAX_SAFE_INTEGER),
        body: SCHEMA.s(`the comment text (max ${L.commentBodyMaxChars} chars)`) }, ['id', 'path', 'side', 'line', 'body']) },
    { name: 'reply_to_diff_comment',
      description: 'Reply inside the thread of one diff comment (authored by you). commentId is the thread\'s FIRST comment — a dc_… id from list_diff_comments, or the id quoted in the user\'s "[diff comment dc_… — path:line (side)]" reference. Replies to a reply are refused (threads are one level deep). Use it when the user asks you to answer, explain or respond to a comment, so the answer sits next to the code. A reply never resolves anything.',
      inputSchema: SCHEMA.obj({ commentId: SCHEMA.s('id of the thread\'s first comment (dc_…)'),
        body: SCHEMA.s(`the reply text (max ${L.commentBodyMaxChars} chars)`) }, ['commentId', 'body']) },
    { name: 'resolve_diff_comment',
      description: 'Mark one diff comment resolved, or reopen it with resolved:false. Nothing is deleted, and resolving is never automatic — do it only when the user asks.',
      inputSchema: SCHEMA.obj({ commentId: SCHEMA.s('comment id (dc_…) from list_diff_comments'),
        resolved: SCHEMA.b('true to resolve (default), false to reopen') }, ['commentId']) },
    { name: 'delete_diff_comment',
      description: 'Permanently delete one diff comment YOU wrote (author "ask"). The user\'s own comments cannot be deleted here — they delete those from the Diff tab. There is no undo and no history — confirm with the user before deleting anything, and always before deleting several.',
      inputSchema: SCHEMA.obj({ commentId: SCHEMA.s('comment id (dc_…) from list_diff_comments') }, ['commentId']) },
  ];

  const handlers = {
    async list_diff_comments(input) {
      const row = await resolveRow(input, 'list_diff_comments');
      const status = str(input.status) || 'all';
      if (!['all', 'unresolved', 'resolved'].includes(status)) {
        throw new AskToolError('list_diff_comments: status must be all, unresolved or resolved');
      }
      // Archived runs return null here (get_run_diff's posture); the comments still
      // list, they simply lose their surrounding context. line_text is always there,
      // which is exactly what it exists for.
      const patchText = row.archived_at ? null : await deps.readDiffPatch(row);
      const raw = deps.comments.list(storeKeyOf(row), row.id,
        { status, path: str(input.path) || null, patchText, keep: (c) => !commentBlocked(c) });
      // The READ is the authority, exactly as in get_run_diff: creation already
      // refuses protected anchors, but a preset can GROW afterwards, so re-evaluate
      // now and omit the whole comment rather than trim it. BOTH sides, because a
      // rename+edit is one section under its new name (old_path is persisted for
      // exactly this check, which must also work once the patch is gone).
      // Re-applied here even though `keep` was handed to the bundle above: the
      // filter is this module's guarantee, not the bundle's, and it costs nothing
      // on rows that are already gone.
      const visible = raw.filter((c) => !commentBlocked(c));
      // Threads (D7): roots at the top, each with its replies nested in creation
      // order. A reply whose root the guard dropped is dropped with it — same path,
      // same verdict — so nothing here can leak a hidden thread through a reply.
      const byParent = new Map();
      for (const c of visible) {
        if (!c.parentId) continue;
        if (!byParent.has(c.parentId)) byParent.set(c.parentId, []);
        byParent.get(c.parentId).push(c);
      }
      const comments = visible.filter((c) => !c.parentId).map((c) => ({
        ...shapeComment(c),
        // Every string the model sees is redacted: line_text and the context come
        // from the patch, and the BODY is user-authored text that can hold a pasted
        // secret just as easily. shapeComment already redacts the first two.
        ...(Array.isArray(c.context) && c.context.length ? { context: redactLines(c.context) } : {}),
        replies: (byParent.get(c.id) || []).map(shapeComment),
      }));
      return { runId: row.id, patchAvailable: patchText != null, comments };
    },
    async add_diff_comment(input) {
      const row = await resolveRow(input, 'add_diff_comment');
      if (row.archived_at) throw new AskToolError('add_diff_comment: this run is archived — its diff is gone');
      const patchText = await deps.readDiffPatch(row);
      if (!patchText) throw new AskToolError('add_diff_comment: this run has no stored diff — comments cannot be created on it');
      try {
        const comment = deps.comments.add({
          storeKey: storeKeyOf(row), pipelineId: row.id, patchText,
          project: str(input.memberProjectKey) || null,
          path: str(input.path), side: str(input.side), line: input.line, body: input.body,
        });
        return { comment: shapeComment(comment) };
      } catch (err) { throw asCommentError('add_diff_comment', err); }
    },
    async reply_to_diff_comment(input) {
      const id = str(input.commentId);
      if (!id) throw new AskToolError('reply_to_diff_comment: commentId is required');
      // The read filter applies to the PARENT (D5): a thread the guard hides takes
      // no reply by id, and the refusal text never becomes an existence oracle.
      const parent = deps.comments.get(id);
      if (!parent || commentBlocked(parent)) throw new AskToolError('reply_to_diff_comment: comment not found');
      try {
        const comment = deps.comments.reply({ parentId: id, body: str(input.body) });
        return { comment: shapeComment(comment) };
      } catch (err) { throw asCommentError('reply_to_diff_comment', err); }
    },
    async resolve_diff_comment(input) {
      const id = str(input.commentId);
      if (!id) throw new AskToolError('resolve_diff_comment: commentId is required');
      // The read filter applies to EVERY tool that echoes a comment, not just to
      // list_diff_comments (D5: "the read is the authority"). Without this check a
      // comment created before the preset grew is still echoable by id — with its
      // path and its line_text — which is exactly the leak list_diff_comments closes.
      // The id is not obtainable from list, so this is defence in depth, and it is
      // one line. Checked BEFORE the write, so a protected comment is not silently
      // mutated either. Both rename sides, same as list.
      const before = deps.comments.get(id);
      if (!before || commentBlocked(before)) throw new AskToolError('resolve_diff_comment: comment not found');
      // Explicit tri-state, not `input.resolved !== false`: mcp-stdio.mjs checks only
      // that `arguments` is an object — inputSchema is never enforced — so a model
      // sending "false", 0 or null would otherwise RESOLVE the comment. Every other
      // tool validates its own inputs the same way (git, open_worktree).
      if (input.resolved !== undefined && typeof input.resolved !== 'boolean') {
        throw new AskToolError('resolve_diff_comment: resolved must be true or false');
      }
      let comment;
      try { comment = deps.comments.setResolved(id, input.resolved !== false); }
      catch (err) { throw asCommentError('resolve_diff_comment', err); }   // a reply id: D2, the store refuses
      if (!comment) throw new AskToolError('resolve_diff_comment: comment not found');
      return { comment: shapeComment(comment) };
    },
    async delete_diff_comment(input) {
      const id = str(input.commentId);
      if (!id) throw new AskToolError('delete_diff_comment: commentId is required');
      // Read BEFORE removing: the parent process needs the run this touched to emit
      // the poke, and after the row is gone there is nothing to read.
      // Same read filter as resolve (D5): a comment the guard hides is not
      // destroyable by id either, and the refusal is word-for-word the not-found
      // one so the guard cannot become an existence oracle.
      const before = deps.comments.get(id);
      if (!before || commentBlocked(before)) throw new AskToolError('delete_diff_comment: comment not found');
      // This is the ONLY irreversible capability in the Ask surface — everything
      // else is propose-only or read-only — and the model reads untrusted text
      // (diffs, run prompts, attachments) whose ids are enumerable from
      // list_diff_comments. So it may retract its OWN notes and nothing else; the
      // user deletes theirs from the Diff tab, behind a confirm ('Delete this comment?' in app.js).
      if (before.author !== 'ask') {
        throw new AskToolError('delete_diff_comment: only comments Ask wrote can be deleted — the user deletes their own from the Diff tab');
      }
      // ...and "nothing else" has to hold for the whole THREAD: removing a root
      // cascades its replies (the parent_id foreign key), so an ask-authored root
      // would carry away replies the user wrote. Refuse that; a thread whose
      // replies are all ask-authored still goes, because the cascade then reaches
      // only rows the model wrote. The reply row itself stays deletable, which is
      // what the refusal points the model at.
      if (!before.parentId) {
        const kin = deps.comments.list(before.storeKey, before.pipelineId, {});
        if (kin.some((c) => c.parentId === id && c.author !== 'ask')) {
          throw new AskToolError('delete_diff_comment: this comment has replies from the user — delete your own reply instead');
        }
      }
      if (!deps.comments.remove(id)) throw new AskToolError('delete_diff_comment: comment not found');
      return { ok: true, commentId: id, comment: { runId: before.pipelineId, storeKey: before.storeKey } };
    },
  };

  return { when: () => true, defs, handlers };
}
