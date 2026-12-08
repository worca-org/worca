---
name: cdp-proofs-read-real-home
description: Debugging a tools/verify-*-cdp.mjs proof or a headless-Chrome walk: host settings leak, reds that are not yours, overlay backgrounds, designs on the Chat home
paths: tools/verify-*-cdp.mjs, test/verify-*-cdp.test.mjs, ui/public/design/**, ui/public/ask-panel.mjs
updated: 2026-12-08T08:49:55.555Z
author: Denislav Prinov
---

**Proofs read the real home.** The CDP proofs (`npm run verify:run-monitor`, `verify:theme`, ...) set only
`WORCA_HOME` to a temp dir before importing `ui/server.mjs`; `src/core/settings.mjs` reads `settings.json` from
`$HOME/.worca-cc` and never from `WORCA_HOME` (the leak of the team note [[tests-read-real-home-settings]], but in the
proofs, which no test helper covers). Seen 2026-12-01 (run page restyle 08, review cycle 3): the host's
`~/.worca-cc/settings.json` had `nightModeToggle: "on"` ("I'm away now"), so away mode answered the mock run's clarify
question at once (`Away mode answered clarify clarify-n_clarify-1 -> ...`) and the run went straight to `done`.
`verify:run-monitor` failed with `FAIL (fatal) the mock run never reached the clarify question`
(`verify-run-monitor-cdp.mjs:326`), on the final tree and on an older tree that had passed an hour earlier. It looks
like a regression; it is the host's switch, which can flip at any time.
- Run every proof from the worktree with a scratch user layer: `env -u ANTHROPIC_BASE_URL -u OPENAI_API_KEY -u
  FORCE_COLOR GIT_CONFIG_GLOBAL="$HOME/.gitconfig" HOME="$(mktemp -d "$TMPDIR/h.XXXXXX")" CDP_PORT=<free port> npm run
  verify:run-monitor`. Check first with `node -e "console.log(require(process.env.HOME+'/.worca-cc/settings.json')
  .nightModeToggle)"`. Pick `CDP_PORT` with `lsof -nP -iTCP:<port> -sTCP:LISTEN`: the defaults (9334-9336) are shared
  by every run on this Mac.

**Reds that are not the change's.**
- `verify:theme` `FAIL one button style` flagged `button.btn.btn-sm.toast-act` "See what to add" (rule `long-label`)
  in the `project-actions` state (run page restyle 13, 2026-12-01). That state registers a project (`POST
  /api/projects`, `verify-theme-cdp.mjs:765`); the server's async `readiness-added` frame raises a one-time toast
  (`readiness-chip.mjs:87`), and the audit catches it only when the frame lands before the sample. Re-run once before
  you blame the diff (it passed on the re-run, on the chain base and in the reviewer's own run).
- `verify:chat-layout` is red at `53ff942f8` (2026-12-06, group row review), whatever the diff: `FAIL a chat following
  one working and one finished run: the finished mock run ended`, even with a scratch HOME and on a `git archive
  53ff942f8` copy (with `node_modules` linked). Attribute it to the base, not to a change that touches only the Runs
  list.
- `verify:design-stage` `FAIL overlay within one frame while scrolling` (`worst 33.5 ms = 2.01 frames`, at scale 1
  only) is a timing flake: on 2026-12-08 (designs in the chat home, p3t1) the next run of the same tree passed all 25
  checks, at load ~1.7. Re-run it once before you read it as a stage regression.

**A proof that mounts rows on an overlay must use the pane's real background.** `verify-group-row-cdp.mjs` painted the
list on `var(--bg)` while `.runs-list-pane` is `--panel`: any slot that hides a line by painting `--panel` then looks
wrong in the shots and right in the checks, and it hid the real defect (the slot shows white on tinted rows: `.is-needs`
amber, selected fills). Sample such slots on every row fill.

**Designs in headless Chrome.** The design start page is gone (designs in the chat home, 2026-12-08): `#design`,
`#chat/new/design` and `#chat/new/design/all` all end on `#chat` with the Design tab in front, and `#design` and
`/all` also open Your designs (`.chat-feat-designs`, tiles `a.dz-tile`, under `.chat-page > .chat-convo > .chat-home`).
`.dz-start-in-chat` and `[data-view="design"]` no longer exist. The open state is stored in `localStorage`
`worca-cc.chat.designsOpen`: clear it before a check that needs the list closed. The older walk (2026-11-26) found:
- "The heading does not move" needs a layout position: `click()`/`fill()` scroll their target into view and Show
  fewer calls `scrollIntoView`, so a viewport `getBoundingClientRect().top` jumps (190 -> -162) with no layout change.
  Measure `rect.top + window.scrollY + sum(ancestor.scrollTop)` (190 px at 1440, 1024, 390 and 290 wide).
- The composer's model pill is Advanced only (`[data-ask-model-btn]`, `data-min-level="advanced"`): at the default
  level `click()` waits 30 s. `POST /api/settings {uiLevel:'advanced'}` before the page loads. The gear's popup
  (`.dz-set-pop`) opens upward and never covers the tiles; the model and project menus (`.ask-pop`) open downward over
  the kind buttons and tiles.
- Seeding: set HOME/USERPROFILE/WORCA_HOME (+ `WORCA_TEST_ALLOW_HOME_FALLBACK=1`) in the script's own `process.env`,
  `import()` `src/core/design/store.mjs` and call `createDesign({kind, title})` before spawning `ui/server.mjs`
  (`WORCA_FLAGS=design WORCA_MOCK=1`, a free port from `net.createServer().listen(0)`), as
  `tools/verify-design-stage-cdp.mjs:248-260` does. Launch Chrome with the REAL HOME in its env, or it gets the temp
  one. For an "as before this branch" comparison, `git -C <worktree> archive <checkpoint> | tar -x -C <scratch>/base`
  with `node_modules` symlinked serves the checkpoint UI fine (`preflightDeps` passes: same package.json).
