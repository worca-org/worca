---
name: agent-tool-lockdown-per-engine
description: Read before restricting a pipeline agent's tools, shell, web, secret reads or writes so the lockdown holds on every engine, or adding a spawn option.
paths: src/core/graph/executor.mjs, src/core/phases.mjs, src/core/run-harness.mjs, src/core/engines/*.mjs, agents/*.meta.json, src/core/graph/agent-lockdown.mjs, src/core/guardrails.mjs, src/core/engines/claude.mjs
updated: 2026-12-22T10:43:42.668Z
author: Bulibas
---

**Tool sets.** Removing a tool from an agent's frontmatter `tools:` does nothing: `effectiveAllowedTools` (phases.mjs:62) only ADDS the frontmatter list to `toolsForMeta(meta)` (executor.mjs:620). `allowedTools`/`disallowedTools` are read by the Claude adapter only (Copilot also honours a missing Bash via `copilotToolPlan`). The one channel every adapter reads is `permissionRules.deny`.
Probe (dev 02ba1291b, 2026-10-25), `getEngine(name).unenforcedRules(rules)` / `.partialRules(rules)`:
- `deny: ['Bash','WebFetch','WebSearch']`: held on claude, codex, copilot, gemini, opencode, qwen; cursor Bash partial, WebFetch/WebSearch unenforced; goose has no permission rules.
- plus `Read(...)` secret-path denies (Secure preset): held only on claude and qwen; codex and copilot unenforced; gemini and opencode partial. Grep was seen ignoring Read denies on claude 2.1.241 (`src/core/ask/spawn.mjs:37-42`): keep Grep out of a secret-sensitive agent.
- How to apply: give the agent an exact `--tools` set and a deny list at spawn (`spawnAgent`), and refuse the run in `RunHarness._engineRefusal` when the engine leaves any deny unenforced or partial. Re-run the probe before trusting it: adapters change.

**What `--tools` does not close.**
- MCP servers: `mcpConfigPath`, `mcpServerGrants` and `pluginDirs` are set for the whole run in orchestrator.mjs, and `buildClaudeArgs` adds every grant to `--allowedTools`. `--tools` does not restrict MCP tools. Clear all three in `spawnAgent` and set `strictMcpConfig: true` (argv gains `--strict-mcp-config`). Found in refine cycle 2 of the Promo video brand plan (2026-10-25).
- Other engines: no adapter but Claude's reads `opts.tools`. On Qwen Code a pipeline agent keeps every built-in in `QWEN_BUILTIN_TOOLS` (`exec`, `monitor`, `agent`, `workflow`, `grep_search`…). `qwenRulePlan` only checks that a rule names a known tool, so `unenforcedRules`/`partialRules` returning `[]` does NOT prove a Bash deny stops `exec`. Only chats get Qwen's real lockdown (`--core-tools`/`--exclude-tools`, `QWEN_ASK_LOCKDOWN`). Treat a locked-down step as Claude Code only until a probe proves otherwise.
- A step whose output later steps run with a shell (a brand.md written from an untrusted guide) needs the secret-file Read denies too, not only no-shell and no-web.

**Writes.** `--allowedTools Write` approves a write to ANY path, and `--add-dir` carries the run's writable memory copy. Denying Bash, WebFetch and secret Reads is not a lockdown: an agent that reads untrusted text can still plant code or instructions a later step runs. Places Edit-deny lists always missed (Promo video plan, refine cycle 4):
- `<runRoot>/mcp.json` (every later spawn gets it as `--mcp-config`, so a planted stdio server runs next step) and `<runRoot>/CLAUDE.md` (Claude loads the CLAUDE.md of every parent folder of the cwd `<runRoot>/repos/<key>`).
- `~/.gitconfig` (`core.fsmonitor` runs on the host's next git call), `/opt/homebrew/bin` (user-writable PATH), worca's own install (`loadKitTool` imports `assets/promo-kit/tools`), `~/.worca-cc/{memory,team-memory,skills}`.
- Inside the pipeline dir: staged assets (`<P>/promo-kit/`), `directions.ndjson` (later steps treat its lines as the person's directions), and the step's own inputs (`<P>/task.md` feeds the Prerequisites check's probe allow-list).
- Read side: `<runRoot>/mcp.json` copies `~/.claude.json` server env keys; `<worcaHome>/proxy-login.json` is an NT hash; `//**/.worca-cc/` rules miss Docker's `WORCA_HOME=/worca`.
What works: add `Edit(...)` denies (an Edit rule covers Write; `//` = absolute) for host code, shell start files, PATH folders, `.claude/`, `.git/`, plus the spawn's cwd and memory dir; clear `addDirs`; set `settingSources: ['project']` and `disableSlashCommands: true`. Better: an allow-list as a PreToolUse hook in the same `--settings` payload as the host guard (`buildSettingsPayload`), fail-closed, with exact files for writes, threaded like `memoryLoadLog` (claude-runner.mjs runClaude → engines/claude.mjs buildClaudeArgs / planClaudeInvocation / runClaudeProcess).
Do NOT use `permissionMode: 'dontAsk'`: the mock runner routes every dontAsk spawn to the Ask mock, and the run harness refuses dontAsk on a mock pipeline (run-harness.mjs:895-901).
The argv snapshot scrubs the project dir to `<PROJECT_DIR>`, so a cwd-based rule stays deterministic. Trap: `//**/` inside a `/** … */` JSDoc ends the comment (SyntaxError).

**Checked on dev 2026-12-22 (promo brand + mascots plan, c94eb8be5):**
- Don't bring back the October `path-guard.mjs` (it failed open on a crash). Dev's `design/write-guard.mjs`
  (`writeGuardHookEntry`, `|| exit 2`, folders only) and `file-read-guard.mjs` (one file, matcher `*`) are the fail-closed
  bases. The `writeGuard` runner option is already threaded through claude-runner, stage, argv, the hooks-off env strip
  and the mock drop, so extending its object costs no new plumbing.
- The hook guards do NOT hold in the Docker sandbox or E2B (`RemoteExecEnv`). The hook command names the host's
  `process.execPath` and the guard CLI's install path, and neither is uploaded (remote-env.mjs uploads only
  `SCRIPT_SUPPORT_FILES`, CLAUDE.md, mcp.json). Dev itself turns the host guard off remotely. `runClaude` does not refuse a
  guard on a remote execEnv. They hold on the host, the hosted Docker image (if rules are anchored on `worcaHome()`) and
  with the broker (`runViaBroker` passes the same opts). Session-group members share a host turn: per-member tools and
  hooks do not apply.
- A start-time engine 409 has no `plan.nodes`: a node check inside `_engineRefusal` surfaces only as a run error event
  unless `_engineEarlyRefusal` also runs it on `this._checkNodes()`.
- There is no exported `pathInside` on dev (a task brief said there was): use `isWithin` / `insideRoots` (fs-scope.mjs).
- **"The run loads the person's own Claude setup" is not `opts.settingSources === null` on the executor path.** When the
  run's `ctx.claudeSettingSources` is null, `phases.mjs` runOpts LEAVES `settingSources` OUT of the spawn opts (absent,
  not null). A spawn-time override that tests only `opts.settingSources === null` never sees the case. Test both:
  `opts.settingSources === null || (opts.settingSources === undefined && full.claudeSettingSources === null)`, as
  `applyLockdown` does (the D6a sign-in carry), and pin both spellings in a row.
