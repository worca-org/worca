---
name: decomposing-page-rewrites
description: Phase ordering traps when decomposing a plan that rewrites a ui/public page (HTML shell, view module, app.js mount, how-it-works guide, readers).
updated: 2026-12-11T23:30:08.219Z
author: Denislav Prinov
---

Seen on the Schedules page rewrite (2026-12-12, checkpoint 26b39e5cb). A plan's "Needs first" lines missed these couplings.

**The how-it-works guide binds the HTML and the view together.**
- `test/ui-how-it-works-copy.test.mjs` "every named control appears in its source file and in the guide copy" checks `withoutComments(read(c.file)).includes(label)` for every control in `ui/public/how-it-works/guides/*.mjs`.
- So the task that rewrites a page's HTML turns this test red: the old button and tab labels are gone. It stays red until the guide names the new labels AND those labels exist in their files.
- Put the guide edit in the task that first creates the new label strings (usually the view rewrite), not in a late "readers" task. The HTML task then lists that test as an expected red on the guide rows only.

**The view API and the app.js mount break app boot between phases.**
- Rewriting a view's constructor (new host args, removed `showTab`) while `ui/public/app.js` still passes the old args can break every app-booting test until the app.js task lands.
- Any task whose verify list boots app.js must therefore sit in a phase AFTER the app.js wiring task. Examples: `test/ui-topnav-search-app.test.mjs` and the per-test JSDOM boots on `test/suite-guard-offenders.json`.
- Plan "readers" tasks often claim "needs only the links module" and miss this.

**Direct-view jsdom tests belong to the view task.**
- `test/schedules-view*.test.mjs` construct the view directly, so they go red the moment it changes.
- A plan that lists their rewrite under a later "port the tests" task makes the view task unverifiable. Move them into the view task.

**An app test row that needs a reader's change.** A row such as "the Runs list row links to the item" in the app-wiring task's new test file fails until the readers task lands. Move the row to the readers task: it appends to that file in a later phase.
