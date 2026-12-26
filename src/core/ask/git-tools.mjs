export function gitToolFamily({ deps, L, SCHEMA, str, clampInt, sliceBytes, AskToolError, isProtectedBasename, splitUnifiedDiff }) {
  const asToolError = (err) => (err && err.name === 'AskWorktreeError' ? new AskToolError(err.message) : err);

  const PATCH_CAPABLE = new Set(['diff', 'show', 'log']);
  const LIST_SUBS = new Set(['grep', 'ls-files', 'ls-tree']);
  // Why: A person's git config can colour or quote the paths, and the secret-file
  // filter then misses them: keep these and --no-color below.
  const GIT_HARDEN = ['-c', 'core.quotePath=false', '-c', 'diff.external=', '-c', 'color.ui=never', '-c', 'diff.submodule=short'];
  const protectedInArgs = (args) => {
    let afterSep = false;
    const candidates = (tok) => {
      const out = [tok];
      const magic = /^:(\([^)]*\)|[/!^]*)/.exec(tok);
      if (magic) out.push(tok.slice(magic[0].length));
      for (let i = tok.indexOf(':'); i !== -1; i = tok.indexOf(':', i + 1)) out.push(tok.slice(i + 1));
      return out.filter(Boolean);
    };
    for (const a of args.slice(1)) {
      if (a === '--') { afterSep = true; continue; }
      if (a.startsWith('-')) {
        if (/^-L./.test(a)) { for (const cand of candidates(a.slice(2))) if (isProtectedBasename(cand, deps.protectedPaths)) return cand; }
        continue;
      }
      for (const cand of (afterSep ? [a] : candidates(a))) if (isProtectedBasename(cand, deps.protectedPaths)) return cand;
    }
    return null;
  };
  const OBJECT_TYPED_SUBS = new Set(['diff', 'show', 'log', 'grep', 'blame']);
  const refuseBlobPositionals = async (wtPath, args) => {
    if (!OBJECT_TYPED_SUBS.has(args[0])) return;
    const positionals = [];
    for (const a of args.slice(1)) {
      if (a === '--') break;
      if (a.startsWith('-')) continue;
      for (const part of a.split(/\.\.\.?/)) if (part && !part.includes(':')) positionals.push(part);
    }
    for (const p of positionals) {
      // Why: ^{} follows an annotated tag: without it `git show` of a tag on a blob prints a protected file.
      const r = await deps.worktrees.runGit(wtPath, ['cat-file', '-t', `${p}^{}`]);
      const type = r.ok ? r.stdout.trim() : '';
      if (type === 'blob') throw new AskToolError(`git: ${JSON.stringify(p)} is a raw blob — this tool serves diffs and history, not file contents; inspect the file through a commit`);
      if (type === 'tree' && args[0] === 'show') throw new AskToolError(`git: ${JSON.stringify(p)} is a tree — git show displays commits; use ls-tree for a listing`);
    }
  };
  // Why: git grep -C writes `server.pem-3-<line>`: without the cuts at - and =
  // the lines around a match in a key file come through.
  const protectedLineFilter = (text) => text.split('\n')
    .filter((line) => !line || !line.split(/[-\s:=\u0000]+/).some((tok) => isProtectedBasename(tok, deps.protectedPaths)))
    .join('\n');

  const defs = [
    { name: 'open_worktree',
      description: 'Create a read-only DETACHED git worktree of a registered project at any branch/tag/commit (projectKey + ref), or of a run\'s feature branch (runId; workspace runs also need projectKey). Returns {worktreeId, path, ref, commit}. Capped per chat — reuse via list_worktrees, remove via remove_worktree when done.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('project key from list_projects'),
        ref: SCHEMA.s('branch, tag or commit to check out'),
        runId: SCHEMA.s('run id — checks out that run\'s feature branch') }) },
    { name: 'list_worktrees',
      description: 'List this chat\'s worktrees: worktreeId, project, current ref and commit, path on disk.',
      inputSchema: SCHEMA.obj({}) },
    { name: 'remove_worktree',
      description: 'Remove one of this chat\'s worktrees by id. Branches are never touched.',
      inputSchema: SCHEMA.obj({ worktreeId: SCHEMA.s('worktree id') }, ['worktreeId']) },
    { name: 'git',
      description: 'Run a read-only git command inside one of this chat\'s worktrees; args is an argv array, e.g. ["diff","origin/master...HEAD"]. Allowed: diff, log, show, status, blame, branch/tag (list forms), rev-parse, merge-base, grep, shortlog, describe, ls-files, ls-tree, checkout/switch (always detached), fetch (configured remotes only). To read a file, check out the ref and use blame/log -p on it — the git tool serves diffs/logs/history. push/pull/commit/config/cat-file are impossible. Output paged by offset like get_run_diff.',
      inputSchema: SCHEMA.obj({ worktreeId: SCHEMA.s('worktree id'),
        args: { type: 'array', items: { type: 'string' }, description: 'git argv, without the leading "git"' },
        offset: SCHEMA.i('byte offset to page from', 0, Number.MAX_SAFE_INTEGER),
        maxBytes: SCHEMA.i('bytes per page (default 60000, max 200000)', 1, L.gitOutputMaxBytes) }, ['worktreeId', 'args']) },
  ];

  const handlers = {
    async open_worktree(input) {
      try {
        const wt = await deps.worktrees.open({
          projectKey: str(input.projectKey) || undefined,
          ref: str(input.ref) || undefined,
          runId: str(input.runId) || undefined,
        });
        return { worktreeId: wt.worktreeId, path: wt.path, projectKey: wt.projectKey, ref: wt.ref, commit: wt.commit,
          ...(wt.resolvedFrom ? { resolvedFrom: wt.resolvedFrom } : {}),
          ...(wt.stale ? { stale: true } : {}), ...(wt.fetchedAt ? { fetchedAt: wt.fetchedAt } : {}) };
      } catch (err) { throw asToolError(err); }
    },
    async list_worktrees() {
      return { worktrees: deps.worktrees.list().map((w) => ({
        worktreeId: w.worktreeId, projectKey: w.projectKey, ref: w.ref, commit: w.commit,
        path: w.path, createdAt: w.createdAt })) };
    },
    async remove_worktree(input) {
      const id = str(input.worktreeId);
      if (!id) throw new AskToolError('remove_worktree: worktreeId is required');
      try { await deps.worktrees.remove(id); return { ok: true }; } catch (err) { throw asToolError(err); }
    },
    async git(input) {
      const id = str(input.worktreeId);
      const wt = id ? deps.worktrees.get(id) : null;
      if (!wt) throw new AskToolError('git: worktree not found — open_worktree first');
      const v = deps.worktrees.validateGitArgs(input.args);
      if (!v.ok) throw new AskToolError(`git: ${v.error}`);
      const bad = protectedInArgs(v.args);
      if (bad) throw new AskToolError(`git: ${JSON.stringify(bad)} is a protected path — check out the ref and inspect it another way`);
      if (v.args[0] === 'show' && v.args.slice(1).some((a) => !a.startsWith('-') && a.includes(':'))) {
        throw new AskToolError('git show displays commits — a raw blob or tree is not readable through this tool');
      }
      await refuseBlobPositionals(wt.path, v.args);
      if (v.fetch) {
        const remotes = await deps.worktrees.runGit(wt.path, ['remote']);
        const names = remotes.ok ? remotes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
        const target = v.args.slice(1).find((a) => !a.startsWith('-'));
        if (target && !names.includes(target)) throw new AskToolError(`git: unknown remote ${JSON.stringify(target)} (configured: ${names.join(', ') || 'none'})`);
        if (!target && !v.args.includes('--all') && !names.length) throw new AskToolError('git: no remotes configured in this repository');
      }
      const argv = [...GIT_HARDEN, v.args[0], ...(v.args[0] === 'grep' ? ['-H'] : []), ...v.args.slice(1),
        ...(PATCH_CAPABLE.has(v.args[0]) ? ['--no-ext-diff', '--no-color'] : [])];
      const r = await deps.worktrees.runGit(wt.path, argv, { maxBytes: L.gitCaptureMaxBytes });
      if (r.ok && (v.nav || v.fetch)) {
        const positional = v.nav ? (v.args.filter((a) => !a.startsWith('-'))[1] ?? wt.ref) : wt.ref;
        await deps.worktrees.noteNav(id, { ref: positional });
      }
      const emptyOk = r.code === 1 && !((r.stderr || '').trim()) && (v.args[0] === 'grep' || v.args[0] === 'diff');
      if (!r.ok && !emptyOk) throw new AskToolError(`git: ${deps.redact((r.stderr || '').trim() || `exited ${r.code}`)}`);
      let body = r.stdout;
      // Why: git show of a merge prints a combined diff with no flag asked, and
      // the filter cannot read one: .env would come through.
      if (/(^|\n)diff --(cc|combined) /.test(body)) {
        throw new AskToolError('git: combined merge diffs cannot be filtered here — inspect a single parent (e.g. `diff <merge>^1 <merge>`)');
      }
      const hasPatch = /(^|\n)diff --git /.test(body);
      if (hasPatch) {
        const protectedSide = (p) => !!p && isProtectedBasename(p, deps.protectedPaths);
        body = splitUnifiedDiff(body)
          // Why: A rename patch still holds the old file's lines, so a protected old path must drop it too.
          .filter((s) => s.member || !s.header || (!!s.path && !protectedSide(s.path) && !protectedSide(s.oldPath)))
          .map((s) => (s.member || s.header ? s.text : protectedLineFilter(s.text))).join('');
      } else if (LIST_SUBS.has(v.args[0]) || PATCH_CAPABLE.has(v.args[0])) {
        body = protectedLineFilter(body);
      }
      const offset = clampInt(input.offset, 0, Number.MAX_SAFE_INTEGER, 0);
      const maxBytes = clampInt(input.maxBytes, 1, L.gitOutputMaxBytes, L.diffDefaultBytes);
      if (r.truncated) body += `\n[output capped at ${L.gitCaptureMaxBytes} bytes — narrow the command (a path, a range, -n <count>)]\n`;
      return { command: ['git', ...v.args].join(' '), ...(r.truncated ? { capped: true } : {}), ...sliceBytes(deps.redact(body), offset, maxBytes) };
    },
  };

  return { when: () => true, defs, handlers };
}
