# Worca

Guidance for coding agents working in this repository. The human-facing rules are in `CONTRIBUTING.md`.

## UI work

- Before you touch anything under `ui/public` (markup, a stylesheet, a component), use the `worca-ui` skill
  (`.claude/skills/worca-ui/SKILL.md`). The rule: feature CSS may place a library component, never change how it looks.
- `docs/design-system.md` is the reference for how Worca looks. When it and the code disagree, fix one in the same commit.
- A new look goes into the library (`ui/public/design-system/`, `tools/kit/registry.mjs`, the guide), not into a feature's CSS.

## Comments

- Write no comments, in code or in tests. The reason belongs in a name, a test title or the commit message.
- One exception, where correct code would look wrong: `// Why: ` and one short line, or two when data could be lost or
  security is at stake. A file started from the command line may say `// Usage: `.
- No plan, task, review or issue codes, and no history of the change.
- Before you finish, run `node tools/comments.mjs --changed`. It lists what `test/comments.test.mjs` refuses in the files
  you changed; `node tools/comments.mjs --fix --changed` deletes it.
- In a worktree of a branch that was cut before the comments were removed, run `node tools/comments-catch-up.mjs` before
  you merge `dev`. A branch without the tool can use the one of a `dev` checkout: start it from the worktree's folder.

## Tests

- A change leaves no new test behind, or at most three. Each stands for one way a person loses data, access or a secret,
  money, the main flow or a contract with something outside, and nobody would notice. Every table row counts as a test.
- No lasting test for wording, looks, layout or source text: check those once and delete the check.
- Tests you need while you work carry `worcatmp` in their file name (`test/x.worcatmp.test.mjs`) and are never committed.
- Run the related test files, each named, not the whole suite: `node --test test/<file>.test.mjs`, or `npm run test:related`.
  CI runs the full suite on the pull request.
