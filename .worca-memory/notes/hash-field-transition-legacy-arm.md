---
name: hash-field-transition-legacy-arm
description: When a change adds a field to team-memory contentHash and accepts the old hash as a "legacy" match, check the add-the-field edit.
paths: src/core/memory-team.mjs
updated: 2026-12-22T01:11:54.184Z
author: Bulibas
---
**A legacy-hash arm also matches "the field was just ADDED".** Seen on the roles-in-team-memory review (2026-12-22, cycle 1).

The change added `roles` to `contentHash` and kept the old 4-field hash as `ids.legacy`. `idMatches(stored, ids)` accepted
either one. For a note that now has roles R, `ids.legacy` is the roles-less hash. That is also the TRUE current hash of the
same note before R was added. So "an older Worca synced it with roles" and "roles were added after a roles-less sync" look
the same.

Probes on the real code found several sites where adding roles to an unscoped note read as no change:
- a `kept` opt-in record;
- a kept-after-delete record;
- a host-refused record;
- a tracked marker whose team copy had moved on.

`upgradeLegacyRecord` then rewrote the kept hash to the new one, so the role edit became the baseline for good. The plan
called this a "window until the first reconcile, 0 notes". It was permanent for every unscoped kept note.

- **When reviewing or planning such a transition**, probe the add-the-field edit against each record class: `kept`
  (`recordExistingNotes`), `state: 'kept'`, `blocked` with the `remote` rule, and a tracked marker with the snapshot
  moved on. Each must queue the way a body edit does.
- **The legacy arm must apply only to state an older version wrote.** Per-record stamps do NOT hold here: a tracked note
  can have no record, and most writers rebuild a record from scratch (`baselineRecord`, `keptRecord`, the follow's and
  the verdicts' records), so a stamp or a per-record field is lost on the next write. What the fix cycle shipped: one
  per-project file (`legacy-ids.json`, `readLegacyIds`). Absent = not upgraded, arm open. Written once by the first
  reconcile (also with no branch) and by the switch-on; then only listed `name -> contentHash` pairs answer to the
  legacy hash (`gatedIds`). A follow, adoption or Take team that keeps local roles over a LEGACY copy lists what it
  wrote. Tests that fake an older Worca's state after a reconcile must `rm` that file first.
- **Check every predicate pair that must agree.** Adoption (`!isRolesAware`) and the seed preview's `same` disagreed.
- **A W-class decision taken from `team.json`** ("the team still holds my marker") is stale by up to the TTL. Re-check
  it in `applyOps` on the fetched worktree.
- **Not every stale read is a bug.** queueNow's unchanged branch writes `{ ...status }` from a record read before its
  awaits. A review called it a suspected race (m4); a fresh `readStatusNow` there turned
  `test/memory-team-lifecycle.test.mjs` "an undo whose queue call is still running when the push lands" red, because
  finishFlush's `undone` check needs that queue call's content in the record. Run the lifecycle file before "fixing" it.
