// src/core/ask/git-tools.mjs
// The chat's worktree and git tools (docs/chat.md): open, list and remove the chat's own worktrees, and read-only git in one.
// No imports: the worktrees, git and the check of its arguments come in through deps.worktrees (worktree-deps.mjs). With git
// missing on this machine, tools.mjs hides all four.

/** The worktree tools and git. Listed in every chat on a machine with git. */
export function gitToolFamily({ deps, L, SCHEMA, str, clampInt, sliceBytes, AskToolError, isProtectedBasename, splitUnifiedDiff }) {
  // Worktree failures are model-actionable → AskToolError text, never a crash.
  const asToolError = (err) => (err && err.name === 'AskWorktreeError' ? new AskToolError(err.message) : err);

  // Output shapes differ by subcommand, so the filter is chosen by what git ACTUALLY
  // emitted, not by the subcommand name — running a path-list (grep/ls-*) or a
  // commit-list (log --oneline) through the unified-diff section filter would drop
  // ALL of it. Two sets:
  //   PATCH_CAPABLE — accept --no-ext-diff/--no-color and can emit a `diff --git`
  //     patch (diff, show <commit>, log -p). Output is section-filtered ONLY when a
  //     real diff header is present.
  //   LIST_SUBS — emit PATH LISTS (grep, ls-files, ls-tree). Output is line-filtered.
  // blame is neither: a protected FILE is rejected at input (protectedInArgs); a
  // non-protected file's annotated content is fine. cat-file is not in the allowlist.
  const PATCH_CAPABLE = new Set(['diff', 'show', 'log']);
  const LIST_SUBS = new Set(['grep', 'ls-files', 'ls-tree']);
  // Trusted -c prepended by US (never the model — validateGitArgs already blocks the
  // model's -c): neutralises a hostile repo's `.git/config` (or ~/.gitconfig, whose
  // HOME survives the scrub) `diff.external`/pager, and forces predictable path/colour
  // output the section parser depends on. --no-ext-diff/--no-color are the belt-braces.
  const GIT_HARDEN = ['-c', 'core.quotePath=false', '-c', 'diff.external=', '-c', 'color.ui=never', '-c', 'diff.submodule=short'];
  // Reject a command that NAMES a protected file BEFORE spawning: every non-flag
  // positional — a bare token (blame .env), the <path> half of <rev>:<path>
  // (show HEAD:.env), and anything after `--` (log -p -- .env). A ref like
  // `main...leak` has a non-protected basename, so it passes.
  //
  // EVERY colon suffix is a candidate, not just the first: the index form
  // `:0:.env` (stage 0 of .env) was checked as basename `0:.env`, matched nothing,
  // and `rev-parse :0:.env` handed the model the blob sha (review of PR #376).
  // Pathspec magic is stripped the same way (`:(top).env`, `:/.env`, `:!x`), and
  // `-L<start>,<end>:<file>` carries its file after the last colon of an OPTION
  // token, so attached `-L` values are scanned too.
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
  // A bare object name carries no path, so no pattern can protect what it points
  // at: `diff <blob> <blob>` printed a protected file's body under sha labels and
  // `grep <pat> <blob>` printed it as `<sha>:line` (review of PR #376). Every
  // positional that git will resolve as an object is typed via `cat-file -t` (a
  // TRUSTED spawn — the model cannot call cat-file); a blob is refused everywhere,
  // a tree is refused for `show` (its listing is the raw read this tool does not
  // serve). Unknown names (patterns, paths, refs git will reject itself) pass.
  const OBJECT_TYPED_SUBS = new Set(['diff', 'show', 'log', 'grep', 'blame']);
  const refuseBlobPositionals = async (wtPath, args) => {
    if (!OBJECT_TYPED_SUBS.has(args[0])) return;
    const positionals = [];
    for (const a of args.slice(1)) {
      if (a === '--') break;
      if (a.startsWith('-')) continue;
      // `<rev>:<path>` forms are name-checked above; `a..b`/`a...b` ranges are split
      // so a blob smuggled into a range end is typed too.
      for (const part of a.split(/\.\.\.?/)) if (part && !part.includes(':')) positionals.push(part);
    }
    for (const p of positionals) {
      const r = await deps.worktrees.runGit(wtPath, ['cat-file', '-t', `${p}^{}`]);   // ^{} peels an annotated tag
      const type = r.ok ? r.stdout.trim() : '';
      if (type === 'blob') throw new AskToolError(`git: ${JSON.stringify(p)} is a raw blob — this tool serves diffs and history, not file contents; inspect the file through a commit`);
      if (type === 'tree' && args[0] === 'show') throw new AskToolError(`git: ${JSON.stringify(p)} is a tree — git show displays commits; use ls-tree for a listing`);
    }
  };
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
          // #527: a bare remote-only name opened as <remote>/<name>; stale = on the last fetched commit.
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
      // `show <rev>:<path>` is a raw file dump — the read this tool does not serve
      // (blame/log -p/diff show a file's content WITH its path on every line).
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
      // Prepend the trusted hardening -c; add --no-ext-diff/--no-color ONLY to the
      // patch-capable subs (ls-files/ls-tree/grep reject --no-ext-diff). `grep` also
      // gets a forced `-H` so every match line carries its path for the LINE filter
      // below — belt-and-braces, since git-allowlist.mjs already refuses the forms
      // that would beat it (`-h`/`--heading`/`-z`, which win as the later flag).
      const argv = [...GIT_HARDEN, v.args[0], ...(v.args[0] === 'grep' ? ['-H'] : []), ...v.args.slice(1),
        ...(PATCH_CAPABLE.has(v.args[0]) ? ['--no-ext-diff', '--no-color'] : [])];
      const r = await deps.worktrees.runGit(wt.path, argv, { maxBytes: L.gitCaptureMaxBytes });
      // Row follows checkout/switch AND fetch (§5): fetch re-reads HEAD + stamps updated_at.
      if (r.ok && (v.nav || v.fetch)) {
        const positional = v.nav ? (v.args.filter((a) => !a.startsWith('-'))[1] ?? wt.ref) : wt.ref;
        await deps.worktrees.noteNav(id, { ref: positional });
      }
      // `grep` (no match) and `diff --exit-code` use exit 1 as DATA, not an error.
      const emptyOk = r.code === 1 && !((r.stderr || '').trim()) && (v.args[0] === 'grep' || v.args[0] === 'diff');
      if (!r.ok && !emptyOk) throw new AskToolError(`git: ${deps.redact((r.stderr || '').trim() || `exited ${r.code}`)}`);
      let body = r.stdout;
      // A merge's COMBINED diff (`diff --cc` / `diff --combined`, from `log -p --cc`,
      // `--diff-merges=combined|cc|dense-combined`, or a hostile repo's
      // `log.diffMerges` config) is NOT unified-diff shaped: splitUnifiedDiff cannot
      // section it, so `hasPatch` misses it and the protected-path filter would ship
      // a merged .env verbatim. Detected on the OUTPUT, so a config-driven combined
      // diff is caught too. Refuse rather than filter — the model inspects a parent.
      if (/(^|\n)diff --(cc|combined) /.test(body)) {
        throw new AskToolError('git: combined merge diffs cannot be filtered here — inspect a single parent (e.g. `diff <merge>^1 <merge>`)');
      }
      const hasPatch = /(^|\n)diff --git /.test(body);
      // (A `show` that names a blob/tree, or a `<rev>:<path>`, was refused BEFORE
      // the spawn — see refuseBlobPositionals — so a patch-less `show` here is a
      // legitimate commit view: `-s`, `--stat`, `--name-only`, `--format=`.)
      if (hasPatch) {
        // Protected-path section filter over ANY patch output (diff, show <commit>,
        // log -p). A section whose header opened but whose path is protected on
        // either side is dropped. A header-LESS section (a commit-message preamble,
        // which with `--stat` also carries the diffstat) is kept but LINE-filtered,
        // so a protected filename never surfaces there either. A colour-escaped or
        // external-diff dump has no parseable header, so `hasPatch` is false and it
        // never reaches here.
        const protectedSide = (p) => !!p && isProtectedBasename(p, deps.protectedPaths);
        body = splitUnifiedDiff(body)
          .filter((s) => s.member || !s.header || (!!s.path && !protectedSide(s.path) && !protectedSide(s.oldPath)))
          .map((s) => (s.member || s.header ? s.text : protectedLineFilter(s.text))).join('');
      } else if (LIST_SUBS.has(v.args[0]) || PATCH_CAPABLE.has(v.args[0])) {
        // grep/ls-files/ls-tree emit PATH LISTS, not diffs — the section filter would
        // drop ALL output. So do the patch-LESS forms of diff/log/show (`--stat`,
        // `--name-only`), whose diffstat names protected files with no `diff --git`
        // header; get_run_diff omits those files entirely, so this matches it.
        // Splitting on `[\s:]` alone left `id_rsa-3-KEY` as ONE token matching no
        // pattern, so an EXACT-name protected file's neighbouring lines leaked
        // (`.env*` only escaped that by its prefix glob) — hence every delimiter.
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
