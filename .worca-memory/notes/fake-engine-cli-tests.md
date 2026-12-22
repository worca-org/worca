---
name: fake-engine-cli-tests
description: Writing or speeding up a test that starts fake CLIs (engine adapters, the engine turn base), or a row that needs a stored endpoint, key or setting under node:te
paths: src/core/engines/**, test/engine-turn.test.mjs, test/*-adapter.test.mjs, test/exec-cli.test.mjs, test/codex-endpoint.test.mjs
updated: 2026-12-22T06:56:30.834Z
author: Denislav Prinov
---

Found 2026-12-22 on `test/engine-turn.test.mjs`, one table over seven engine adapters. Rows with no `bin` at all:
[[worca-run-suite-known-reds]].

**A fresh fake CLI per row is slow on a Mac.** macOS checks every new executable file at its first start: about 250 ms each, one
after another, whatever the concurrency. 60 written scripts took 19 s with the CPU at 5%. The checked thing is the file, not the
name: write ONE `#!/bin/sh` program once per test file that runs `. "$(dirname "$0")/body"`, and give each row a folder with a
symlink named like the CLI plus a plain `body` file. The same rows took 1 s. `$0` stays the link's path, so argv and pid files
written beside it still land in the row's folder.

**Settings read as empty under node:test.** `settings.mjs` refuses catalog reads and writes when `NODE_TEST_CONTEXT` is set, and a
refused READ returns nothing without an error: an endpoint model saved in the test then looks "not configured" to the adapter.
With HOME and USERPROFILE on a temp folder, set `WORCA_TEST_ALLOW_HOME_FALLBACK=1` around the WHOLE row, the write and the turn,
not only around the write.

**Where a row goes.** Every adapter runs on `runEngineTurn` (`src/core/engines/turn.mjs`), so a rule
of the base (redaction, turn cap, abort, the one retry, clean-ups) is pinned there once, for all engines. An adapter's own test
pins only what its spec adds. The fakes do not see a call the adapter makes on `remote` under another name: a sandbox row must
name `closeEngineRoute`, `meteredEvents`, `removeUploaded`, `ensureCli` and `envFor` as the real `remote-env.mjs` does.
