---
name: run-page-line-wiring-traps
description: Facts about wiring the one-line status bar (run-line.mjs) into the run pages that contradicted a twice-reviewed plan; read before hiding the old stage bar or ca
paths: ui/public/app.js, ui/public/run-line.mjs, ui/public/run-status-card.mjs, ui/public/runs/running-detail-bar.css
updated: 2026-11-30T21:07:10.180Z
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

**Legacy runs keep the old bar's focus stop.** At the checkpoint `paintRdStatus` gave the live page's
`.run-status-bar` `tabindex=0` and `aria-label="Run progress"`; `.run-prog:focus-within > .run-prog-detail` opens
its hover breakdown from the keyboard. A line with no steps keeps that bar shown (R1), so dropping those lines for
every run leaves a legacy page with no "Run progress" element and a mouse-only breakdown. Run 04's fix cycle put it
back in `paintRdStatus` after `paintRdHead` (live page only, as before): the stop while the bar shows, removed once the
line hides it. The saved page never had it.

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

**Found implementing run 04 (2026-11-30): pins that only one input can give**
- **A v1 manifest has no stage either.** `runProgress` reads graph nodes of a `version: 2` manifest only, so a v1 run is
  in nodes mode with no label: a paused v1 run's state line reads "Paused", never "Paused · <stage>". The plan said
  otherwise. To prove a legacy line gets no `where`, use a stages-mode legacy line: an Auto run still deciding, sent
  `status: 'paused'`, reads "Paused · Plan" (running, it reads "Starting", which no `where` can change).
- **Paint order is visible only on the first, synchronous paint.** In the app's jsdom, `helloRun` + a `state` frame +
  `app.go('running/<id>')` paints the page synchronously. Assert right after `go()`. After `settle()`, later paints have
  already repaired a wrong order (`paintRunExecLine` after `paintRdHead`), and the mutant stays green.
- **`_decorSeq` needs a frame that changes nothing else.** The model line carries the task count ("task 3 of 8"), so
  a `progressFacts` change already misses on `f.m.line`. Use a resumed run whose `wireDeliveries` come alone: at
  `x:n_implementer:3` of the run-line fixture, the round chip goes from "3" to "3 · last".
- **`is-bare`'s `has-exec` clause is NOT an equivalent mutant** (review lane, 2026-11-30; the implementer called it
  one). `paintRunStatus` gets the head-MERGED model: a `kept` head (work retained after a failed commit, on a done or
  stopped run) and `not-merged-back` put AMBER `state: 'needs-you'` into it, and `BAR_STATES` holds `needs-you`, so
  the old bar shows on a FINISHED run whose head has buttons (Discard / Apply to branch) that move into the route.
  Without the clause `is-bare` hides the head and its exec line. Repro: live screen, `{ ...moment(7), status: 'done',
  branch: { feature, worktreeDir, commitFailed: { code } } }`; the mutant stayed green on all 7 changed test files.
- **`runLineFor`'s sig parts (review mutation lane, 2026-11-30).** The 7 changed test files left all 9 parts green one
  at a time. Each part is redundant on the usual paths, but these inputs kill it alone (all were red on the mutant and
  green unmutated):
  - `run.status` (this note used to call it equivalent): the saved page, a hello'd `paused` run with no rows (the model
    reads it), the saved state cut at `x:n_implementer:1:p1t3` paused, then a `pipelines-changed` row with
    `status: 'done'`. The unreached step must read `· not run`; the mutant keeps `· not started`.
  - `last.status`: open saved page P, hop to ANOTHER pid's saved page (a hop to `#runs` and back does not refetch the
    detail), then reopen P with the same rows and the last slice `done`. The `histRun` seq is 0, so the module cache
    returns the first load's line.
  - `graph.key`: a live ended run hello'd with `stepper: null`, whose held `/api/runs/:pid` state has the stepper and
    `steps: []`. After the release the slot must show 4 dots.
  - paintHdHead's tab-run branch: a hello'd run with a `state` frame carrying `progressFacts`, and an older saved state
    without them. Expect 8 cells.
- **A later frame's stepper replaces the run's only when its `steps` CELLS differ** (`manifestSig`, app.js ~:2758,
  over `stepper.steps` node ids; no `steps` array reads as the empty manifest). The run-line fixture's stepper
  (`pipeline().stepper`) is `{ version, graph }` only, and so is a hand-made Auto-deciding stepper: a frame sending one
  after the other leaves the FIRST stepper on the run, the line stays hidden, and nothing errors. Real manifests carry
  bookend cells. Give the earlier hand-made stepper `steps: [{ kind: 'preflight', nodes: [{ id: 'preflight' }] },
  { kind: 'done', nodes: [{ id: 'done' }] }]` (as `DECIDING` in `test/ui-running-auto.test.mjs:37`).
- **Equivalent mutants, so do not chase them:** `f.m.state`, `prNeeds`, `f.m.line`, `end`, `rows.length` and
  `last.executionId`, each alone. Anything that differs only in `headline`, or in `say` under the same `sayKey`, never
  reaches the DOM: the painter does not read `headline`, and it writes `.rl-say` only when `sayKey` changes, and never
  on a skeleton's first paint. Content mutants in `lineEndOf` do show up in `.rl-say` after a tone change. Example:
  `line: ''` gives "Finished. All 4 steps passed" in place of "Ready to ship. ..." when a live `moment(3)` run gets
  `moment(7)`.
- **A stepless line's headline is "Starting" for the whole run** (`run-line.mjs:356`, `!S` while running; checked at
  `e7cafe732`). Anything that shows `line.headline` must fall back to `f.m.word` under paintRunHead's `legacy`.
- **Progress numerals in tests** (`run-overview.mjs`): `numeralParts` drops spaces, so a `.rov-num-v` `textContent` reads
  "58m13s"; read `dataset.text`: on the `dd` for Time and Cost, but on its `a.rov-num-link` for an item with an href
  (Changes; `paintRovNums` :134), where the `dd`'s is undefined. The `duration` canon rule of `test/run-page-flag-off-golden.test.mjs` cannot see
  digits split into `span.rov-num-n`, so a live twin's Time flakes when a minute turns between the two boots.
