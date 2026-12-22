---
name: agent-body-edit-snapshots
description: Before editing any agents/*.md body (implementer, code reviewer, …): the resolved-graph fixtures embed whole agent bodies and go red.
paths: agents/*.md
updated: 2026-12-22T00:11:17.316Z
author: Bulibas
---

**Any edit to an `agents/*.md` body reddens `test/wf-default-snapshot.test.mjs`** (checked 2026-12-22, `e4299b710`).
`test/fixtures/resolved-graphs/{wf_default,wf_lean_build,wf_pr_fix}.json` hold each node's full `agentPrompt`, so one
added sentence in the implementer or reviewer prompt fails all three rows. A plan's "tests that read these files" list
(`workflows-lean`, `memory-prompt`, `agents-plans-only`, `workflow-export-*`) never names it. `git grep` for the agent's
file name in `test/` misses it too, because the fixtures hold the body text, not the path.

- Find every test that carries agent text: `git grep -l "<a sentence from the body>" -- test` (the fixtures match).
- Regenerate on purpose: `UPDATE_RESOLVED_GRAPHS=1 node tools/test.mjs test/wf-default-snapshot.test.mjs`, then run it
  again without the variable.
- Prove that only the bodies changed: in node, take the old fixture (`git show HEAD:<fixture>`), replace each edited
  agent's JSON-escaped old body (`JSON.stringify(old).slice(1, -1)`) with the new one, and compare the result with the
  regenerated fixture. They must be equal.

**A full suite inside a run can end in exit 3 without running a test.** `tools/test.mjs` waits at most
`WORCA_TEST_LOCK_WAIT_MIN` (30 min) for the machine-wide lock. Parallel worca runs on this Mac hold it for longer (here,
another run's suite held it for the whole 30 min). The last line is `test run: QUEUE TIMEOUT · phase queue …`. Plan for
that: run a wide named set (every `test/*` that greps the changed tools), and report the full suite as not run.
