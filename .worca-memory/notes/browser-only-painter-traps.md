---
name: browser-only-painter-traps
description: Traps in a ui/public DOM painter and its CDP proof that jsdom tests cannot see (text measuring, icon() sizes, animation rank, computed colour forms, mutation-fr
paths: ui/public/**/*.mjs, ui/public/**/*.css, tools/verify-*-cdp.mjs, test/verify-*-cdp.test.mjs
updated: 2026-12-01T03:26:11.450Z
author: Denislav Prinov
---

Probed 2026-11-30 (headless Chrome and jsdom 30, refining run page restyle 03, the run status line). Each one passed
two plan reviews on reading. jsdom has no layout, so every jsdom test stays green while the real bar breaks.

**Measuring text**
- An inline `<span>` reads `scrollWidth` 0 in Chrome, and `width: 0` on it is ignored. A painter that measures labels
  by `scrollWidth` needs them to be flex items (parent `display: flex`), or `inline-block`. Hidden labels must use
  `opacity` / `visibility` / `max-width: 0`, never `display: none` (also 0).
- `getBoundingClientRect` includes `transform: scale()`: measure scaled pills by `scrollWidth`.
- Write the labels BEFORE measuring them in the same paint. The trap is a rebuild at a width already known. The fresh
  spans are still empty and read 0, so the names count as not measured. The new ResizeObserver's first answer has the
  same width, and a callback that acts only on a width change returns early. The names then stay off for good. Pinned
  in `test/ui-run-line.test.mjs` ("the observer and the fonts": a rebuild at 1150 shows names on that paint).
- A bare text node in a `display:flex` element becomes an anonymous flex item, and its edge spaces collapse: `' → '`
  between two spans drew `main→fix/…`, and `'Commits to '` before a span drew `Commits tomain` (the compact proposal's
  branch line, 2026-12-01). `textContent` and every jsdom assert still read the spaces. Put `white-space:pre` on the
  flex element, or wrap the words in a span. To pin it live, measure the text node's `Range` width (at least 1 em).

**Hit tests in a CDP check**
- `elementFromPoint` skips `pointer-events:none` elements. `.rd-tip` has it, so an "is the tip on top at its corners"
  check fails on a correct page. Set `pointer-events:auto` on the tip for the read only, then put it back.
- A transcript that pins to the bottom pulls a bare `scrollIntoView` back. Send a CDP `mouseWheel` over it first.

**Proving the proof (implementing run 03, 2026-11-30)**
- `npm run verify:run-line` takes ~32 s. A mutant of a browser-only fact must turn it red. Proved: names as inline
  spans, the check keeping its inline size, off pills given `pointer-events: auto`.
- Equivalent mutants, so do not chase them:
  - a pill's own `pointer-events: none`, because it inherits that from `.rl-box`;
  - the base glide rule's `.rl[data-tone]` prefix, because the explicit `running` variant still wins. The jsdom
    stylesheet test pins that prefix.
  - `.rl-lb{flex:none}` (a `nowrap` label's min-content is its full width) and observing `.rl-zone` instead of the
    track (same width; the same-width return swallows the height answers). jsdom pins the track.
- Equivalent in `run-line.mjs` itself (review sweep 2026-11-30, 200 000-input fuzz of `layoutRunLine`): the waiting
  bubbles' extra passes (`pass < 8` vs 1) and the three flip filters (both-compact `continue`, `!f.compact`, the
  `changed` filter), because a compact span is always inside its full span, so pass 1 is already the fixed point;
  `waiting.has(i)` in `gone` (a bubble's span always covers its own dot); `W > 0` in `names` and `total >= 2` in
  `merged`. Through `runLine`: a full line always has `cur -1`, so `!now.full` / `line.full ? -1` / `now.cur >= 0` in
  `toneStep` are dead; snap `full` follows `tone`; the bubble's step is never `todo`/`skipped` (`i === c ||`).

**`icon(doc, name, size, cls)` (`ui/public/icons.mjs`)**
- It puts an INLINE `width`/`height` of `size`px on the span. A stylesheet rule that folds it (`width: 0` with a
  transition) never wins. Remove the inline size (`style.removeProperty`) or build the span around `iconSvg()`.
- `textContent` on a span that holds an `icon()` wipes the glyph: put the text in its own child span.

**Animations**
- A tone-scoped rule (`.x[data-tone="running"] .pill.is-cur { animation: halo }`, specificity 0,4,0) outranks a
  `.pill.is-cur.in-l { animation: glide }` (0,3,0): the glide never plays. Give the glide rules the same prefix.
- `Animation.finish()` throws `InvalidStateError` on an infinite animation. The house `getAnimations().forEach(a =>
  a.finish())` breaks on a page with a pulse. Filter by `animationName`, then `pause()` and set `currentTime`.
- CDP `Emulation.setEmulatedMedia` replaces the WHOLE feature list: a theme call with only `prefers-color-scheme`
  clears `prefers-reduced-motion`. Send both in one call.
- A CSS animation class left on an element REPLAYS whenever an ancestor goes `display: none` and back, or the
  element is moved, however long ago it ran; one added while hidden plays on show. Transitions do not. Run 03 needed
  BOTH guards (each alone left a proof row red): drop the class at `animationend` (never earlier: a removal mid-run
  jumps the box to its end, no transition), AND make the first width after a 0-width observer answer a still paint
  (a hide cancels the animation, so no `animationend` ever comes). Every OTHER hide path needs the still show too:
  the painter's own `hidden` on a null line (observer released, no 0 answer), and reduced motion (no animation runs,
  so the class stays and PLAYS when reduce is turned off). jsdom has no `AnimationEvent`: dispatch
  `new win.Event('animationend', { bubbles: true })` with `Object.defineProperty(e, 'animationName', { value })`.
- Dropping one class re-matches the remaining animations by NAME and keeps their start time: a halo whose delay
  differs between the two rules (`.65s` in the glide's list, 0 in the plain one) jumps phase (3.00px/24% to
  5.30px/13% in one frame; cycle-2 major). Use one delay. Probe it with an in-page rAF sampler logging
  `getAnimations()` name, `currentTime`, `getTiming().delay`, plus animationstart/end/cancel events.
- Chrome's ResizeObserver answers `observe()` once even for a 0-wide (hidden) target, so a cached width resyncs to 0.
- A layout flag that changes the host's height (names on: 84 px; off: 52 + footer 26) plus classic scrollbars
  oscillates: at a width within 15 px above the flag's threshold and a scroller height within that difference, the
  observer flips the flag every ~270 ms forever. Force classic bars with `#sc{scrollbar-color:auto!important;
  scrollbar-width:auto!important}#sc::-webkit-scrollbar{width:15px}`.

**Icons**
- `sanitizeIcon` (`src/shared/graph/manifest.mjs`) passes `fill="url(http://…)"` / `stroke="url(…)"`; Chrome then
  fetches that URL (cross-origin too, `sec-fetch-mode: cors`) when the icon paints. The shell CSP sets no
  `img-src`/`default-src`. No script runs, but a sidecar icon is a beacon.

**Computed colours (for "every colour is a neutral grey" checks)**
- A `light-dark()` token or a hex reads `rgb(…)`. Any `color-mix(in srgb, …)` reads `color(srgb r g b / a)`, with
  0-1 floats, including inside `box-shadow` and `outline-color`. `transparent` reads `rgba(0, 0, 0, 0)`. Parse both
  forms. A mix with `transparent` keeps the base's channels.
- `[...getComputedStyle(el)]` lists inherited `--*` tokens: skip them. An exemption for an element (a family disc)
  must use `el.closest(…)`: its svg inherits the colour.

**Review sweep (run 03 cycle 1, 2026-11-30): what the plan's guard list missed**
- Pure-function tests (`layoutRunLine` `gone`, `compact`) do not pin the paint that uses them. Dropping `is-gone`
  from the name classes, or the `i === cur` that keeps the chip and strip on the bubble only, kept 29/29 green. Each
  output a pure helper feeds into a class needs a paint row of its own.
- A `k` that is sign-blind in the plan (`Math.abs`) needs a backward row asserting `--rl-d`. Lifecycle resets
  (`st.line = null`, `watched = null` in `release`, `still ||`) need a same-key-after-null row.

**Mutation-free repaints (jsdom, same as browsers)**
- An equal `className`, `setAttribute`, `dataset`, `title`, `textContent`, `innerHTML` or `hidden = true` write still
  queues a MutationObserver record. Only an equal single `style.x` write and `classList.toggle(c, force)` are free. A
  "second paint writes nothing" contract needs a per-value write cache.
