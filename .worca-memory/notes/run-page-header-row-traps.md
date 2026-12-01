---
name: run-page-header-row-traps
description: Traps for any change to the run screens' header row (.rd-bar-end, the tool strip, ⋯ runMoreItems) or the state line (.run-state-line): sizing pins, the panel hi
paths: ui/public/runs/runs.html, ui/public/runs/run-chrome.css, ui/public/run-status-card.mjs, ui/public/terminal/terminal-pane.css, ui/public/shape/shape-it.css, ui/public/run-width.mjs
updated: 2026-12-01T10:44:17.135Z
author: Denislav Prinov
---

Checked at `3a45a2f8c` (refining run page restyle 09, the header row, 2026-12-01). The plan had passed planning and
had all of these wrong or missing.

**The bar's buttons**
- A bordered box around the tool icons cannot be 32px high. `tools/button-audit.mjs` `BUTTON_SPEC` checks every
  `.btn` inside `.rd-bar-end` (`mediumIn`) at height 32, with a 6px or 0px corner (CI `verify:run-monitor`,
  `verify:theme`). `shape-it.css:357`, `:359` force the icons to 32×32 at specificity 0,5,0. Under
  `*{box-sizing:border-box}`, a 32px box with a 1px border is 30px inside.
  - Join the icons the way `.btn-split` joins its halves (`scheduled-runs.css:11-13`): each icon keeps the bar's border,
    followers take `margin-left:-1px`, and only the outer corners are rounded.
- The panel hides the strip with `.crp .tool-icons{display:none}` (`terminal-pane.css:95`, 0,2,0). Run-page parts load
  before it. So any `display` set on `:is(.rd,.hd) .rd-bar-end > .tool-icons` (0,3,0) shows the tools in the panel.
- The live Pause and Resume are ONE button, `.rd-pause` (its `data-action` flips). A class tied to Resume must be
  toggled in `paintRdHeader`, after the Pause guard. The saved `.hd-resume` is Resume only, so markup works there.
- `HOOKS` in `test/ui-design-language.test.mjs` (~:120) holds `rd-stop`, `hd-stop`, `rd-pause` and
  `btn-split-more`. A skin property on a selector whose last compound is one of them fails. Colour Stop's glyph on
  `> svg` instead.
- The Overview icon in the strip has no `data-tool-kind`, and Design is hidden with the `hidden` attribute
  (`tool-panel.mjs:541-595`). Key "visible icon" rules and menu items on `[data-tool-kind]:not([hidden])`. Under 760px
  the whole strip is `display:none`, so a layout-visibility check finds nothing.

**jsdom**
- `runScreenNarrow(el)` reads `getBoundingClientRect().width` and is narrow only when `0 < w < 760`. jsdom's 0 reads
  as wide. Stub the root's `getBoundingClientRect` (pattern `test/ui-run-line.test.mjs:643`); a `clientWidth` stub
  does nothing.
- The person chip shows only when `viewer.shared` (`personShown`), which a boot sets once from a shared whoami.
  Rows that assert it belong in `test/ui-attribution.test.mjs` (`whoami: SHARED`). A kind chip exists only on folder
  and no-project runs (`run-kind.mjs:30`).

**The state line's pins**
- `paintStateLine` builds its children once through the `host.__sl` expando, using `replaceChildren` (run-status-card).
  Any helper that adds children must fill that same cache, or the first paint wipes them.
