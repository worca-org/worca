---
name: run-page-needs-row-wiring
description: Traps wiring the run page's "row that needs you" (run-needs.mjs / paintRovNeed) into app.js, and facts about the old banners it replaces; read before planning,
paths: ui/public/app.js, ui/public/run-overview.mjs, ui/public/run-needs.mjs, ui/public/run-head.mjs, test/ui-run-overview-page.test.mjs
updated: 2026-12-01T01:33:36.683Z
author: Denislav Prinov
---

Checked at checkpoint `557c98e8a` (refining run page restyle 07, 2026-12-01). Each item below contradicted the run's
plan, which had already passed planning.

**Painter contract (`paintRovNeed`, run-overview.mjs)**
- A link or chev action with an href (`a.href` or `h.hrefOf`) becomes an `<a>` with NO listener, so `h.onAct` never
  runs. An action that must intercept its click (`fix-run` → `onFixRun`) needs a delegated listener on the row host.
- For a `custom` need it writes no text and calls `h.custom` on EVERY paint. A custom that adds buttons must remove
  its old ones first.
- Hiding the row keeps its children: a `[data-limit-repaint]` left inside keeps `ensureLimitTick` running.

**Removing the old banner hosts**
- `paintRdBanners` begins `if (!.rd-banners) return;`, BEFORE `paintRdWorktreeNotice`. That call sets
  `screen._headKept` (live kept work), repaints the head and paints the Actions row, so removing the node silently
  kills all three.
- `paintHdBanners` also stamps `screen.dataset.pauseReason`/`pauseDetail` (read by `hdPauseOf`, `hdLimitPauseOf`,
  `hdResumeReason`) and returns `{retained, checkout}` (read by `setupHdActions`, `hdSetArchiveGate`).
- `.rd-ov-state` live is built in JS (`buildRdOverview`) inside the nav's `.hd-ov` wrap, not in runs.html. Without it,
  the wrap holds only the hidden `.rd-run-agents`, so the nav rule's `> .hd-ov:not(:empty)` keeps an empty nav shown.

**Facts the saved page does not have**
- `data.state.lastAction` never says who stopped a run: the harness saves `lastAction` only when its kind is `pause`.
- A saved state has no `pendingQuestion`; only the tab's live run (`hdLiveRun`) does.
- History rows never carry `watch`, so the head's watch-stopped branch was dead until a page model took the watch
  from `prStatusCache`. Do it page-only: `rdModelRun` and `histRun` feed the Runs list.
- The detail payload already carries `data.awayAnswers`; `loadHdAwayAnswers` needs `.rd-away-note` to exist.

**Repaint paths (for tests)**
- A level change already repaints both heads: `onLevelChange(() => repaintOpenRunGroupLine())`. Tests must dispatch
  `worca:level`; setting `dataset.level` alone does nothing.
- The 20 s PR status poll runs only while checks are `pending`, and never in jsdom (it needs `offsetParent`). Force a
  head repaint with a `pipelines-changed` or `pr-watch-changed` frame instead.
- On the saved page, frames reach `paintHdLive` only, not `paintHdHead`.

**Found in refine cycle 2 (same checkpoint), each missed by the cycle-1 plan**
- The head paints 2-3 times per non-`log` frame of ANY run, and the saved `paintHdLive` runs on every such frame.
  Anything in the facts that fetches (`featureHomeFor`) needs an in-flight mark. A full `paintHdHead` per frame grows
  `syncChipsWaiters` (`headFactsOf`), so repaint only the row there.
- `paintLimitNotice` rebuilds `.limit-resume` / `.limit-cancel` on every call. A `custom` need that calls it on every
  paint breaks "never replace a mid-request button" unless it skips on an unchanged signature.
- `refreshRdPrStatus` DELETES the cache entry before it re-reads. Head paints meanwhile see no watch, so PR cases drop
  and the row rebuilds, wiping an open field.
  - The watch is not the only casualty (review lane, 2026-12-01, probed). `f.base` falls back to the run's source
    branch, so case 11's "conflicts with <base>" changes and the row rebuilds: a mid-request Fix conflicts became a
    fresh enabled button, and a second click sent a second `POST /api/pr/resolve`. The page model (C13 `withPrWatch`)
    loses the watch too.
  - It then STICKS: when the re-read answers the same values, `renderPrHost`'s `dataset.sig` check skips
    `feed._prRender`, so whatever the window's head paint computed stays until the next full head paint.
  - Repro: saved page, PR base ≠ `ROW.sourceBranch` (the fixture's `checksArm` answers base `main`, ROW has
    `feat/log-ux`), hold the checks read, send `pr-watch-changed`, then `pipelines-changed` (a full head paint),
    then release.
  - Any head rule that reads `f.prStatus` directly disagrees with a row that falls back to `screen._needWatch`.
    `withBranchActs`' `base-terminal` rule (`canResolvePr(f.prStatus && f.prStatus.watch)`) put Fix in terminal in
    the head while the row's `Fix conflicts ▾` still held it (probed 2026-12-01: saved, Expert, PR conflicting, a
    base-check conflict, watch idle; same repro), and it stuck after the release. Feed both from one watch.
- `runStepLabel(r).name` is `Running` on a paused run; `rdStateCopy`'s step is meaningful only for `model_confirm`
  (`modelConfirm.nodeId`).
- `paintRunHead`'s `screen` is the GLANCE; `.hd-resume`, the pause stamps and `_headKept` are on the `.hd` / `.rd`.
- `resumeRunFromCard` ignores a run that is not `paused`, while run-needs' "parked" also covers `pausing` and
  `interrupted`.
- `BAR_STATES` has no `failed`: `is-bare`'s `has-exec` clause is pinnable on a `not-merged-back` head, not a failed one.

**Other traps**
- `openChat({threadId})` drops any id that fails `CHAT_THREAD_RE` (`/^ask_[0-9a-f]{8}$/`), so a fixture id `t1`
  silently opens nothing.
- `tools/button-audit.mjs` `auditStray`'s allow list lacks `.link-btn`; use `auditButtons` on a row with
  `button.link-btn.rov-link`.
