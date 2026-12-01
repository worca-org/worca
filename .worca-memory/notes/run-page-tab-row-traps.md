---
name: run-page-tab-row-traps
description: Adding or changing a Details tab (RD_TABS / HD_TABS), its badge or its count on the run pages — facts that contradicted the run page restyle 11 request.
paths: ui/public/app.js, ui/public/runs/running-detail-tab.css, ui/public/tab-fold.mjs
updated: 2026-12-01T11:05:07.047Z
author: Denislav Prinov
---

Checked at `269e8c48b` (refining run page restyle 11, the Memory tab, 2026-12-01). The request had each of these as
"today's" behaviour, and each was wrong.

**A new Details tab key**
- It must join `RUN_PAGE_PARTS` and `RUN_PAGE_LABEL` (`src/core/ask/prompt.mjs:578`) and `RUN_PART_LABELS`
  (`src/shared/ask-where.mjs:33`).
  - `runPagePart` sends the open tab key with every chat message, and an unknown key is a 400.
  - `task` was still missing there at this commit.
- `test/ui-levels.test.mjs:83` counts `key: '…'` against `level: '…'` literals in the table body, up to the first
  `\n];`. `tools/parity/crawl-routes.mjs:43` also stops at the first `];`. So an entry holds one `key:` and one
  `level:` and no `];`.
- Every live `RD_TABS` entry has an `icon`. A new `ICONS` glyph goes before `briefcase`:
  `test/models-page-tabs.test.mjs:94` pins the last two keys.
- A saved-page builder is reachable in jsdom only through `window.__np` (`app.js:4468` block).
- Exact tab-list pins stay green only while `visible` needs real data. They live in ui-running-detail `:549`,
  ui-run-tabs-more `:130`, ui-history-detail `:493` and ui-folder-run-history.

**The tab engine (`initDetailTabs`, `ensureRdTabs`)**
- `ensureRdTabs` deletes `screen.dataset.wantTab` at the first build, whether it applied or not. The first build
  after a hello cannot see fields `makeRun` drops. So a deep link to a tab a later frame reveals is lost.
- A rebuild closes More and empties the bar and the sections, so the focus drops to `<body>` and the open tab's body
  is built again. Nothing restores the focus.
- A More pick calls `btn.click()`, which reaches the `.rd-tabs` click handler.
- Badges are drawn in two places: `initDetailTabs` (once) and `rdPaintTabBadges` (every frame, live only). After the
  rebuild that runs when `rdLoadData` lands, `rdPaintTabBadges` does not run, so a class set only there is lost.
- More's rows show a badge's text as `hint`, never its classes.
- The live `qa` badge is `() => null`. `questionCount(pq)` (`app.js:36326`) already counts questions, else a gate's
  issues, else 1.

**Badge colours**
- `.rd-tab.active .rd-tab-badge` (0,3,0, `running-detail-tab.css:20`) makes every open count blue, not neutral. It
  beats any `.rd-tab-badge.<x>` rule.
- `--amber-ink` on `--amber-bg` is 3.90:1 in light (`DARK_ONLY` in `test/ui-theme-tokens.test.mjs`). `verify:theme`
  Phase A audits a live run held at its clarify question, so amber text there must be `--amber-ink-strong`.
- The chat panel hid every tab badge at 420px and below (`chat-run-panel.css:84`) until run 11 removed that rule.

**Harness state frames**
- `getState()` deep-copies, so each frame is a snapshot.
- These syncs have no `state` frame after them before `done`:
  - the run-end sync in `_buildResults`;
  - the error-pause sync in `_completePaused`.
- `resume()` emits its first frames BEFORE `_mountMemory({ resume: true })`.
- A field set after an await can ride a sibling execution's frame half-updated. Set it synchronously right after
  the change.
