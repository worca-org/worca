---
name: who-is-asking-and-silent-writes
description: Read before code needs "the person of this request" without an argument, writes a one-time record into store_meta, or removes a key or a box from the settings
paths: src/core/billing.mjs, src/core/settings.mjs, src/core/db.mjs, src/core/migrations/**, ui/server/settings.mjs, ui/public/chat-settings-view.mjs
updated: 2026-12-27T19:17:58.905Z
author: Denislav Prinov
---

Found 2026-12-27 while checking plan 1 of the new chat at `6046c9b88`, by reading.

- **`currentBillTo()` is not "the person of this request".** `withBillTo` wraps every request, chat turn and run, but
  `normalizeBillTo` (`src/core/billing.mjs`) keeps only e-mail addresses in small letters and `local`. A sign-in name without
  an `@` (a header identity such as `mila`) reads as null, so a per-person lookup falls back to the server's value without a
  word. Use `currentPerson()` / `currentCaller()` of the same file: they keep the plain name and its source.
- **A new `withBillTo(name, fn)` without `{ caller }` drops the source**, unless the name is the one already at work, and
  `currentPerson()` then answers nobody: the work runs with the server's rows, no error. Pass
  `{ caller: { name, source } }` wherever a stored starter (`started_by`, `started_by_source`) is brought back.
- **A test that signs in by header needs TWO variables:** `WORCA_IDENTITY_HEADER` and `WORCA_IDENTITY_TRUSTED_PROXIES`
  (`127.0.0.1`). With the first alone the header is ignored, the save answers 200 and lands in the server's settings.
- **`INSERT OR IGNORE` hides a missing NOT NULL column.** `store_meta.kind` is NOT NULL. A one-time record without it writes
  nothing, raises nothing, and "0 changes" reads as "it was there already". Give `kind` (`'migration'`), then read the row back.
- **A removed box in the settings can switch a value.** `collectRunStartToggle` (`ui/public/chat-settings-view.mjs`) answers
  `auto` when its box is not on the page, and the save sends it. Remove the collector together with the box. On the server a
  POST that names no known key clears `root`: a retired key stays known.
