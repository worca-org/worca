---
name: mock-proposal-card-variants
description: Which Chat run proposal card variants WORCA_MOCK=1 can produce, with the exact message words; read before planning or walking a live proposal-card check
updated: 2026-11-30T22:37:58.662Z
author: Denislav Prinov
---

The mock assistant (`mockAsk`, `src/core/engines/mock.mjs`) chooses its branch from words in the message. Checked at `b7b5be31d` (2026-11-30).

- **Schedule needs the word "schedul"** (`:264`). "propose a run … every weekday" goes to the PLAIN run branch and makes an unscheduled card. Use "schedule a run to … every weekday" (gives `every: 'weekdays 02:00'`); without "every" it gives `when: '+2m'`.
- **Other variants it can produce:**
  - Tracker issue: a key plus issue, ticket, bug or task ("fix bug PROJ-123"). The card gets a `source` and no brief.
  - Auto workflow: the word "auto" (`wf_auto`).
  - Workspace card: send it from a workspace chat (`mockAskCard`, `ui/server.mjs`).
  - Branch picker: `chat.sourceBranch` defaults to `ask` and the mock sends no branch, so the picker shows by default.
- **Variants it cannot produce:** its tool input is only `{...card, workflowId?}` or the `source` form. So it cannot make:
  - per-agent `nodes`, and with them the policy and premium warnings (`checkNodes`);
  - the large-task Shape offer, which needs `assess` in the tool input (`shape/nudge.mjs`);
  - non-default engine, `execEnv` or PR values (the guardrails are always `normal`);
  - tags or attachments;
  - an unknown workflow (refused, not shown as a card);
  - a proposal marked as a revision of an earlier one.

  Live walks and server end-to-end tests that need these require a new mock branch, or a card built by hand.
- **`npm run verify:chat-layout`** (CI `cdp` job) is the only real-browser check of the proposal card. It measures only at 1024 and 1440 px, in the dark theme only, and builds its proposal with `validateProposal`, not through the mock.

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
