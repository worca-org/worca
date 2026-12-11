---
name: run-page-tool-panel-cdp
description: Opening the tool panel from a live run page in a CDP proof (selectors, the "run is starting" wait, the hidden bar).
paths: tools/verify-*-cdp.mjs
updated: 2026-12-11T19:01:51.894Z
author: Denislav Prinov
---

Found adding a live run page row to `tools/verify-tool-panel-head-cdp.mjs` (2026-12-11). Each cost a proof run.

- **`#run-detail .rd-bar .tool-icons` matches nothing.** Beside the Runs list the run bar's end (`.rd-bar-end`) is
  moved into the run's header, out of `.rd-bar`. Select the icons as `#run-detail .rd-bar-end > .tool-icons
  .tool-icon[data-tool-kind="<kind>"]`. A `querySelector('#run-detail .tool-icon[...]')` finds them, which hides the
  mistake.
- **`.rd-bar` itself is `display:none` at 1440 with the panel closed** (`runs/run-card.css:26`: only the slide layout
  shows it). Opening the panel squeezes the runs area to ~756px, the shell goes `data-layout="slide"` and the bar
  shows (it then ends at y=101). Measure `.rd-bar` only AFTER the panel is open; check `getClientRects().length`.
- **The icons are disabled until the run has a pipeline id** (title "This run is starting. Its tools open in a
  moment.", `tool-tabs.mjs` `BLOCKED.pending`). A mock `POST /api/run` answers `runId` at once: poll
  `GET /api/runs?projectDir=` until the `live` entry's `id !== runId` (as `verify-chat-layout-cdp.mjs` does), then
  load `#running/<runId>`. A closed panel re-reads the page context only when it opens or the page moves.
- `wf_default` mock runs park at their Clarify questions, so the page stays a live run page for the whole check.
