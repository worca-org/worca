---
name: run-warning-resume-run-json
description: Read before adding a run warning that is skipped on resume because `alreadyReported` (or `reported`) holds it.
paths: src/core/run-harness.mjs
updated: 2026-12-07T20:25:12.959Z
author: Denislav Prinov
---

**A warning skipped on resume also disappears from run.json.** `_assembleContext` reads `alreadyReported` from run.json
BEFORE the assembly. Then `assembleRunContext` rewrites `run.json.warnings` from scratch. It keeps only its own lines,
and the harness puts back MCP status, `MCP_NAME_WARNING` and `FOLDER_COPY_WARNING_RE` lines.

So a caller written as `if (!reported.has(w)) await this._recordRunWarning(w)` logs nothing on resume, which is
right. But it also never writes `w` back into run.json, and that file is the durable copy History reads.

- Probed 2026-12-07 (expert-agents review), using the agents' `agent <plugin>/<file> not offered: …` warning:
  - in run.json at the pause: yes;
  - in the resumed segment's log: no, which is right;
  - in run.json after the resumed run ended: no, although the file is still refused.
- `_engineMcpWarnings` (`:4642`) and `_resolveSubagents` both have this shape.
- `_resolveSkills` does it right: it filters only the LOG by `reported`, and writes
  `[...warnings, ...lines.filter((w) => !warnings.includes(w))]` to run.json every segment.
- A legacy run has no run.json, so only the run log matters there.

How to apply: a new resume-aware warning skips the log line but still re-adds the text to run.json when it is missing.
Pin it with a pause and resume row that reads `readRunManifest(orch2.getState().pipelineDir).warnings` after the resumed
run is `done`, not only the log.
