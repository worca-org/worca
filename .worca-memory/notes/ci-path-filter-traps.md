---
name: ci-path-filter-traps
description: Before adding or reviewing a path filter, a scheduled run or a skipped job in .github/workflows, or anything that trusts "dev's CI is green"
paths: .github/workflows/**, tools/ci-gate.mjs, tools/release-ci-verdict.mjs, docs/required-checks.md, docs/RELEASING.md
updated: 2026-12-26T14:46:45.684Z
author: Denislav Prinov
---

Found 2026-12-26 in the review of the first path filters on pushes to `dev`.

- **A path filter on a push makes "the tip is green" weaker than "dev is healthy".** `dorny/paths-filter` without `base` compares
  `github.event.before` with the tip. Push A breaks a filtered job, push B touches other files: the job is skipped, `CI gate` passes
  (a skipped job counts as a pass), and `tools/release-ci-verdict.mjs` reads only the newest push run of the tag's parent. B can also
  land while A still runs. A filter on pushes has to compare with the last GREEN push run.
  `ci.yml` does since the fix (step `green` of `changes`): keep it so for every new filter whose job is skipped on pushes. When the
  lookup finds nothing the filter step is skipped and every job runs; falling back to `before` would open the hole again.
- **Facts of the action, read at its pinned commit:** a 40-hex `base` is fetched at depth 1 and compared as two trees (no merge base), so
  "skipped" means "same files as a green tree" even for a re-run of an old push; a base that cannot be fetched fails the step (no
  outputs); on pull requests `base` is ignored.
- **`gh api … --jq` prints the error BODY to stdout on a 4xx or 5xx** (exit 1): check a looked-up sha against `^[0-9a-f]{40}$` before it
  goes to `$GITHUB_OUTPUT`. `test/tools-test-runner.test.mjs` runs the step's own script with a stand-in `gh`.
- **Readers of a skipped job on dev's tip:** `gateVerdict` (tools/ci-gate.mjs), `ciRunVerdict` (tools/release-ci-verdict.mjs), and Watch
  PR's `baseChecks` (src/core/pr/github.mjs), which counts `SKIPPED` as passing.
- **A scheduled or hand-started run does not show on the commit.** GitHub's `statusCheckRollup` lists push and pull request runs only
  (checked with `gh api graphql` on a commit that had finished scheduled runs). "Shows red on that dev commit" is false for a night run,
  and nothing reports it: say where the failure is seen.
- **A failed filter step** sets no output. With `continue-on-error` the job is green and the outputs are empty, so every consumer has to
  test `!= 'false'`, never `== 'true'`.
- To check a filter list, walk the imports from the job's real entry files (`buildGraph` in tools/test-related.mjs) AND look at what the
  job starts: `extension-e2e` spawns `ui/server.mjs`, which no import shows.
