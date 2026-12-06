---
name: cdp-proofs-read-real-home
description: Read when a tools/verify-*-cdp.mjs proof fails before any page loads (e.g. "the mock run never reached the clarify question") on this Mac.
paths: tools/verify-run-monitor-cdp.mjs, tools/verify-*-cdp.mjs
updated: 2026-12-06T19:04:30.812Z
author: Denislav Prinov
---

The CDP proofs (`npm run verify:run-monitor`, `verify:theme`, …) set only `WORCA_HOME` to a temp dir before importing
`ui/server.mjs`. `src/core/settings.mjs` reads `settings.json` from `$HOME/.worca-cc` and never from `WORCA_HOME` (the
same leak as the team note [[tests-read-real-home-settings]], but in the proofs, which no test helper covers).

Seen 2026-12-01 (run page restyle 08, review cycle 3). The host's `~/.worca-cc/settings.json` had
`nightModeToggle: "on"`, meaning the user's "I'm away now" switch. Away mode then answered the mock run's clarify
question at once (run event `Away mode answered clarify clarify-n_clarify-1 → …`), and the run went straight to `done`.
`verify:run-monitor` failed with `FAIL (fatal) the mock run never reached the clarify question`
(`verify-run-monitor-cdp.mjs:326`), on the final tree and on an older tree that had passed an hour earlier. It looks
like a regression, but it is the host's switch, and it can flip at any time.

What works: run every proof with a scratch user layer, from the worktree:
`env -u ANTHROPIC_BASE_URL -u OPENAI_API_KEY -u FORCE_COLOR GIT_CONFIG_GLOBAL="$HOME/.gitconfig" HOME="$(mktemp -d "$TMPDIR/h.XXXXXX")" CDP_PORT=<free port> npm run verify:run-monitor`.
Check first with `node -e "console.log(require(process.env.HOME+'/.worca-cc/settings.json').nightModeToggle)"`.
Pick the `CDP_PORT` with `lsof -nP -iTCP:<port> -sTCP:LISTEN`, because the defaults (9334-9336) are shared by every
run on this Mac.

**`verify:theme` can fail on a toast that is not the change's.** Seen in run page restyle 13 (2026-12-01): `FAIL one
button style` flagged `button.btn.btn-sm.toast-act` "See what to add" (rule `long-label`) in the `project-actions`
state.
- Cause: that state registers a project (`POST /api/projects`, `verify-theme-cdp.mjs:765`). The server's async
  `readiness-added` frame then raises a one-time toast (`readiness-chip.mjs:87`). The audit catches the toast only
  when the frame lands before the sample.
- Re-run once before you blame the diff. It passed on the re-run, on the chain base, and in the reviewer's own run.

**`verify:chat-layout` is red at `53ff942f8` (2026-12-06, group row review), whatever the diff.** It fails with
`FAIL a chat following one working and one finished run: the finished mock run ended`, even with a scratch HOME. The
same check failed on a `git archive 53ff942f8` copy (with `node_modules` linked). Attribute it to the base, not to a
change that touches only the Runs list.

**A proof that mounts rows on an overlay must use the pane's real background.** `verify-group-row-cdp.mjs` painted
the list on `var(--bg)`, while `.runs-list-pane` is `--panel`. Any slot that hides a line by painting `--panel` then
looks wrong in the shots and right in the checks. It also hid the real defect: the slot shows white on tinted rows
(`.is-needs` amber, selected fills). Sample such slots on every row fill.