- Tests that read the whole line's text break as soon as it gains a child:
  - `test/ui-one-model.test.mjs` ~:508, ~:551 (three children);
  - `test/ui-history-detail-tabs.test.mjs` ~:2328 (`data-text === textContent`);
  - `test/ui-history-base-check.test.mjs` ~:432;
  - `test/ui-running-detail.test.mjs` ~:2884, ~:2902 (the question link's `aria-label` is `data-text` + ". Go to the
    questions").
  Check the words through `data-text`.
- `test/ui-run-overview-page.test.mjs` ~:884-893 counts the line's `title` writes to count head paints. Keep writing
  `title` on every paint.
- `.run-state-step` uses `white-space:pre` to keep its leading " · ". A new sibling span needs it too.

**Found in refine cycle 2 (same checkpoint), each missed by cycle 1**
- jsdom does not split a shorthand that holds `var()` into longhands: `border-left:1px solid var(--line)` reads `''`
  under every name, `background:var(--panel)` reads `''` as `background-color`. A `winning(el, prop)` row
  (`ui-functional-css`) must read the name the rule writes; write single-value properties, one corner each, `0` not
  `0px` (`ui-design-language` `TOKEN`). jsdom DOES match `:has()`: pin such a rule with `winning()`, not its text.
- app.js does not import `runScreenNarrow` (only `run-line.mjs` does).
- Saved paint order: `paintHdHeaderMeta` (the person chip, `.hd-row2` today) runs BEFORE the line's first paint
  (`setupHdActions` → `paintHdBanners`), `paintHdGlance` (kind chip) after; some paths repaint the meta alone. Two
  painters sharing one chip host need `prepend` for the first chip.
- `whenLabel` already holds the clock ("Nov 22, 17:49"); `splitDateStamp`'s `clock` is always `''`.
- On the Runs page the run screen sits beside the sidebar (224px) and the list (340px) from an 880px shell: a 1280px
  window is a ~716px `rd` container, under any 760px container rule.
- `docs/design-system.md`: `shape-docs` reads `### Card head` up to the next heading; a new heading inside it cuts the
  pinned feature-page sentences. The ⋯ paragraph (Patterns, ~:1129) and `docs/runs.md:67` (Details strip) name the
  bar's and strip's contents too.

**The strip and the masks**
- `test/ui-run-page-head.test.mjs` ~:81 and `test/ui-run-overview-page.test.mjs` (~:515, ~:537, ~:928) pin the strip's
  cell lists. `test/parity-visual.test.mjs:53` pins `tools/parity/visual-masks.json` row for row against
  `docs/parity-harness.md`'s table: change both together.
- `node tools/test.mjs --related` picks 306 files for `app.js` and 811 for `parts.json`. List the pins by hand.

**Proved in headless Chrome (implementation review, 2026-12-01)**
- A `flex-shrink` ratio is NOT "this part gives way first". Shrink is weighted by shrink x basis, so facts
  `0 1000 auto` beside step `0 100 auto` still takes ~10% of the cut from the step: at a 336px line, "Working · Implement ·
  task 3 of 8 · worca · started 13:21" showed BOTH the step and the facts cut with "…" (step 155/156px, facts 125/136px).
  A ratio of ~1e6 (`.run-state-facts{flex-shrink:1000000}`) leaves the step whole until the facts reach 0. Prove a
  cut order by measuring each span's `scrollWidth > clientWidth`, never by reading the rule.
- `.tool-icon.has-dot{position:relative}` (`terminal-pane.css:97`) paints a dotted icon ABOVE its later, unpositioned
  neighbour, so in the joined strip that divider shows the dotted icon's `--line-2` right border, not the follower's
  `--line` (pixel 227 vs 236). Joined siblings that may be positioned all need `position:relative`, so DOM order decides.
- No padding or border sits on `.rd`/`.hd` in any host, so `runScreenNarrow` (border box) and `@container rd` (content
  box) agree at every width, classic scrollbars included (`.run-screen-detail` scrolls, the root does not).
- Probe recipe that worked: the assembled `style.css` (fonts rewritten to `file://`) + the real `#run-detail-tpl` /
  `#hist-detail-tpl` from the assembled index.html, cloned into `.runs-pane > .run-shell > .run-screen-detail` and moved
  like `barIntoHeader`; a ~40-line CDP driver (global WebSocket, `--remote-debugging-port=0`). The first mount measures
  with fallback fonts: mount once and discard it.

**Live seeded probe of the finished run's buttons (run 10 review, 2026-12-01)** — the header group is painted by app.js,
so the template probe above cannot show it. Seed as in [[actions-checkout-live-probe]], plus:
- A FAILED run must be seeded `status: 'error'`. `'failed'` reads Stopped (`run-model.mjs` `stateOf`): no Report.
- Create PR needs `ghAvailable` (`hasGh` runs `gh --version`). Put a fake `gh` first on PATH that answers `--version`
  and exits 1 otherwise, so nothing reaches GitHub. Add a local bare `origin`, else Link remote replaces Create PR.
  An OPEN PR: `UPDATE pipelines SET pr_url = ?, pr_number = ?, pr_state = 'OPEN' WHERE id = ?`.
- The chat run panel opens with no thread at `#chat/new/run/<pid>`: 464.6px wide at a 1280 viewport, 440 at 1000,
  a 360 sheet at 360.
- Measured at `275ef31d5` + run 10: a ready / in-review run's bar is never on the title row at ≤1280 (title basis
  330 + 332-453px of bar > the 652px split header). The group shrinks only below ~520; at 320-340 View PR's label is
  0px wide (icon only). The View PR ▾ menu was 33.5px off the left edge at 320-380 at the checkpoint (Where card), and
  10px off at 320 only in the header: pre-existing, not a header regression.
