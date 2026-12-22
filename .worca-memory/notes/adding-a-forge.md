---
name: adding-a-forge
description: Read before adding or changing a code host (forge) — GitHub/Azure DevOps/Bitbucket; lists the two-way forge splits a new forge silently falls through.
paths: src/core/forge.mjs, src/core/host-credentials.mjs, src/core/git-info.mjs, src/core/marketplace-publish.mjs, src/core/pr/*.mjs
updated: 2026-12-22T05:04:12.716Z
author: Denislav Prinov
---

Making `forgeOf` (src/core/forge.mjs) return a new id flips almost nothing by itself. Most sites split forges two ways,
`=== 'azure'` versus "everything else is GitHub", so a new forge silently takes the GitHub/gh path. Found while planning
Bitbucket (#907, 2026-10-25):

- `src/core/marketplace-publish.mjs` `publishTargetOf` takes GitHub and Azure DevOps only and answers null for the rest. Its
  clone URL is `forge === 'github' ? github : azure`: a forge let through there needs its own arm.
- Pull requests are one row now (2026-12-22): `FORGES` in git-info.mjs, with its adapter in `src/core/pr/` and its name in
  forge.mjs (`forgeOf`, `forgeOfPrUrl`, `FORGE_LABEL`, `REST_PR_FORGES`). `test/pr-forges.test.mjs` goes red for a
  name in `FORGE_LABEL` with no row, no sample, or a `rest` that disagrees with `REST_PR_FORGES`.
  - A REST adapter's calls go through `createRestClient` (`src/core/pr/rest.mjs`): hand in the host's words, headers, limit key and
    URL check, and add a row set to `ADAPTERS` in `test/pr-rest.test.mjs`. `check` must refuse a foreign URL before `headers` sees the token.
  - `restCredential` must ask `rest: true` rows only. GitHub's `configured()` spawns `gh --version`, and as a promise it
    is always truthy: every read then checks gh first. Only the row that counts the spawned calls shows it.
  - A row for "which host is asked" needs credentials for TWO hosts and a project whose own remote differs from the base
    remote and the URL. With one host, dropping the URL-first or base-remote-first rule stays green in 31 test files.
  - Still by hand: the fork texts and forge lists in `ui/public/app.js` and `ui/routes/history/pull-requests.mjs`.
- `ui/server.mjs` skips the GitHub "Closes" and "Refs" lines for `REST_PR_FORGES`. `forgeOfPrUrl` is null for GHE, so
  `!== 'github'` would skip GHE too.
- Credential strips: `stripAllForgesExcept` (host-credentials.mjs) is the one strip; a new forge needs its row in
  `FORGE_STRIPS`, or its env keys leak into git and gh calls for the others. `hostLookupNeeded` must open for the
  new credential, or pushes never read the push URL.
- Hand-written key lists pin "no credential reaches a child": `test/spawn-args`, `actions-spawn`,
  `graph-script-runner`, `claude-runner-broker`, plus `tools/test.mjs`, which deletes the developer's own variables.

- Untested by default (a cycle-2 mutation sweep, 2026-10-25): git-sync `readCred`'s new arm and the
  `(info.githubRepo || info.azure || …)` conditions in `fastForward` and `readEnvFor` (Resolve and the #620 merge-tree
  check on a PRIVATE repo), and `pluginGitEnv`. Copy the Azure fetch / fast-forward tests in `test/git-sync.test.mjs`
  (runner answers `remote get-url` with the forge URL) and add a merge-tree env test in `test/git-sync-base-merge.test.mjs`.
- Still untested after two sweeps (impl review cycle 1, 2026-10-25), in the REST PR adapter `src/core/pr/bitbucket.mjs`:
  the same-repo (fork) filter in each lookup is a SEPARATE guard per function (`openPr`, `findPrForBranch`,
  `listPullRequestsForBranches`, `readPr`): a test for one does not cover the others (`findPrForBranch`'s survived).
  The query-literal escape (`lit`, BBQL quotes/backslashes) also survived: assert the decoded `q=` of a branch holding `"`.
  Both now have rows in `test/pr-bitbucket.test.mjs` ("find: a fork's open PR…", "find: a quote or backslash…"),
  proven red by reverting each guard. A new forge adapter needs the same two rows per lookup from the start.

Find the splits: `git grep -nE "forge\)? ?(===|!==) ?'(github|azure)'|\.forge (===|!==) '(github|azure)'" -- src ui`.
