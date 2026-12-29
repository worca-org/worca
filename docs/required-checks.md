# Requiring the CI checks on dev

Today no branch rule of `dev` requires a check, so a red run does not stop a merge. A required check is matched by its job
name. Two jobs report on every pull request, also when their other jobs are skipped:

| Check | Workflow | It is red when |
|---|---|---|
| `CI gate` | `.github/workflows/ci.yml` | a check, a test, the browser extension or the container image fails |
| `Linked issue` | `.github/workflows/pr-context.yml` | the description names no issue (the `no-issue` label is the way past it) |

To require them, once both were green on a few pull requests: Settings › Rules › Rulesets › **PR only** › **Require status
checks to pass** › **Add checks**, each by its exact name with the source **GitHub Actions**. Leave "Require branches to be
up to date before merging" off: with it every merge makes all open pull requests run again. Add the Repository admin role to
the bypass list, "For pull requests only": raising `test/cap.json` is red on purpose, and only the owner merges past it.

To undo it, untick **Require status checks to pass**. No code change is needed either way.
