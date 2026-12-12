---
name: new-api-route-pins
description: Adding any /api route under ui/routes/: the parity route-class registry it must join, and how to hold a synchronous core verb for a busy-guard row
paths: ui/routes/**, tools/parity/route-classes.json, test/parity-routes.test.mjs
updated: 2026-12-12T00:00:01.581Z
author: Denislav Prinov
---

**Every new `/api` route must get a class in `tools/parity/route-classes.json`.** If it has none,
`test/parity-routes.test.mjs` "route classes: every real route is classified, no stale keys, skips carry a reason"
goes red and lists the route as unclassified. That row reads the live Express stack, so it catches routes in any
`ui/routes/**` module.
- Plans leave this file out of their Files lists. The schedules page plan (2026-12-12) added 4 routes over 2
  tasks and named the file in neither. A route's own scoped test file never runs that row.
- Classes: `probe` with a reason saying what a bad input answers (`"NaN id, so 400 invalid notification id"`), or
  `skip` with a reason. Removing a route needs its key removed too ("no stale keys").
- Run `node tools/test.mjs test/parity-routes.test.mjs` whenever a diff adds or removes an `app.<verb>('/api/…')`
  line.

**A busy-`Set` guard around a SYNCHRONOUS core verb can't be held by stubbing the core module.** ES module exports
can't be replaced, and a sync verb leaves no window. Have the route call the verb through an exported object, for
example `export const chainVerbs = { cancelWaitingMembers, startChainAnyway }` in
`ui/routes/scheduled-runs/schedule-page.mjs`. Then the test swaps in a stub that holds ONLY its first call. If the stub
holds every call, deleting the `has` check makes the row hang until the runner's timeout instead of failing.
