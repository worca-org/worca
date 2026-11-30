---
name: new-stylesheet-hidden-pins
description: Tests outside a feature's own list that a new ui/public stylesheet, icon or design-system doc edit trips; read before planning or reviewing CSS, an icon or a gu
paths: ui/public/**/*.css, ui/public/parts.json, ui/public/icons.mjs, ui/public/shell/self-hosted.css, docs/design-system.md
updated: 2026-11-30T13:39:18.670Z
author: Denislav Prinov
---

These pins fire on a new part listed in `ui/public/parts.json`. Each was missing from a plan's run list (run page
restyle 03, refine 2026-11-30, checked at `394a3a24c`). When `--related` is barred (a `package.json` change selects
the whole suite), name these files in the run list by hand.

- `test/ui-design-language.test.mjs` scans the ASSEMBLED style (every part, in order; it skips `@keyframes`).
  - The violet rule fails any rule outside `VIOLET_OK` whose body names `var(--violet`, custom properties included:
    `.x[data-tone="merged"]{--tone:var(--violet)}` fails. Colour the one element directly and list that exact
    selector. The JS scan also bans `tone: 'violet'` and `var(--violet` in any ui/public `.mjs`.
  - `var(--r-pill)` is allowed only on a selector whose every comma-part is exactly `.switch`.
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
