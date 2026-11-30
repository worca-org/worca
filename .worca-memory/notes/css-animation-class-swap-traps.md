---
name: css-animation-class-swap-traps
description: Read before adding or removing a class that changes an element's `animation` list (glides, halos, pulses) in ui/public CSS or a painter.
paths: ui/public/**/*.css, ui/public/run-line.mjs
updated: 2026-11-30T14:42:06.534Z
author: Denislav Prinov
---

jsdom runs no animations, so none of these shows up in a unit test. Each one cost a review cycle on run-page restyle
03/13 (2026-11-30, `ui/public/run-line.mjs` + `runs/run-line.css`). Each was confirmed in Chrome with an in-page
`requestAnimationFrame` sampler.

- **A class swap keeps an animation of the same name running, with the NEW rule's timing.** Chrome matches the old and
  new `animation` lists by name and keeps the start time. When `in-l` came off a pill, the rule went from
  `…, rl-halo 2s ease-in-out .65s infinite` to `rl-halo 2s ease-in-out infinite`, and the halo's phase jumped by .65 s
  in one frame (a 2.3 px pop in the ring). Give a shared animation the same duration, delay and easing in every rule
  that can list it, and pin that equality in the stylesheet test (`test/ui-run-line.test.mjs`, "the stylesheet").
- **An animation class that outlives its animation replays.** A CSS animation starts over when an ancestor goes from
  `display:none` back to shown, and when its host is moved. Drop a one-shot class on that element's own
  `animationend`, filtered by `animationName`. Never drop it earlier: removing it mid-glide jumps to the end.
- **`hidden`, a removal or reduced motion cancels without `animationend`.** Every path that hides the host itself
  must reset the same state an observed 0 width resets. Reduced motion runs no animation, so no end event fires either.
- **A proof that only asks `getAnimations()` for the name** (`playState 'running'`) passes during the delay phase and
  across a phase jump. To catch a pop, sample the computed value (`box-shadow`, `transform`) every frame around the
  class change and bound the step.
