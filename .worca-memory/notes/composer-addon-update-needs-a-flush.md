---
name: composer-addon-update-needs-a-flush
description: Why a composer add-on's update() (design-format gear.setProject) can miss a scope pick in the real app while every jsdom row passes; read before relying on upda
paths: ui/public/ask-panel.mjs, ui/public/chat/design-format.mjs, ui/public/chat/intent.mjs, test/helpers/ask-panel-harness.mjs
updated: 2026-12-08T18:02:57.368Z
author: Denislav Prinov
---

**`update()` of a composer add-on runs only from `newThread()` and the panel's rAF `flush()`** (`ask-panel.mjs`
`updateAddons`). A scope pick (`pickScope` -> `setScope`) schedules no flush, and on an idle Chat home nothing else does
(the 1 s elapsed tick runs only during a live turn). So `chat/design-format.mjs`'s `update()` arm
`gear.setProject(scopeKey())` never runs after a scope pick on the home until some unrelated frame flushes: the armed
gear keeps the old project's Lead/Builders list. Probed 2026-12-08 at checkpoint `b90ff1f09` and on the
designs-in-the-chat-home tree: same result on both (pre-existing, not that change's).

**The harness hides it.** `makePanel`'s `ctx.flush()` (`test/helpers/ask-panel-harness.mjs` ~:100) re-runs the latest
callback of every raf call site when nothing is queued ("in production the 1 s elapsed interval keeps calling
scheduleFlush()"), so a row "pick a scope, `ctx.flush()`, expect setProject" passes. The unit rows in
`test/ui-chat-design-format.test.mjs` call `handle.update()` by hand, which hides it too.

How to prove a real-app path: pass `deps: { raf: (fn) => { q.push(fn); } }` to `makePanel` (its `deps` override wins
over the harness raf), drain `q` yourself after the action and a few `await ctx.tick()`, and assert; `q.length === 0`
after the pick means no flush was ever asked for. A fix needs the scope change itself to call `updateAddons()` (or
`scheduleFlush()`), pinned with that own-raf rig.
