---
name: browser-only-painter-traps
description: Traps in a ui/public DOM painter and its CDP proof that jsdom tests cannot see (text measuring, icon() sizes, animation rank, computed colour forms, mutation-fr
paths: ui/public/**/*.mjs, ui/public/**/*.css, tools/verify-*-cdp.mjs, test/verify-*-cdp.test.mjs
updated: 2026-11-30T13:39:18.670Z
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

**Proving the proof (implementing run 03, 2026-11-30)**
- `npm run verify:run-line` takes ~32 s. A mutant of a browser-only fact must turn it red. Proved: names as inline
  spans, the check keeping its inline size, off pills given `pointer-events: auto`.
- Equivalent mutants, so do not chase them:
  - a pill's own `pointer-events: none`, because it inherits that from `.rl-box`;
  - the base glide rule's `.rl[data-tone]` prefix, because the explicit `running` variant still wins. The jsdom
    stylesheet test pins that prefix.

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

**Computed colours (for "every colour is a neutral grey" checks)**
- A `light-dark()` token or a hex reads `rgb(…)`. Any `color-mix(in srgb, …)` reads `color(srgb r g b / a)`, with
  0-1 floats, including inside `box-shadow` and `outline-color`. `transparent` reads `rgba(0, 0, 0, 0)`. Parse both
  forms. A mix with `transparent` keeps the base's channels.
- `[...getComputedStyle(el)]` lists inherited `--*` tokens: skip them. An exemption for an element (a family disc)
  must use `el.closest(…)`: its svg inherits the colour.

**Mutation-free repaints (jsdom, same as browsers)**
- An equal `className`, `setAttribute`, `dataset`, `title`, `textContent`, `innerHTML` or `hidden = true` write still
  queues a MutationObserver record. Only an equal single `style.x` write and `classList.toggle(c, force)` are free. A
  "second paint writes nothing" contract needs a per-value write cache.
