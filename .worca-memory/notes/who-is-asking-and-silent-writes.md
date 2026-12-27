---
name: who-is-asking-and-silent-writes
description: Read before code needs "the person of this request" without an argument, writes a one-time record into store_meta, or removes a key or a box from the settings
paths: src/core/billing.mjs, src/core/settings.mjs, src/core/db.mjs, src/core/migrations/**, ui/server/settings.mjs, ui/public/chat-settings-view.mjs
updated: 2026-12-27T17:14:41.156Z
author: Denislav Prinov
---

Found 2026-12-27 while checking plan 1 of the new chat at `6046c9b88`, by reading.

- **`currentBillTo()` is not "the person of this request".** `withBillTo` wraps every request, chat turn and run, but
  `normalizeBillTo` (`src/core/billing.mjs`) keeps only e-mail addresses in small letters and `local`. A sign-in name without
  an `@` (a header identity such as `mila`) reads as null, so a per-person lookup falls back to the server's value without a
  word. Look first whether `currentPerson()` exists (planned there); else pass `sharedNameOf(resolveIdentity(req))`. Files
  per person use the key of `awayPersonKey` (`src/core/settings.mjs`).
- **`INSERT OR IGNORE` hides a missing NOT NULL column.** `store_meta.kind` is NOT NULL. A one-time record without it writes
  nothing, raises nothing, and "0 changes" reads as "it was there already". Give `kind` (`'migration'`), then read the row back.
- **A removed box in the settings can switch a value.** `collectRunStartToggle` (`ui/public/chat-settings-view.mjs`) answers
  `auto` when its box is not on the page, and the save sends it. Remove the collector together with the box. On the server a
  POST that names no known key clears `root`: a retired key stays known.
