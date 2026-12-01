---
name: cdp-proofs-read-real-home
description: Read when a tools/verify-*-cdp.mjs proof fails before any page loads (e.g. "the mock run never reached the clarify question") on this Mac.
paths: tools/verify-run-monitor-cdp.mjs, tools/verify-*-cdp.mjs
updated: 2026-12-01T06:31:09.886Z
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
