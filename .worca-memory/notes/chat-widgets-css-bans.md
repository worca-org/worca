---
name: chat-widgets-css-bans
description: What the CSS pins forbid in the chat widget parts (chat-widgets.css, chat-run-cards.css), so a new shape (a connector, a dot, a rule) is drawn the way the tests
paths: ui/public/chat/chat-widgets.css, ui/public/chat/chat-run-cards.css, test/ui-chat-widgets-css.test.mjs, test/ui-chat-run-cards-css.test.mjs, test/ui-chat-home-style.test.mjs, test/ui-design-language.test.mjs
updated: 2026-12-11T11:39:17.921Z
author: Denislav Prinov
---

Checked at `2ade163a4` (chat widgets tighter cards plan, 2026-12-11). Four test files each ban something in the two
widget parts. A shape that looks easy in plain CSS is often banned by one of them.

- **No `border-left` anywhere after the Chat home banner.** `test/ui-chat-home-style.test.mjs` cuts the assembled
  sheet from `/* ===== Chat P6: home ===== */` to its END. Every later part (`chat-widgets.css`, `chat-run-cards.css`,
  `card-nesting.css`, …) falls under its hex, `rgb(`/`hsl(`, white/black and `border-left` bans. Its one exemption
  (~:28) is the run group's old elbow rule. `test/ui-chat-widgets-css.test.mjs` bans `border-left` in its part too.
- **No `transparent` at all in `chat-run-cards.css`** (`test/ui-chat-run-cards-css.test.mjs`). That rules out a
  `radial-gradient(… transparent)` dot.
- **`box-shadow` only `var(--shadow-widget)`, and only on `.chat-widget` / `.chat-run-card`**
  (`test/ui-design-language.test.mjs`; the widgets-css test counts exactly two shadow rules). No shadow-cloned dot.
- **Corners are radius tokens**. `50%` is allowed only on the ROUND list, and `--r-pill` only on selectors starting
  `.chat-widget`, `.chat-widgets-chip`, `.chat-run-` or `.chat-piece-` (design-language `wgPart`).
- **Colours are tokens only.** Every `--cwg-*` must be `light-dark(#XXXXXX,#XXXXXX)`. The accent family is allowed
  only on chat prefixes.

How a three-piece connector fits (a line plus a dot on each border, the "tie"):
- Draw the line with the positioned card's own `::before` (a 1px wide box with a `background`).
- Draw the dots with the card HEAD's `::before`/`::after` (`.chat-widget > .chat-widget-head`, 5px boxes,
  `border-radius:var(--r-pill)`). The head has no `position`, so its absolute pseudos are placed against the card.
- Keep `pointer-events:none` on all three.
- The offsets are counted from the card's PADDING box, 1px inside the border. A line at border-box x=31 is
  `left:30px`.
