---
name: hash-field-transition-legacy-arm
description: When a change adds a field to team-memory contentHash and accepts the old hash as a "legacy" match, check the add-the-field edit.
paths: src/core/memory-team.mjs
updated: 2026-12-22T00:50:23.663Z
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
- **The legacy arm must apply only to state an older version wrote.** Stamp the records the new code writes, and
  compare exactly once a record is stamped.
- **Check every predicate pair that must agree.** Adoption (`!isRolesAware`) and the seed preview's `same` disagreed.
- **A W-class decision taken from `team.json`** ("the team still holds my marker") is stale by up to the TTL. Re-check
  it in `applyOps` on the fetched worktree.
