---
name: lint-rule-traps
description: Read before writing or changing a rule under tools/lint/, or any tool that counts or finds test( calls with acorn
paths: tools/lint/**, tools/lint.mjs
updated: 2026-12-26T15:39:02.183Z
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
