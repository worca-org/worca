---
name: test-parts-side-by-side
description: Read before you start two or more `npm test` / `tools/test.mjs` runs at the same time in a checkout that has `test/cap.json`
updated: 2026-12-28T09:26:31.547Z
author: Denislav Prinov
---

**Two runners in one shell can end each other's processes.** When `tools/test.mjs` ends, it sends SIGKILL to every process that began after it, has
parent 1 and is in its OWN process group (`isLeftover`). Runs started with `&` in one shell share that group, so the first to finish also takes the
orphans of the others.
- Give each part a group of its own: `spawn('node', ['tools/test.mjs', '--concurrency', '3', ...files], { detached: true, stdio: ['ignore', log, log] })`
  from one node script that waits for all and reads each log. Temp homes and ports are already separate per run.
- One run uses all cores but one. Divide them: three parts with `--concurrency 3` on 10 cores (205 files in 97 s, no flaky row).
