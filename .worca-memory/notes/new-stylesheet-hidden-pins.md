---
name: new-stylesheet-hidden-pins
description: Tests outside a feature's own list that a new ui/public stylesheet, icon or design-system doc edit trips; read before planning or reviewing CSS or an icon
paths: ui/public/**/*.css, ui/public/parts.json, ui/public/icons.mjs, ui/public/shell/self-hosted.css, docs/design-system.md
updated: 2026-12-11T23:36:00.389Z
author: Denislav Prinov
---

These pins fire on a new part listed in `ui/public/parts.json`. Each was missing from a plan's run list (run page
restyle 03, refine 2026-11-30, checked at `394a3a24c`). When `--related` is barred (a `package.json` change selects
the whole suite), name these files in the run list by hand.

- `test/ui-design-language.test.mjs` scans the ASSEMBLED style (every part, in order; it skips `@keyframes`).
  - The violet rule fails any rule outside `VIOLET_OK` whose body names `var(--violet`, custom properties included:
    `.x[data-tone="merged"]{--tone:var(--violet)}` fails. Colour the one element directly and list that exact
    selector. The JS scan also bans `tone: 'violet'` and `var(--violet` in any ui/public `.mjs`.
  - `var(--r-pill)` is allowed only on `.switch`, `.rl-*` parts and `wgPart` (selectors STARTING `.chat-widget`,
    `.chat-widgets-chip`, `.chat-run-`, `.chat-piece-`); `--r-lg` only on `.rpc-card` and `lgPart` (end-anchored).
    A mockup page drawn with pills and 12-20px cards needs its own dated prefix helper added to both asserts (the
    widgets' `wgPart`, 2026-12-09, is the precedent; the Schedules plan proposed `sxPart` for `.sx-`), else it must
    snap to the house shapes. Say which in the plan: it is the person's call.
  - Heights 26/31/34/36/43/44/55/78 (`OFF_SCALE`) fail on any selector whose last compound has a control word
    (`tab seg btn chip preset act folder switch button`): a mockup's 44px button becomes `.btn-lg` (40). Rows are free.
  - No resting `box-shadow` (a mockup's `0 1px 2px` card shadow is dropped); `--shadow-pop` only on a FLOATING name
    or a selector some rule positions `absolute`/`fixed`/`sticky`. Font sizes only from the `--fs-*` scale.
  - No solid ink on a pressed toggle (`:703`, ratchet over `test/fixtures/design-debt.json` `solidPressed`): a last
    compound with `[aria-pressed="true"]`, `.on` or `.active` and `background:var(--ink)` fails unless the selector
    names `.btn`/`.nav`; the message forbids adding to the fixture. A mockup's solid-black picked day or chip snaps to
    the selected-filter look (`--field` fill, 1px ink edge, ink text). The Schedules plan (2026-12-12) listed
    `.sx-cal-day[aria-pressed="true"]{background:var(--ink)}` and missed it; a prefix widening (`sxPart`) covers shapes only.
  - `50%` corners need a name that matches `ROUND` (`dot`, `-ava`, `knob`, …).
- `test/ui-shared-controls.test.mjs`:
  - A `color-mix()` recipe (whitespace removed) in TWO rules outside the first `:root` fails, unless it holds
    `var(--c)` or `currentColor`. Group the selectors into one rule, or make it a `:root` token.
  - The guide's violet row must keep starting `violet | \`--violet*\` | Labs only`.
- `test/ui-design-css.test.mjs` pins `/The named exceptions are the away screensaver .* and the Design stage/` with no
  `s` flag. A new Motion exception goes after it on the same line.
- `test/models-page-tabs.test.mjs` pins `ICONS`' last two keys as `briefcase`, `cloud`. Never append a glyph at the end.
- `test/ui-theme-tokens.test.mjs`: a colour token must be `light-dark(A,B)` in the FIRST `:root` of `self-hosted.css`.
  `transparent` and `color-mix()` are not literals.
- `test/ui-functional-css.test.mjs` replays the `display` cascade so that the global `[hidden]` rule wins: no
  `display:…!important`, and no CSS nesting, which jsdom may not parse.
  - To watch a new `ROWS` entry go red, the temporary rule needs two classes, e.g.
    `.rl .rl-cells{display:flex !important}`. A one-class `!important` (0,1,0) never outranks the global
    `[hidden]:not([hidden="until-found"])` (0,2,0, also `!important`), so it stays green. The run 03 plan's red step
    assumed otherwise (2026-11-30).
- `test/extension-css.test.mjs`: every `:root` token reaches the sidebar. This is automatic; run it anyway.

More pins, checked at `960769979` (run page restyle 05, refine, 2026-11-30):
- `--related` is useless for such a change: `icons.mjs` alone selects 678 test files. Name these by hand too:
  `extension-css-coverage`, `ui-run-line` (`:424`: run-line right after run-card in parts.json), `ui-plan-panel`
  (`:142-158` pins `run-card.css`'s 960px grid block), `ui-sidebar-compact` (bans `\b298\b|\b76px\b` anywhere in the
  stylesheet), `ui-chat-style`, `ui-pr-controls` and `ui-chat-run-card` (their `glyphOf` returns the FIRST icon key
  with a given glyph, so a new icon's glyph must be unique).
- `ui-design-language`'s `--r-lg` check is end-anchored per top-level comma part (`/\.ask-composer-box$/`) and reads
  only the `border-radius` shorthand: widened to a new class, `.x .rov-card` passes, while `.rov-card.rov-extra`,
  `.rov-card:hover` and `:is(.a,.b)` fail (commas inside parentheses are not split).
- `ui-shared-controls` reads `bodyOf('.rd-sheet')` (exact selector parts only) and expects `padding:var(--pad-card)`.
  Its `PAGE_CARDS` list (`:459`) names each such card; removing a page's card class (e.g. `.sched-feed`) means
  dropping it from that list too.
- `ui-functional-css:154-162` takes the FIRST rule whose selector is exactly `.rd-kv-row` and expects `display:grid`:
  a bare `.rd-kv-row` in a part that loads earlier (even inside `@container`) hijacks it.
- Parts are concatenated with nothing between them: a new part must end with a newline.
- `test/split-by-feature-css.test.mjs` "real style.css … no problem" (run page restyle 13, 2026-12-01; the only new red
  of the chain's first whole suite, missed by 12 runs that ran only their own files): every depth-0 comment line that
  opens with `/* ---` (or `===`, `###`, `──`) is a SECTION heading, and its title must match exactly one feature's
  `css` regex in `tools/split-by-feature/feature-map.json` ("unmapped CSS section: …"). A new part's first-line heading,
  or a retitled one, must start with a mapped prefix (`Running detail:` for runs/*, `Statistics view` for stats rules),
  or be a plain `/* … */` comment (its rules then join the previous section). Check in one call:
  `splitCss(readStyleCss(), loadMap(root)).problems` (`tools/split-by-feature/css.mjs`, `plan.mjs`).

Unpinned shared rule, checked at `e7cafe732` (run page restyle 06, refine, 2026-11-30): `running-detail-bar.css:293`
`.rd-stats{display:grid;…}` sits right above the run page's `.rd-facts` rules (`:294-298`) but is the feature page's
ONLY tile grid (`statTiles` in `.gpage-tiles`; `group-page.css:140-141` overrides it narrow only). A plan range
"`293-297`" for "the `.rd-facts` rules" deletes it and every jsdom test stays green; only
`tools/verify-overview-card-cdp.mjs:343` and `verify-ship-card-cdp.mjs:720` measure it. When removing run-page tile
CSS, keep `.rd-stats`, `.rd-stats > div`, `.rd-stats b`, `.rd-stat-link` and `.rd-stats > div > span` (`:299-310`).

**Moving rules out of one part into new parts (plan 08 slice 08-2, 2026-12-03).** A new part placed BEFORE the source
part in `parts.json` reverses the order of every kept rule that sat above a moved one. Proof that worked in ~2 s:
flatten `readStyleCss()` of a checkpoint copy and of the tree into top-level rules (inner rules keep their `@media`
head), compare the sorted lists (equal = nothing lost or doubled), map each old rule to its new index, and for every
pair whose order flipped list those with equal specificity (css-what in node_modules parses selectors), an overlapping
property and a shared class on the rightmost compound. At 08-2 the 5 hits all set the same value or different
longhands. The CSS-reading test rows (`readFileSync('…/shape-it.css')` + regex) then go red: they must read the new
part plus the old one in parts order. `git grep -l <part>.css -- test` lists them.

**A shadow on an overlay of a "no shadow" component (chat widgets sheet, 02-3, 2026-12-03).** Two
`ui-design-language` rows meet: "chat widgets: no resting shadow" bans `box-shadow` on ANY selector naming
`.chat-widget*` (a `[data-sheet="open"]` state does not exempt it), and A2 "floating shadow tokens only on floating
surfaces" allows `--shadow-sheet`/`--shadow-pop` only on a selector matching its FLOATING list (`dialog`, …). What passed
both: the shadow on an attribute selector of the open state, `.chat-page[data-widgets-sheet="open"] >
[data-chat-widgets][role="dialog"]`, with `role="dialog"` set only while open (`test/ask-panel.test.mjs` forbids a
resting `[role="dialog"]` in the page).

**A "section" that runs to the end of the stylesheet (chat widgets fixes, 2026-12-11).** `test/ui-chat-home-style.test.mjs`
cuts its section from the `/* ===== Chat P6: home ===== */` banner to the END of `readStyleCss()`. So every part after
`chat/chat-home.css` in parts.json (`chat-widgets.css`, `chat-run-cards.css`, …) falls under its bans: no hex, no
`rgb(`/`hsl(`, no `white`/`black`, no `border-left`. A neutral 1px `border-left` elbow in `chat-run-cards.css` passed
every scoped CSS test and was the only red of a 31,485-test full suite. Before adding a banned declaration to any chat
part, `git grep -n "css.slice(css.indexOf" test/` for to-EOF section cuts and run those files too.
