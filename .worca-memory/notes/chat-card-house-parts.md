---
name: chat-card-house-parts
description: Read before planning or reviewing a Chat card that reuses house parts (failure words, tips, chips, loop rows, the card cache handle): what each part really is a
paths: ui/public/ask-panel.mjs, ui/public/chat/*.mjs, ui/public/chat/*.css
updated: 2026-11-30T23:45:43.487Z
author: Denislav Prinov
---

Checked at `b7b5be31d` (2026-12-01, compact proposal card plan v4). Three review cycles missed these. One reviewer even
proposed hand-written error words that this module already covers.

- **Failure words have a house module.** `ui/public/action-errors.mjs` calls itself "One wording for the Runs list,
  groups, schedules, the chat card and the run / group pages".
  - `actionError(what, err)` returns `Could not {what}`, plus either `UNREACHABLE_DETAIL` (a network error) or
    `{reason}. Nothing was changed; try again.`
  - The Schedules page uses it for the scheduled-card actions: `'start the run now'` (`schedules-view.mjs:428`) and
    `'cancel the waiting run'` (`:278`). Its Delete confirm is at `:336`.
  - Do not write new "Could not reach Worca…" sentences.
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
