---
name: page-rewrite-house-pins
description: House pins a ui/public page rewrite (new markup, mockup copy, page buttons, new routes) trips only in the full suite or a CDP proof, never in its scoped tests.
paths: ui/public/**, tools/button-audit.mjs, tools/parity/route-classes.json
updated: 2026-12-12T01:26:51.965Z
author: Denislav Prinov
---

Seen on the Schedules page rewrite (2026-12-12, checkpoint 26b39e5cb): nine scoped tasks were each green, and the
integration task's full suite plus `verify:theme` still found these. Each comes from copying a mockup or a plan's
markup as is. Check them while building, not after.

- **No page `h1`.** `test/ui-topnav-shell.test.mjs` "the pages carry no title of their own" bans every `h1` in
  `index.html` (templates included) except `#topnav-title` and entity titles (`.rd-page-title`, `.hd-title`,
  `.pd-title`), and any `.topbar h1`. A mockup's big page headline is an `h2` (the top bar's h1 names the page).
- **PR wording.** `test/ui-ship-words.test.mjs` scans every string literal in `ui/public`, `src/shared` and
  `ui/server.mjs`: "open a pull request" / "Open PR" / "Create pull request" fail; write "create a PR". Example task
  texts and empty-state cards count too.
- **Page buttons that are not the one `.btn`.** CI's `npm run verify:theme` audits `document.body` of every state with
  `BUTTON_SPEC` (`tools/button-audit.mjs`): a mockup's 40px pill (999px corner) or a row toggle `button` fails "one
  button style" unless listed in `BUTTON_SPEC.controls`; a label over three words needs its exact pattern in the
  long-label exceptions. A page proof that excuses them locally (a `PAGE_CONTROLS` spread) hides the theme proof's red.
  Pin a new entry in `test/button-audit.test.mjs` (fixture with the page's classes; `run()` returns one `corner`
  finding per corner).
- **New `/api` routes** need a `tools/parity/route-classes.json` row ([[new-api-route-pins]]).
- **A wrapper the plan gives no CSS** (a group div holding a head, rows and a foot inside a `gap` flex column) stacks
  its rows flush; jsdom and rule-text pins cannot see it. Take one Chrome shot of every section the board shots skip.
