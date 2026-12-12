---
name: app-boot-bare-globals
description: Read before writing ui/public code (or an app test) that calls a browser global by its bare name (DOMParser, history, ...): the jsdom app boots provide only a f
paths: ui/public/**, test/helpers/shared-app-boot.mjs, test/ui-*.test.mjs
updated: 2026-12-12T00:13:48.582Z
author: Denislav Prinov
---

**The jsdom app boots copy only a few browser globals.** `test/helpers/shared-app-boot.mjs` (`GLOBALS`) and the
per-file `?b=` boots copy `window, document, location, localStorage, WebSocket, fetch, navigator` onto `globalThis`.
Any other bare global a ui/public module calls is a `ReferenceError` in every app test, though it works in a browser:
- `history.replaceState(...)` in app.js threw in the router (Schedules page, 2026-12-12). app.js's own idiom is
  `window.history.replaceState(...)`; use it.
- `new DOMParser()` in `schedules-view.mjs` `svgIcon` threw inside `paint()`. `load()` caught it into `#schedules-msg`, so
  the page stayed blank with no failing assertion that names the cause: the first red read "the series is a row".
  A module test that sets `globalThis.DOMParser` itself (as `test/ui-schedules-page.test.mjs` does) hides it.

How to apply: in module code reach such globals through the document (`(node.ownerDocument.defaultView ||
globalThis).DOMParser`, `window.history`). In an app test that must cover such code, copy the global in
`useSharedApp(..., { setup: (window) => { globalThis.DOMParser = window.DOMParser; } })` and restore it in `after()`.
When an app row is blank, grep the test's stderr for `ReferenceError` before you debug the view.
