---
name: team-memory-roles-identity
description: Read before comparing team-memory hashes (markers, status records, snapshot entries) or writing memory-team tests that edit a tracked note.
paths: src/core/memory-team.mjs, test/memory-team.test.mjs, test/memory-team-lifecycle.test.mjs, test/memory-team-sync.test.mjs, test/memory-team-seed.test.mjs
updated: 2026-12-22T00:35:41.555Z
author: Bulibas
---
**A note with roles has TWO identities** (since the roles-in-team-memory change, 2026-12-22). `contentHash` counts the
canonical roles (`canonicalRoles`, memory-store), but a note without roles hashes exactly as before. A note with roles
synced by an older Worca carries the OLD hash (roles ignored) as its `team:` marker and in its status records.
- Never compare a stored hash with `===` against `contentHash`. Use `contentIds(meta, body)` and `idMatches(stored, ids)`
  (`_testing`). Which comparison may accept the legacy hash is per site: tracked-in-sync and baselines yes; "is this
  write a change to push" (`unchangedSinceSync`) only while the snapshot still holds the name at the marker.
- A branch copy is roles-aware only with `teamFormat: 2` (`isRolesAware`). A copy without it (older Worca, hand push)
  says nothing about roles: a follow keeps the local ones. `teamFormat` and `author` never enter a local note.

**Test trap: `writeMemory`/`put` replaces the whole file and drops the `team:` marker.** A test "edit" of a tracked
copy written that way untracks it: no follow, no W check, and rows pass or fail for the wrong reason (cost a cycle).
Write the edit as a client save does: `withTeamMarker(text, storedMarker, name)` or `teamClientText(scope, name, text)`.

**`previewTeamSeed` with a real checkout fetches and reconciles first**, so a local note equal to the team's (or
equal but for roles to a legacy copy) is ADOPTED and never listed. `team.same: true` shows only without a fetch (unit
rows: `seeded()` + `writeSnapshot`, no projectDir).

**Equivalent mutants. A sweep should not chase these** (checked 2026-12-22, 38 mutants):
- the follow record's `hash` set to `team.hash`: `upgradeLegacyRecord` rewrites it on the next reconcile;
- queueNow's `kept`-state check made exact: the `isKeptHash` undo branch below it takes the legacy match;
- the W branch's `sharedHash: marker` set to `hash`.

A flush-time W row needs no git checkout: `flushTeamMemory(K, { projectDir: <missing path> })` returns
`{ ok: true, pushed: 0 }` when planOps plans no op. A planned op fails there instead.
