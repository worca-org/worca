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
- `node tools/comments.mjs --fix --changed` deletes what the check below refuses.

## Tests

- A change leaves no new test behind. Only the workflow "Tests from past runs" and the owner add one: where a person would
  lose data, access or a secret, money, the main flow or a contract with something outside, and nobody would notice. Every
  table row counts as a test. Never for wording, looks, layout or source text.
- Test first for every change that can plausibly break, in test files of your own. Delete them before you finish; in a
  Worca run the step "Discard tests" does that. Correct or delete an old test only when your change made it wrong.
- One test is one `test()` at the left edge of a file in `test/`. Loop inside it, never around it. No describe, no subtest.
- While you work: `npm test -- test/<file>.test.mjs`. Before you finish: `npm test`, the whole suite, a few minutes.

## Before you finish

- Run `npm run check` (seconds, no tests). It compares your work with `origin/dev`, and each red line says what to do.
- `test/cap.json` and `tools/check.mjs` are the owner's. Never raise a number or weaken a rule to get green: at the
  ceiling a new test takes the place of an old one.
- Is your branch older than the test cut or the comment clean-up? Do not merge `dev` by hand: CONTRIBUTING.md › A branch
  from before the test cut.
