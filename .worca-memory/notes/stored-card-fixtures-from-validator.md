---
name: stored-card-fixtures-from-validator
description: Building chat run-proposal card fixtures from the real createProposalValidator and rendering them in the makePanel rig; the deps that work and four assertions t
paths: test/ui-run-proposal-stored-*.test.mjs, test/helpers/ask-card-rig.mjs, src/core/ask/proposal.mjs
updated: 2026-12-01T12:32:15.899Z
author: Denislav Prinov
---

Probed 2026-12-01 at 1dfb59394 (all 16 slice-2 fixtures validated AND rendered through a copy of `openFromSnapshot`).

**Deps that validate every variant with no disk, git or probe** (`createProposalValidator({...})`):
`listProjects`, `readWorkspace` (`{id,name,projectPaths,projectKeys}`), `pathExists`, `isGitRepo`, `memberWorkMode`,
`assertRunnableWorkflow` (rig `WF_DEFAULT_TPL`; `{id:'wf_shape',name:'Shaper'}` is enough), `listModels` (async, NOT
"models"), `resolveEngine`, `listTaskSources` (rows need `type:'plugin'`, `plugin`, `sourceId`, `displayName`,
`inputs:[]`, `multiProfile:false`), `afterRef`. Also inject `claudeAuth: async () => 'signed-in'` and
`policyFields: () => ({})`, or they read the host (env `WORCA_ASK_CLAUDE_AUTH`, the policy cache).
- `afterRef` must be SYNC: `resolveScheduleSpec` calls `afterRef(after)` without await.
- No git is needed: `resolveSourceRef`/`sourceBranchNeeds` default to null in the factory (only the module singleton
  binds them), so `sourceBranch: 'main'` is checked syntactically only.
- Always pass `featureBranch`, or a derived one reads the real `smartRunNaming` flag.

**Started and failed (with `runId`) blocks are the CHAT run card in the real app** ([[started-proposal-run-card-hosts]]):
asserting the rig's `.ask-rc` fallback was a round-2 fit major (2026-12-01). Before `openStored`/`openFromSnapshot`:
`_resetChatExtensions()` (`ui/public/chat/extensions.mjs`) + `registerChatRunCard({ runStore, tickMs: 0 })` with an
empty store (`get`/`byPipeline` → null, `subscribe` → no-op), `_resetChatExtensions()` in `afterEach`. Keep the
snapshot's `runLinks: []`: a link with a pipeline id hydrates and wipes `Run failed: {error}`. Then `.chat-rc`, head
`.ask-rc-head.is-proposal`, word `Starting` (no run snapshot), `a.ask-rc-open[data-ask-card-view-run]`.

**Assertions that read wrong:**
- "nodes with warnings": a catalog without a premium model gives NO `warnings` key. Add `claude-fable-5-1`
  (`engine:'claude', harnesses:['claude']`) and pick it (or inject `policyFields` with `models.allowed`).
- A once time shows as `formatInstant(ms, browserTimeZone(), { weekday: false })` (`ask-panel.mjs` `localShortWhen`),
  the HOST zone; the validator's `timeZone:'UTC'` and `card.schedule.when` are not what the card shows.
- A series line reads `Weekdays 02:00` only when the block's `sentence === card.schedule.sentence`
  (`run-proposal-view.mjs` `scheduledWhen`); any other sentence is shown raw. An after line reads the BLOCK's
  `after.title`, not the card's schedule.
- `sameAsSource` reads `Commits to main` only with `sourceBranch:'main'`; without it, "the checked-out branch". The
  branch element's textContent holds the words twice (tip copy): match with includes.
- A `shape` card needs no `wf_shape` in the rig's `/api/workflows`: the select is fixed to the card's workflow
  (`applyOptions`), and the primary is `[data-ask-card-start]` labelled `Start planning`.
