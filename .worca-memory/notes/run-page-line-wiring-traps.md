---
name: run-page-line-wiring-traps
description: Facts about wiring the one-line status bar (run-line.mjs) into the run pages that contradicted a twice-reviewed plan; read before hiding the old stage bar or ca
paths: ui/public/app.js, ui/public/run-line.mjs, ui/public/run-status-card.mjs, ui/public/runs/running-detail-bar.css
updated: 2026-11-30T15:36:03.280Z
author: Denislav Prinov
---

Checked at checkpoint `6c7c9e95d` (2026-11-30, refining run-page restyle run 04). Each fact contradicted a plan that
had already passed one refine cycle.

**"A v2 manifest has steps" is false.** An Auto run that is still choosing its workflow carries a v2 manifest with an
EMPTY graph (`{ version: 2, graph: { nodes: [], wires: [] }, auto: { status: 'deciding' } }`). `runProgress` draws a
stages bar for it, "Plan · choosing the workflow" (`src/shared/run-progress.mjs:164-172`), but `lineSteps` gives no
steps, so `paintRunLine` hides its host. A rule that hides the old stage bar on `stepper.version === 2` leaves every
Auto run with no progress until it adopts a workflow. Key any "old bar or new line" switch on the line itself
(`!line || !line.steps.length`), not on the manifest version. The fixture is at `test/run-line.test.mjs:312`.

**Line cache sequence.** `r._decorSeq` is bumped by state, question, resolution, sub-agent and finish. It is NOT
bumped when `rdLoadData` lands, when History rows load, or when a PR status lands. `histRun` objects have no
`_decorSeq` and no id. So `lineCache().get(id, seq, sig)` needs the ledger length, the graph key and `end` in `sig`,
and an id taken from `headFactsOf`'s `pipelineId`.

**Exec line.** `paintRunExecLine` puts `.rd-exec-line` right after `.run-status`, as a direct child of
`.rd-sheet-head` (`run-sandbox-note.mjs:46-48`). It never creates the line when the first segment is null. While a
run works, only the visible old bar keeps that head shown: the "Nothing at all for the head" CSS rule and the
`is-bare` toggle both ignore the exec line. Every jsdom app boot shows the line, because settings without `box` read
as `native` (`worca-box.mjs:10`).

**jsdom and the painter.**
- With width 0, `paintRunLine` computes its layout once per skeleton (`run-line.mjs:450`). Assert classes, counts and
  text only, never merging or heights.
- The app's jsdom has no `requestAnimationFrame`, so `is-still` drops after two 16 ms timers.
- Every pill has an `.rl-rn`. A round shows only while its `.rl-rc` is not hidden.

**`test/run-page-flag-off-golden.test.mjs`** compares flag-off and flag-on twins: live with live, saved with saved.
It never compares the live page with the saved page.
