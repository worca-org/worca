---
name: memory-test-snapshot-count
description: Before asserting a snapshot count in a memory sync test, note that a test-side writeMemory snapshots the scope too.
paths: test/memory-*.test.mjs, test/exec-env-memory-*.test.mjs
updated: 2026-11-29T17:58:43.097Z
author: Denislav Prinov
---
`writeMemory(root, scope, …)` defaults to `snapshot: true`. Called from a test to fake a Chat or REST write
mid-run, it takes its own `.history` snapshot of the scope, unless the scope was empty (`snapshotScope` is a no-op
on an empty scope). A later `syncBack` then leaves TWO snapshots, and `listSnapshots(root, scope).length === 1` is
wrong for a reason unrelated to the change under test. This happened on the C7 row (p1t2, 2026-11-29).

The `fixture()` helper in `test/memory-sync.test.mjs` hides this: each of its two scopes gets one first write into
an empty scope, so no snapshot is taken there.

How to apply: record `(await listSnapshots(root, scope)).map((s) => s.id)` right before the sync, and assert on the
new ids only. The sync's own snapshot is the one holding the store's text from before the run's write.
