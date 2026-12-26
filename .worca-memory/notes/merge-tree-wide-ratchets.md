---
name: merge-tree-wide-ratchets
description: Read when resolving or reviewing a merge of dev into a branch: dev's whole-tree ratchets (CSS look, comments, unused imports) go red on lines the resolution tak
updated: 2026-12-26T14:02:04.656Z
author: orchestrator
---

**A clean text merge can still fail dev's whole-tree CSS checks.** `test/ui-library-look.test.mjs` is the ratchet:
"no new look on a library component in feature CSS" plus the per-folder ceilings in `test/fixtures/ui-debt/*.json`.
It scans EVERY stylesheet, so a branch's CSS that dev never saw fails it.

Seen on PR #2019, 2026-12-21. `shell/sidebar.css` drew `.side-quick-btn` as its own button, which gave 13 offenders
("shell: 108 entries, ceiling 95"). Selecting tests by "files this branch changes", plus button-audit, design-language
and kit, never picks this test.

- In any merge of dev into a branch that touches `ui/public/**.css`, run `test/ui-library-look.test.mjs` too.
- Fix the CSS (library `.btn` classes, or a registry variant). Never add debt entries: the ceiling refuses a raise, and
  "lists only lose entries against the base branch" refuses hand-added entries once the base has `ui-debt/`.

**Dev's no-comments and unused-import ratchets do the same in any conflict hunk** (PR #2032 merge, 2026-12-26). The
branch was cut before dev's comment cleanup. The resolution took the branch's side of each hunk, so it brought back 9
comments dev had deleted, and an import dev had dropped (`readScopeState`). `test/comments.test.mjs` and
`test/no-duplicate-imports.test.mjs` went red, while every test of the changed files stayed green.
- In every merge of dev, run both tests and `node tools/comments.mjs --changed`. Resolve a conflict hunk from DEV's
  lines plus the branch's logic, not from the branch's lines.
