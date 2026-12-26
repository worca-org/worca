---
name: lint-rule-traps
description: Read before writing or changing a rule under tools/lint/, or any tool that counts or finds test( calls with acorn
paths: tools/lint/**, tools/lint.mjs
updated: 2026-12-26T16:22:27.648Z
author: Denislav Prinov
---

**1. Resolve `test`, `it` and `t` with `eslint-scope`, not by name.** A name-based walk over 3,049 test files was wrong by five calls in one file:
`const test = () => h.$('…')` inside a block hides the import, and `re`-like parameters named `t` call `.test(` too. `analyze()` over all of them takes
about 0.6 s (parsing: 1.4 s) and handles every kind of shadowing. `test/secrets-start-prime.test.mjs` gets its names from `await import('node:test')`.
Proof used: an independent count over a `git archive HEAD test` copy, file by file, 0 differences.

**2. `repo.ast(path)` (`tools/lint/repo.mjs`) keeps every tree for the whole run.** Measured 2026-12-26: all scripts of test, src, ui and tools hold 3.6 GB
of heap (test alone 2.5 GB); Node's limit was 4.4 GB on a 16 GB Mac. A rule that needs each file once parses `repo.text(path)` and drops the tree.

**3. `openRepo` is a snapshot:** `text` and `json` are cached, so after a write to the tree open a new repo before you read again.

**4. Times 1.1 in floating point:** `Math.ceil(100 * 1.1)` is 111. `10 * 1.1` is exact, so a fixture of 10 seconds does not pin it; use 100.

**5. A rule module is scanned by the rules.** `public-reads` reads `tools/` line by line: a `const` whose value names the web server's path makes every
line with `readFile(` near that name a hit, also a regex literal such as `/readFile(?:Sync)?\(/`. Import `SERVER` and `PUBLIC` from `tools/lint/imports.mjs`
instead of declaring them again. `runs-store` flags a quoted path of `src/core/artifacts.mjs`: build it from pieces.

**6. Prove a rule in a copy, once per check inside it, not once per rule** (17 rules had 59 separate checks). Copy the tree with `tar` without
`node_modules`, `.git`, `graphify-out` and `.worca-cc-test`, link `node_modules`, plant one file, and start the worktree's own tool with the copy as the
working folder: `node <worktree>/tools/lint.mjs --json --rule <id>`. That also shows a rule that holds a fixed root.

**7. Look at `uptime` before you call a rule slow.** The same 17 rules took 2.5 s at load 5 and 8.8 s at load 13.
