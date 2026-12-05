---
name: mock-proposal-card-variants
description: Which Chat run proposal card variants WORCA_MOCK=1 can produce, with the exact message words; read before planning or walking a live proposal-card check
updated: 2026-12-05T15:06:19.485Z
author: Denislav Prinov
---

The mock assistant (`mockAsk`, `src/core/engines/mock.mjs`) chooses its branch from words in the message. Checked at `b7b5be31d` (2026-11-30).

- **Schedule needs the word "schedul"** (`:264`). "propose a run … every weekday" goes to the PLAIN run branch and makes an unscheduled card. Use "schedule a run to … every weekday" (gives `every: 'weekdays 02:00'`); without "every" it gives `when: '+2m'`.
- **Other variants it can produce:**
  - Tracker issue: a key plus issue, ticket, bug or task ("fix bug PROJ-123"). The card gets a `source` and no brief.
  - Auto workflow: the word "auto" (`wf_auto`).
  - Workspace card: send it from a workspace chat (`mockAskCard`, `ui/server.mjs`).
  - Branch picker: NOT by default any more. Since dev #1820 (merged into the Shaper Rebuild branch 2026-12-05)
    `chat.sourceBranch` defaults to `current` ("Auto (HEAD)"): a card with no branch shows the checked-out branch and
    no picker. For the picker, `PATCH /api/projects/<key>/settings {"chat.sourceBranch":"require"}` ("Chat asks me").
    A stored `ask` reads as `require`; WRITING `ask` is refused with 400. `fixed` plus `chat.sourceBranchFixed` shows
    "Fixed branch: <name>" (`fixedBranchLabel`), and Start sends no branch (the server fills it in).
- **The markers below are NOT on `dev` or the Shaper Rebuild line** (checked at `ce0b75990`, 2026-12-05, chat-flow
  refine): `git grep MOCK_MODELS -- src ui tools test` is empty, and `git log --all -S MOCK_MODELS` finds only
  `1dfb59394` (the compact-cards run branch). On such a branch `mockAsk` knows `MOCK_SLOW` only, and has no
  `propose_run_sequence` branch at all. Grep before a plan's test relies on a marker; a plan that needs one adds it
  (matched in `userText`, see "Adding mock markers").
- **Message markers (compact proposal cards, 2026-12-01):** words in the person's message add fields to the proposal,
  each re-validated by the real `validateProposal`:
  - `MOCK_MODELS`: `nodes.n_plan` = Fable 5.1, which gives the premium warning;
  - `MOCK_LARGE`: `assess` large with 3 open decisions, so the card gets a `nudge`;
  - `MOCK_CODEX`: engine codex, in its own message (never with `MOCK_MODELS`: a Claude pick on Codex refuses all);
  - `MOCK_NO_PR`: `pr.open` none;
  - `MOCK_TAGS`: `kind:spike, team:web` (bare `spike` refuses the whole proposal: tags are strict `key:value`);
  - `MOCK_PRESET:rp_…` and `MOCK_FILES:att_…,att_…`: the preset and the files must exist; send the files in an
    EARLIER message of the same chat, wait for its `ask-done`, then read their ids from the thread snapshot.
- **Still not producible:** non-default `execEnv` or guardrails, an unknown workflow (refused, not shown as a card), a
  proposal marked as a revision of an earlier one (slice 3 adds that branch).
- **`npm run verify:chat-layout`** (CI `cdp` job) is the real-browser check of the card. It seeds the cards with
  `validateProposal` in its own process, which must `await gitState()` (`src/core/git-available.mjs`) first. Before
  that probe git reads as off there: every named branch fails with `sourceBranch "main" exists neither locally nor on
  origin`.
  - Its compact section measures at 1280 and 390 px on the Chat page and in the real 360 px side column. For the side
    column it navigates to `#runs` after setting `localStorage` `worca-cc.askSide.open` = `1`,
    `worca-cc.askSide.width` = `360` and `worca-cc.ask.thread`.
  - A card proposed with no `sourceBranch` shows the picker only because the proof PATCHes its project to `require`
    before the proposal section, and back to `require` after its checked-out (`current`) check. Resetting to `null`
    there would give the default `current`, and the next width's `.rpc-pick-branch` wait would time out.

**Adding mock markers.** In the chat arm the mock reads markers only from the SYSTEM prompt
(`mock.mjs:567-568` `parseMarkers('', systemPrompt)`).
- `src/core/ask/spawn.mjs` builds that prompt from the server's `mockAskCard`, so a `MOCK_X` line in a chat message
  is never parsed there.
- New message words must be matched in `userText` inside `mockAsk`, as `MOCK_SLOW` is, or the change spills into
  `src/core/ask` and `ui/server.mjs`.
- `validateProposal` accepts `nodes`, `assess` (the card shows it as `nudge`), `engine`, `pr`, `tags` (strict
  `key:value`), `presetId` (the preset must exist for the target) and `attachmentIds`. It silently drops ids that
  are not in the thread's attachment ledger.
- `nodes` naming a Claude model plus `engine: 'codex'` rejects the whole proposal (`checkNodes` runs
  `checkRunOverlay` on the proposal's engine).
