export function commentToolFamily({ deps, L, SCHEMA, str, AskToolError, resolveRow, isProtectedBasename, unquoteToken, unquoteDiffPath }) {
  const storeKeyOf = (row) => ((row.target === 'workspace' || row.workspace_key)
    ? `workspaces/${row.workspace_key}` : row.project_key);

  const shapeComment = (c) => ({
    id: c.id, runId: c.pipelineId, storeKey: c.storeKey, path: c.path, projectKey: c.projectKey,
    side: c.side, line: c.line,
    lineText: deps.redact(c.lineText), body: deps.redact(c.body), author: c.author,
    resolved: c.resolved, resolvedAt: c.resolvedAt, sentRunId: c.sentRunId, createdAt: c.createdAt,
    parentId: c.parentId ?? null,
  });

  const asCommentError = (tool, err) => (err && err.name === 'DiffCommentError'
    ? new AskToolError(`${tool}: ${err.message}`) : err);

  const guardedPath = (p) => {
    if (!p) return false;
    const s = String(p);
    const inner = unquoteToken(s);
    const real = inner === null ? s : unquoteDiffPath(inner);
    // Why: Test the path with and without its a/ or b/: either form alone
    // misses a protected pattern that holds a slash.
    return isProtectedBasename(real, deps.protectedPaths)
      || isProtectedBasename(real.replace(/^[ab]\//, ''), deps.protectedPaths);
  };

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
      const patchText = row.archived_at ? null : await deps.readDiffPatch(row);
      const raw = deps.comments.list(storeKeyOf(row), row.id,
        { status, path: str(input.path) || null, patchText, keep: (c) => !commentBlocked(c) });
      const visible = raw.filter((c) => !commentBlocked(c));
      const byParent = new Map();
      for (const c of visible) {
        if (!c.parentId) continue;
        if (!byParent.has(c.parentId)) byParent.set(c.parentId, []);
        byParent.get(c.parentId).push(c);
      }
      const comments = visible.filter((c) => !c.parentId).map((c) => ({
        ...shapeComment(c),
        // Why: Lines taken from the patch can hold a secret too: redact context and line text, not only the body.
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
      const before = deps.comments.get(id);
      if (!before || commentBlocked(before)) throw new AskToolError('resolve_diff_comment: comment not found');
      if (input.resolved !== undefined && typeof input.resolved !== 'boolean') {
        throw new AskToolError('resolve_diff_comment: resolved must be true or false');
      }
      let comment;
      try { comment = deps.comments.setResolved(id, input.resolved !== false); }
      catch (err) { throw asCommentError('resolve_diff_comment', err); }
      if (!comment) throw new AskToolError('resolve_diff_comment: comment not found');
      return { comment: shapeComment(comment) };
    },
    async delete_diff_comment(input) {
      const id = str(input.commentId);
      if (!id) throw new AskToolError('delete_diff_comment: commentId is required');
      const before = deps.comments.get(id);
      if (!before || commentBlocked(before)) throw new AskToolError('delete_diff_comment: comment not found');
      if (before.author !== 'ask') {
        throw new AskToolError('delete_diff_comment: only comments Ask wrote can be deleted — the user deletes their own from the Diff tab');
      }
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
