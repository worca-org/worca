---
name: chat-card-house-parts
description: Read before planning or reviewing a Chat card that reuses house parts (failure words, schedule confirms, tips, chips, loop rows, the card cache handle, the docs
paths: ui/public/ask-panel.mjs, ui/public/chat/*.mjs, ui/public/chat/*.css
updated: 2026-12-05T21:37:39.635Z
author: Denislav Prinov
---

**Retiring a card kind: the moment track has its own reader (M5 review, 2026-12-05).** Drawing an old card as a
closed line in `buildCardNow` or a registered builder does not reach `cardStatus` (`ui/public/chat/moments.mjs`). A
typeless card falls through to "Proposal", and state `proposed` gives tone `wait`: "Waiting for you" with the amber
mark on a card with no button. A type in `MOMENT_CARD_TYPES` (`changes`) reads the same. Any change that closes a card
kind shares ONE predicate between the drawer and `cardStatus` (which returns null for it), with a `chat-moments` row.
- A panel row on the track (`test/ask-panel-moments.test.mjs`) needs a chat of at least TWO turns: the track hides
  under 2 (`turns.length < 2`), so a one-message fixture reads `ticks().length 0` (chat flow C4, 2026-12-05).
- `createRunLineRow` (`chat/run-line-row.mjs`) always builds View run and fixes its ident at build. A state with no
  run yet (C4's `starting`) draws a plain `.rpc-line` and is rebuilt into the row when that key clears
  (`paintLine` compares the key, not only `lineKindOf`).

**Fit defects the cycle-1 implementation review flagged (2026-12-01).** Each one recurs on any new card or sheet:
- **A dialog title on a `div.card` loses to `.card h2`.** That rule is `{margin:0 0 18px}`, 0,1,1
  (`shell/views.css:22`), and it beats a one-class `.x-title{margin:0}`. Build the head as `div.card-head > h2`
  (`schedule-sheet.mjs:291`), or scope the rule.
- **A native `select` laid over a text face is still a choice in a sentence.**
  - The face takes the `btn btn-sm btn-quiet` look and the 12px ▾ (design-system › Menu).
  - A class beside `.btn` may set layout only (`buttons-component.css:4`): never its colour or weight.
- **Any new Run now or Skip surface needs the Schedules page's #1482 one-press guard** (`schedules-view.mjs:150-161`).
  A ⋯ menu item can be picked again while its POST is out.
- **A busy button kept focusable with `aria-disabled` still fires clicks.** The refused second press must return before
  it touches the first press's busy state (`idle()`). A "2 presses post 1 run" row must also assert the busy label after
  the second press.
- **`toggleMenu` (`workflows/menu.mjs:145`) sets only `aria-expanded` on its anchor, never `aria-haspopup`.**
  - A cleanup that finds an open menu by `[aria-haspopup="menu"][aria-expanded="true"]` misses any plain button used
    as an anchor. In cycle 2 the compact card's `dispose` missed Shape first's You lead as menu this way.
  - Give every anchor `aria-haspopup="menu"` (the house triggers do), or match on `aria-expanded` alone.
- **A "this run is a shaping run" check needs four ids, not `wf_shape`.** A shaped start runs `wf_shape`,
  `wf_shape_ux`, `wf_shape_req` or `wf_shape_ux_req` (`src/core/shape/run.mjs:143`), and the snapshot's
  `stepper.template.id` is the one that ran. The browser has the sets in `ui/public/graph/composer.mjs:45, :47`.

Checked at `b7b5be31d` (2026-12-01, compact proposal card plan v4). Three review cycles missed these. One reviewer even
proposed hand-written error words that this module already covers.

- **Failure words have a house module.** `ui/public/action-errors.mjs` calls itself "One wording for the Runs list,
  groups, schedules, the chat card and the run / group pages".
  - `actionError(what, err)` returns `Could not {what}`, plus either `UNREACHABLE_DETAIL` (a network error) or
    `{reason}. Nothing was changed; try again.`
  - The Schedules page uses it for the scheduled-card actions: `'start the run now'` (`schedules-view.mjs:428`) and
    `'cancel the waiting run'` (`:278`). Its Delete confirm is at `:336`.
  - Do not write new "Could not reach Worca…" sentences.
  - The page's `act()` (`schedules-view.mjs:140-144`) wraps the server's text as well (`api()` → `httpError`, and
    Run now's `failReason`). Using `actionError` only for no-text failures still leaves two wordings.
  - Every house caller shows it through `notify` (a toast). Its `NEXT` words for a 404 or 409 say "Reload the list…",
    which reads wrong on a chat line. Pass `next`.
  - The page's ticket Cancel asks first (`:263-276`): it reads `/api/schedules/dependents`, then shows
    `Cancel scheduled run` with a note naming the waiting runs that will be marked missed. Today's chat card Cancel
    asks nothing.
- **Docs that name the proposal card's words** (`Start run`, `Shaper` / `Run as is`, the Agents lane, Start now /
  Change…). A card rewrite must update them: `docs/chat.md:65` and `:186`, `docs/shape-it-first.md:23` and
  `:540-554`, `docs/models.md:1565-1573`, `docs/scheduled-runs.md:284`, `docs/ui-levels.md:453-463`.
  `test/shape-docs.test.mjs` pins only the `Small runs` section (`docs/shape-it-first.md:613`).
- **`.rd-tip` assumes it sits on the right.** It is right-aligned (`right:0`) and opens above its host, up to 320px
  wide (`runs/running-detail-bar.css:350`). Its only narrow flip is inside `@container rd-head`.
  - On a left-side control in a narrow card, the tip runs off the card's left edge.
  - `.ask-card.ask-rp` is also `overflow:hidden` (`chat/run-proposal.css:4`), which clips it.
  - A card using the tip needs `left:0; right:auto`, plus a CDP check that the tip's rect is in view.
- **Chip sizes.** A chip is 18px (`docs/design-system.md:234`). `tools/button-audit.mjs` `SIZE_SPEC` checks every
  `.badge` at `chipHeight: 18`, and every `select` at 28 or 32px with a 6px corner.
  - A pressable chip is a 28px control (`.filter-chip`). Touch raises buttons to 40px.
  - A 24px `button.badge` fits neither scale. `verify:theme` seeds no proposal card, so no audit catches it yet.
- **Loop-cycle rows are not shared.** `loopRow` is a closure inside `openRunSetupOverlay`
  (`run-setup-overlay.mjs:222`). It writes the overlay's `loops` and calls `sync()`.
  - "Render as the overlay's rows" therefore means a copy, unless the plan exports a row builder.
  - Only `MIN_CYCLES`/`MAX_CYCLES` are exported.
- **The card-cache trap in the team note ask-panel-card-traps is stale.** That note says `relayoutCards` crashes on a
  handle without `parts`. It no longer does: it reads `c.handle.parts` only when present (`ask-panel.mjs:7605`), and it
  calls `handle.relayout(w)` if that is a function. A `{ el, handle: { relayout }, dispose }` card is safe.
- **Part order.** `chat/ask-worca-live.css` (`.ask-card-stub`, `.ask-card-failed` red) loads before
  `chat/run-proposal.css`. `scheduled-runs/scheduled-runs.css` (`.ask-card-sched{flex-wrap:wrap}`) and
  `ui-levels/interface-mode.css` (`.link-btn`) load after it.
  - An equal-specificity colour rule on a stub root in `run-proposal.css` greys the failed line.
  - A no-wrap rule on `.ask-card-sched` loses.
