---
name: dialog-guard-traps
description: Building or changing a dialog under modal-guard (openModal, guardModal, markClean, isDirty), its Tab trap, or a page's own Escape listener; and how to test them
paths: ui/public/modal-guard.mjs, ui/public/requirements-view.mjs, ui/public/run-setup-overlay.mjs, ui/public/group-dialog.mjs, ui/public/folder-changes.mjs, ui/public/keys-sheet.mjs, ui/public/marketplace/layers.mjs, ui/public/design-system/layers.mjs, test/ui-modal-guard.test.mjs, test/requirements-view*.test.mjs
updated: 2026-12-22T13:59:45.448Z
author: Denislav Prinov
---

Found 2026-12-22, moving the hand-written dialogs onto `modal-guard.mjs`.

**`guard.changed()` sees inputs, selects, textareas and `button[aria-pressed]`, nothing else.** A model pick (`.mdl-pick`), chips
or a list kept in a variable read as "no change", so Escape drops them without a question. Give the dialog a second check of
that state. A control that is no edit (a report switch, a filter) gets `data-dirty-ignore`.

**A dialog that loads after it opened reads its own load as the person's edit, and a plain `markClean()` after the load forgets
an edit made while it loaded.** Read "edited" BEFORE you draw, draw, and mark clean only when it was not (`refill(fn)` in
requirements-view's `openModal`). Cover the failed load as well, and every later refill (again, retry): each is its own call.

**Escape runs in two phases.** The pages' own listeners are capture listeners on the document; the guard's is a bubble
listener. A page listener must ask `pageEscapeYields(e)` (app.js) before it acts, or one Escape closes the dialog and leaves the
page. The Models panel and the Runs selection have such a listener too, not only the four detail pages.

**Every key handler of a dialog needs `guard.isTop()`,** on `document` or `window` alike, Enter and shortcuts included: the
"Discard changes?" question sits on top, and Cmd+Enter behind it would still save.

**The "Discard changes?" question does not stop work the dialog has out.** Moving a dialog onto the guard as a form turns "Escape
closes and aborts" into "Escape asks", and the request goes on behind the question. Run setup's note check answered meanwhile and the
run started (review, 2026-12-22, major). Give the guard `stops: () => <work is out>` wherever closing stops the work (a check before
a start, a list of writes sent one after another): Escape then closes a changed form unasked, like Cancel.
- Pin it: hold the request, press Escape, expect no question, the abort and no follow-up request. The Cancel button's row does not
  cover it. Give `stops` its row in each wrapper too (`openModal`, `createSheet`, `createDialog`): one that drops it stays quiet.
- After each `await` of such work ask whether THIS dialog is still on screen (`pluginModalShows(node)`, `layer().shows(node)`).
  `isConnected` is not enough: a closed `#plugin-modal` keeps its last body.

- `stops` is only for work that closing really stops. One short write cannot be stopped: hold the dialog with `busy` instead. When
  a list of writes stops half way, or a refusal lands after the dialog closed, tell the person with a toast: a message written into
  the closed body is lost (plugin Settings, review, 2026-12-22, major).
- When you look for more sites, list every `pluginModal(` call too, not only `guardModal(` and `openModal(`.
- **A Cancel button that calls `closePluginModal()` goes past `busy`.** Use `cancelPluginModal` (app.js); one short write is
  `const { busy, run } = oneWrite()`: `run(fn)` on the button, `{ busy }` on the guard. Press Cancel AND Escape in the test.
- After a write, a bare `modal.close()` closes whatever dialog is open by then: use `closeOwn(layer, node)` (mcp-view.mjs). Pin it by
  opening another dialog and another view before the answer, once with a good answer and once with a refusal.
- **`if (out) return;` on a Save button drops what was typed since the first press,** and the dialog then closes with "saved" (review,
  2026-12-22). After a good save compare the form with what was SENT and stay open when it differs (`typed` in manage-sheet.mjs `save`).
- A flag raised for the work (`out`, `shipping`, `saving`) needs a row that fails when it never falls: refuse the write, edit, press
  Escape, expect the question.

**Anything that makes the rest of `<body>` inert must skip `dialog[open]`,** or the question cannot be pressed.

**Tests that stay green with the rule gone:**
- The model menu stops every key at its own root, so a Tab sent to it never reaches the dialog's document listener. Send the Tab on
  `document` with the focus inside the menu to pin `yields`.
- After Discard the dialog closes one tick later: await before you assert. An Escape on an unchanged dialog closes it at once.
- A row that leaves a dialog open breaks the rows after it in a shared window: many reds from one break is that, not many pins.
- 'viewer' and 'decision' behave alike: swapping them turns nothing red.
