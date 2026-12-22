---
name: team-memory-dual-identity-sites
description: Read before changing what a team-memory note's hash covers, or adding an op that can push nothing (memory-team.mjs)
paths: src/core/memory-team.mjs
updated: 2026-12-22T01:23:10.329Z
author: Bulibas
---
**A note with two identities (new hash + legacy hash) must be gated at EVERY compare against state this version wrote**
(roles in team memory, 2026-12-22). Cycle 1 called finishFlush's "undone" check (`idMatches(c.seen, ids)`) correct.
It was not: `c.seen` and the record just written are the push's roles-less hash P, which equals `legacy(P + roles)`. So a
write that queues nothing and only adds roles during a push (a defragment sync-back, D15) was force-shared. Grep every
`idMatches(`, `isKeptHash(`, `contentIds(` and `unchangedSinceSync(` call, and probe each one with a roles-ONLY change. A
body change never shows the bug.

**An op that can stage nothing breaks bisectRefusal.** `commitToTeamBranch` (`src/core/metrics/sync.mjs`) returns
`{ok:true, pushed:false}` when nothing is staged. `bisectRefusal` takes any `r.ok` half as "accepted" and then pins the
other half's lone note as remote-refused (blocked, never retried) under a refuse-every-push hook. Any new skip or no-op
op (e.g. a `base` check in `applyOps`) needs a bisect row with a pre-receive hook that refuses every push.
