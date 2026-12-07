---
name: plugin-manifest-import-cycle
description: Read before adding an import to src/core/plugin-manifest.mjs or to a module it imports. The engines load it, so an edge to agent-registry or claude-runner kills
paths: src/core/plugin-manifest.mjs, src/core/plugin-subagents.mjs, src/core/agent-registry.mjs, src/core/plugin-models.mjs
updated: 2026-12-07T20:25:12.959Z
author: Denislav Prinov
---

**`src/core/engines/claude.mjs` loads `plugin-manifest.mjs` while it is itself still loading.** The chain is
`claude.mjs` → `broker-routing` → `bridge/registry` → `plugin-models` → `plugin-manifest`. So every module that
plugin-manifest imports runs before claude.mjs has finished.

What happened in the expert-agents run (cycle 1, 2026-12-07):
- The new edge was `plugin-manifest` → `plugin-subagents` → `agent-registry` → `claude-runner` → `engines/index.mjs`.
- `engines/index.mjs` reads `claudeCapabilities` from the half-loaded claude.mjs, which throws
  `ReferenceError: Cannot access 'claudeCapabilities' before initialization`.
- It fails only in a process whose FIRST import is an engine: `engines/*.mjs` or `ask/events.mjs`, 11 modules.

**Why the tests did not catch it.** Only a test file that imports an engine first shows it. Here that was
`test/workflow-test-plugins-off.test.mjs`: the whole file red, with 0 tests run. The server, the CLI and the other tests
load in another order and stay green. The cycle-1 review and its scoped runs missed it.

**Fix used.** Keep plugin-manifest's imports leaf-like.
- A registry reader such as `pluginSubagentLayers` lives in `agent-registry.mjs`, beside `pluginAgentLayers`.
- It never lives in a module that plugin-manifest imports.
- `agent-registry.mjs`'s comment "no cycle: claude-runner imports no registry" quietly assumes that nothing below
  plugin-manifest imports a registry.

**Check (about 1 min for 992 modules).**
- Load every `src/**/*.mjs` FIRST, each in its own process: `node --input-type=module -e "await import(<url>)"`,
  6 at a time.
- Do it on the tree and on a checkpoint copy, then compare the failures.
- Two worker scripts fail on both trees because they have no `workerData`: `ask/grep-worker.mjs` and
  `git-free/diff-worker.mjs`.
- To name the cycle, run a static path finder over the import lines, from `engines/claude.mjs` to `engines/index.mjs`.
- The pin is `test/plugin-subagents.test.mjs` "each module of the feature loads first in a fresh process".
