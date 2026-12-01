---
name: run-page-needs-row-wiring
description: Traps wiring the run page's "row that needs you" (run-needs.mjs / paintRovNeed) into app.js, and facts about the old banners it replaces; read before planning,
paths: ui/public/app.js, ui/public/run-overview.mjs, ui/public/run-needs.mjs, ui/public/run-head.mjs, test/ui-run-overview-page.test.mjs
updated: 2026-12-01T05:51:58.074Z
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
- **`data.state.status` goes stale; the head does not.** The History route shows a LIVE pipeline on the saved page.
  The head reads the tab's run, else the History row (`hdModelRun`, `hdShownStatus`). A saved card fed from
  `data.state` alone kept "Now · 1 agent" and hid Result after the head said "Failed" or "Ready to ship" (run 08
  review, M3). Since its fix cycle: `paintHdCards` reads `hdPipelineRun(record)` when it has rows (else the saved
  steps), the status through `hdShownStatus(tabRun, record.status || st.status)` and the question from `hdLiveRun`;
  `refreshHdFromRow` re-reads the detail when ANY non-terminal load meets a terminal row (was: parked loads only), so
  Result gets its results. Any new saved-page card must read the same way. Only whole glance paints
  (`pipelines-changed` → `refreshHdFromRow` → `paintHdGlance`) repaint the cards; tests send hello + `state`, then
  `pipelines-changed`. Pins: the page file's "saved, a run in this tab: Now and Result follow the run the head reads…".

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
- **Never drop a shared cache entry to force a re-read; mark it stale.** At the checkpoint `refreshRdPrStatus`
  DELETED the PR status before it read again, so every head paint in that window read "no status": the row lost its PR
  cases, `f.base` fell back to the source branch (case 11's words changed, the row was rebuilt under a mid-request
  Fix conflicts, a second `POST /api/pr/resolve`), `withBranchActs` put Fix in terminal back in the head, and
  `withPrWatch` lost the watch. The plan's screen-local fallback for the watch alone (`screen._needWatch`) left the
  others wrong: review cycle 1's blocking finding. Since cycle 2 it keeps `{ ...last, at: 0 }`, so all readers show one
  status and each re-asks. Pin: `ui-run-overview-page` "while a PR status re-read is out…" (saved, Expert, PR base
  `main` ≠ `ROW.sourceBranch` `feat/log-ux`, a base-check conflict, hold the checks read, `pr-watch-changed`, then
  `pipelines-changed`, then release); deleting again turns it and the half-typed-words row red. Keeping it without
  `at: 0` turns `ui-history-workspace-pr` "rereads only the named member" red.
  The stale mark covers only the window. The ANSWER can still drop facts:
  - gh unreadable gives a 200 with no `base` (`pull-requests.mjs:276`), and a 500 gives the `failed` mark.
    `loadRdPrStatus` writes both over the last answer. `ensurePrStatus` keeps the last facts instead.
  - `renderPrHost`'s sig is `[checks, status, watch, resolveError]` (no `base`, no `mergeable`). So "an equal answer
    has nothing to correct" holds only for those four fields.
  Review cycle 2 graded this minor: the server refuses a second resolve with 409 `BUSY`.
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
