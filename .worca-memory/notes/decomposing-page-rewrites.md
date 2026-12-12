---
name: decomposing-page-rewrites
description: Phase ordering traps when decomposing a plan that rewrites a ui/public page (HTML shell, view module, app.js mount, how-it-works guide, readers).
updated: 2026-12-12T03:06:29.069Z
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

**A late "port the tests and pins" task (New schedule dialog, 2026-12-12, checkpoint f7c29a82c).** The plan's Task 7 held
every pin edit, but each goes red in a different earlier task. Split it by WHO turns the pin red, and keep the late task only
for the guard-map check and the mutation sweep.
- Two-way registers go red on BOTH sides:
  - `test/ui-shared-controls.test.mjs` `JS_CHECKBOX_OK`: `:185` fails an unlisted `type: 'checkbox'` (the task that adds the
    module); `:188` fails a listed token gone from its file (the task that removes it).
  - `test/fixtures/design-debt.json` `solidPressed` is a ratchet. Deleting a listed rule (`.sched-day.on`) turns
    `ui-design-language` red until the entry goes.
  - `test/ui-ship-words.test.mjs` F-9 counts `whenLabel(` in `schedule-sheet.mjs` (2 at f7c29a82c).
- Deleting a sheet mode reddens its direct jsdom test files: their ports and deletions belong to the cut task, and the new
  module's counterpart rows to the module task.
- `ui-schedules-page-app` had FIVE rows on the old open path, not the one the plan named. Grep every app test for the old
  trigger ids (`#start-menu-schedule`, `#sched-title`) before trusting a plan's pin list.
- A `package.json` script line has no test; give it to the task that creates the tool, not to an earlier "shared file" task.

**An app test row that needs a reader's change.** A row such as "the Runs list row links to the item" in the app-wiring task's new test file fails until the readers task lands. Move the row to the readers task: it appends to that file in a later phase.
