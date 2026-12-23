---
name: green-rows-that-prove-nothing
description: Before adding a field that a page reads from a route answer, rewording a failure text or title, or judging a mutation sweep by its "fail" count
updated: 2026-12-23T04:38:37.903Z
author: Denislav Prinov
---

Found 2026-12-23 in the review of cleanup plan 4 of 4; the first two were major findings.

- **A page test fakes the route, so it cannot prove that the server sends the field.** The Folder changes page read `patchTruncated`; the
  flag was written to `changes.json`, but `readFolderChanges` (`src/core/folder-apply.mjs`) rebuilds its answer field by field and left it
  out. The page row was green because its fake answer held the flag. Most readers here build answers that way (`…State`, `…Summary`,
  `…Entry`): for each new field a page reads, `git grep -n "<field>" -- src ui` must show the function that builds the ANSWER, and one
  server-side row must read it back.
- **`throw new Error('offline')` in a page test's fake is a lost answer, not a refusal.** Rows named "a refused …" use it, so a change of
  the words for a lost connection turns them red in files no task named (`ui-projects-sync-chips`). After such a change run every test
  that holds the OLD words and every one whose fake throws: `git grep -ln "<old title>" -- test`. Fix the fake (a 500 with an `error`),
  not only the expected text.
- **A mutant can be killed with `ℹ fail 0`.** A row that awaits a promise the mutant never settles is counted as `cancelled`, or the
  file ends with no rows and no `ℹ` line. Judge a mutant by the exit status, and print `cancelled` beside `fail`: one sweep reported
  a pinned guard (`pendingScans`) as a survivor this way.
