---
name: chat-widgets-groups-rig-traps
description: Fixture traps of test/ui-chat-widgets-groups.test.mjs's rig (the column beside a chat): Plans cards on ended runs, the fold's children pins, refollow timing; an
paths: test/ui-chat-widgets-groups.test.mjs, ui/public/chat/widgets-column.mjs, ui/public/chat/run-card-facts.mjs, ui/public/chat/run-card-view.mjs, ui/public/chat/widget-card.mjs, ui/public/chat/chat-run-cards.css, ui/public/chat/chat-widgets.css, tools/verify-chat-layout-cdp.mjs
updated: 2026-12-11T12:48:30.774Z
author: Denislav Prinov
---

Found on the chat widgets fixes run (Task 2, the fold, 2026-12-11).

- **A held run that ended is not the tab's copy.** Since the chat widgets fixes C4, `run-card-facts.mjs` `snapOf` sends
  a held snapshot with `terminal` and an ended status (`moment(7)`, or `held()` of any done/stopped/error run) to
  `endedSnap`, which draws from the SERVER read `GET /api/ask/runs/<id>`. The rig's `other()` answers 404 there by
  default, so the card has no `line`, `plansOf` gets no step with task cells and the Plans card never shows (the
  `/api/runs/<id>/tasks` read is never even asked). Adding `progressFacts` to `moment(7)` does not help. For "an
  ended run's Plans card" keep the snapshot running (`held('r5', M, moment(3))`) and set `ended: true` on the FOLLOW:
  the fold reads `f.ended`, the facts read the held copy. To test an ended run's card text, answer `other(url)` for
  `/api/ask/runs/<id>` (pattern: the "settle, pull request and watch frame" test).
- **The fold button's children are pinned twice**: `ui-chat-run-card-view` "the fold button…" (classNames, the chevron
  as `ic chat-run-chev`) and `ui-chat-widgets-groups` "the group is named…" (first class only, `chat-run-chev`). A new
  span in `.chat-run-fold` (Task 2 added `chat-run-hides` before the chevron) changes both.
- **`pipelines-changed` now refollows** (`refollowSoon`, 400 ms, only while `shownFollows()` is non-empty). Tests that
  send it and then `settle()` with real timers never see the follows read (6 × setTimeout 0 < 400 ms); use
  `t.mock.timers.enable({ apis: ['setTimeout'] })` + `tick(399)` / `tick(1)` + `flush()`, as the 400 ms test does.
- A docked card's press in the rig: `post(call)` answers every POST; hold only URLs ending `/press` with a `deferred()`
  to see the card while `aria-busy="true"`. Button holds go in `doc0(..., { holds: { '<widget>/<button>': { card, state } } })`.

**Checking the cards in Chrome** (tighter linked cards, 2026-12-11):
- **Any card state without seeding a run:** `tools/verify-chat-layout-cdp.mjs` `GALLERY` imports `/chat/run-card-view.mjs` and
  `/chat/widget-card.mjs` IN THE PAGE and paints fixture cards into a `div.chat-page[data-widgets="column"] >
  aside.chat-widgets` it appends, so the real stylesheet styles them. A widget `hero` needs its numbers (`{kind:'count',
  done, total, segs:[...]}`, `{kind:'files', n}`): a bare `{kind}` paints "undefined of undefined".
- **A one-off walk with the proof's seeding:** in node, take the proof's text up to and including its line
  `await send('Page.enable'); await send('Runtime.enable');`, append your steps, then the proof's closing lines from
  its `console.log(failures.length ? ...` line on. Write the result to scratch and run it with `--root <worktree>`
  (`ROOT` comes from `--root`). You get the widget chat `wg` (two runs, docked and loose widgets), `base`, `ev`,
  `until`, `settle`, `shot` and `check`.
- **The state line shares one baseline:** the word (22px on a 28px line) and its detail (an 18px line) sit about 8px
  apart at the top. "One line" means the detail's box lies inside the word's line box and starts right of the word;
  a "tops within 6px" check is red on a correct card.
- **The side column slides in:** a sheet measured right after `#topnav-ask` read 316px wide with 284px cards (320 and
  288 once open). Wait for the column's full width before measuring the sheet.
- **The proof's gallery never draws the run line:** every `GALLERY` fixture passes `line: null`. For cards with real
  lines, build RunCards in node (`runModel`, `runLine`, `lineEndFor` + `runCardOf` over
  `test/helpers/run-line-fixtures.mjs` `moment(n)`: 3 = working, 7 = ready; `moment(4)` with status and last step
  `error`, `active = []` = failed with a `failed` wait), serialise them and paint them in the page.
- **Comparing against a design board:** a board `template.html` opened by file:// draws text about 10% narrower than
  the app (22px "Merged" is 74.5px there, 83px in the app). Compare vertical offsets and fixed sizes, not text widths
  or where lines wrap. A board's "today" and "proposed" columns can share a simplified drawing (the run line's bar).
  Such a part is not a target of the change; diff the two columns before calling a gap a defect.
