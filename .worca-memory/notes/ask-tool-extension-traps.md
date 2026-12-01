---
name: ask-tool-extension-traps
description: Read before adding or changing an Ask Worca tool, prompt rule or MCP env — import bans, source scans and pinned name/rule lists break silently.
paths: src/core/ask/**, test/ask-*.test.mjs
updated: 2026-12-01T05:55:42.475Z
author: Bulibas
---

**`src/core/ask/tools.mjs` stays import-free** (scanned by `test/ask-tools.test.mjs`, `test/ask-diff-comment-tools.test.mjs`,
`test/ask-memory-tools.test.mjs`). I/O lives in a `*-deps.mjs` bundle that `createAskToolServer` / `mcp-stdio.mjs main()`
spreads into `createAskTools`; handlers only call `deps.<bundle>.*`. The parent side (turn.mjs, ui/server.mjs) imports the
validators and apply functions from that same deps module. More source scans: tools.mjs must not contain the
case-sensitive words `INSERT`, `UPDATE`, `DELETE` anywhere (description strings included — never write an HTTP method
or SQL-ish word in uppercase there), nor `metrics/(sync|read).mjs`, `outboxDir`, `slugDirName`, `worca-metrics/`
(ask-tools:1035). memory-deps.mjs must import `../memory-store.mjs` and not `node:fs` (:1027-1028). No test checks the
import closure of memory-deps or the MCP child.

**Construction and calls.** `createAskTools(deps)` reads `deps.limits.*` while building the defs: a stub without
`limits: ASK_LIMITS` (src/core/ask/limits.mjs) throws. Invoke with `tools.call(name, input)`. `resolveRow(input, tool)`
reads `input.id`, not `runId` (errors `<tool>: id is required`, `<tool>: run not found`); a live run's UUID has no row,
so pass it through as `track_run` does. runs-Map entries have `id` (later `pipelineId`), never `runId`: use `liveRunEntry(id)`.

**Name pins.** Gate a tool by spreading it onto the END of `defs` (`...(deps.x ? [...] : [])`): a tool absent by
default keeps the pins byte-identical. Full name lists: ask-tools (~378), ask-mcp-stdio (~142; 66 names at :144 on
2026-10-05), ask-diff-comment-tools (~54). Order pins: ask-policy-tools:84 (contiguous trio), ask-script-tools:59 (list
end); ask-memory-tools:50 and ask-model-tools:279 are relative. `runChild` in test/ask-mcp-stdio.test.mjs merges
`process.env`, so an env-gated tool leaks into the pin from the developer's shell unless the test blanks that var.

**Prompt rules.** `ASK_SYSTEM_RULES` ends at a pinned number and `ASK_HOSTING_RULE` takes the next (23 on 2026-10-07,
20 in September). A new numbered rule means renumbering and editing every pin in test/ask-prompt.test.mjs
(`!/\n\s*23\./` ~488 and ~669, `'23. Where worca runs'` ~623, the per-rule table ~466); grep `rules stop at` there for the
current number. Prefer extending an existing rule's text or an always-appended section in `buildSystemPrompt` (as the
scripts section is).

**Env and deny rules.** The claude process env is scrubbed (`envScrub`); the MCP child sees only `mcpServers.env` from
`buildMcpConfig`, whose default output is pinned exactly in `test/ask-spawn.test.mjs`: add entries only conditionally.
`ASK_DENY_RULES` enumerates worca-home subdirectories one by one; any new file under `~/.worca-cc/` the model must not
Read needs its own rule, and the list is pinned in `test/ask-spawn.test.mjs`. Secrets: [[ask-untrusted-input-and-secrets]].

**Result keys reach the model verbatim.** `src/core/ask/rpc-server.mjs` (`tools/call`) sends `JSON.stringify(out)` of
the whole return object, for both `ASK_ENGINES` (claude, codex), relay mode and the loopback bridge (checked
2026-10-18). A thrown `AskToolError` arrives only as `error: <message>`; `events.mjs` keeps only status and duration, so
the UI never shows result keys. The model learns a key's meaning only from the tool description: pin that wording
(`tools.list().find((d) => d.name === '<tool>').description`, as test/ask-model-tools.test.mjs does).

**Parent-intercept hooks that WRITE (events.mjs → turn.mjs `_on*`).** The parent must replay the child's P4 gate itself
(`_onProposal`'s `targetInScope` is the precedent): it may resolve the project differently from the child (reqv2-chat
took `pageProjectKey` before the scope, so a scope-A chat on project B's page wrote into B with the child checking A;
reqv2 review 2026-12-01). Hooks are pushed to `pendingHooks` and run CONCURRENTLY within a turn: an ID picked outside the
store lock (`suggestId`) repeats across two calls, and a start/add pair can race. Per-thread module state set by the
message route (`rememberTurnPins`) must be written after the last refusal, and event turns reuse it stale.

The old `ask-worca-design.md` §6.3 named in the `spawn.mjs` header is untracked:
`git show 33b7d88e^:docs/superpowers/specs/2026-08-22-ask-worca-design.md`.
