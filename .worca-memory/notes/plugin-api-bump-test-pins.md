---
name: plugin-api-bump-test-pins
description: Read before a plan adds a new plugin API number (WORCA_PLUGIN_APIS gains N+1) or a new API-gated contribution: every pin of the newest API, and what the update
paths: src/core/plugin-api.mjs, src/core/plugin-manifest.mjs, src/core/plugin-repo.mjs, src/core/git-free/plugin-repo.mjs
updated: 2026-12-07T20:25:12.959Z
author: Denislav Prinov
---

Adding an API to `WORCA_PLUGIN_APIS` (`src/core/plugin-api.mjs`) changes more than the constant.
`negotiatedApi` (`src/core/plugin-manifest.mjs:122`) gives an open, empty or absent range the NEWEST API of the set.
So every plugin with no range is handed the new number, through `plugin-shim.mjs:108` and `chat/channel-host.mjs:128`.
Bumping `WORCA_PLUGIN_API` alone changes nothing there: the `?? WORCA_PLUGIN_API` fallback fires only on null.

Checked at `3de0c8a38` (expert-agents refine, 2026-12-07). A plan listed five pins and missed four. A run that runs
only named tests would have left them red until the full suite. The pins of "5 is the newest":
- `test/plugin-manifest.test.mjs`:
  - `:44-46`: an open, empty or null range negotiates 5;
  - `:47`: `['>=6', 6, null]`;
  - `:84`: `host: 5`;
  - `:134`: `apiSatisfies('>=6') === false`;
  - `:142-145`: the refusal regex `host plugin APIs \[1, 2, 3, 4, 5\]`.
- `test/plugin-store.test.mjs:476` (`host: 5`).
- `test/plugin-mcp-manifest.test.mjs:45` (its title) and `:58`: `open-chat` has no range, so it is handed the newest
  API.
- Texts that change with the set: the refusal at `plugin-manifest.mjs:351-352` and the doctor `api` line at
  `plugin-store.mjs:344`.
- Not pins: `test/helpers/marketplace-manage-fixtures.mjs:15` is literal fixture input. `bundled-mcp-plugins.test.mjs:46`
  pins the bundled plugins' own `>=5 <6`.
- `.claude/skills/creating-worca-cc-plugins/SKILL.md` names the set in its manifest table. Unattended runs cannot
  write there.

Each feature has its own `…_NEEDS_API_N` sentence with a literal range hint (`plugin-manifest.mjs:155-161`). A
below-API block is ignored without per-item checks (`normalizeManifest`, `:621`).

**An API-gated contribution needs its update review to see a RANGE BUMP** (expert-agents review, 2026-12-07, probed).
The update preview's `access` (`finishPreview` → `accessChanges(manifestDelta)`) decides whether Marketplace ›
Installed applies an update at once (`ui/public/marketplace/installed.mjs` `updateOne`: commits and no access → POST,
no review sheet). MCP gets this right: `manifestMcp` normalizes both manifests, and `normalizeManifest` strips
`mcpServers` below API 5, so `>=4 <5` → `>=5 <6` lists every server as new. A FILE-DIFF reader does not: the sub-agents'
`newAgents` counts only added `subagents/*.md`, so an update that only changes `engines` from `>=5 <6` to `>=6 <7`
turns on every shipped file (Bash included) with `access: []`. Meanwhile the Installed row's hint
(`plugin-latest.mjs` `inventoryAccessChanges` of the snapshot inventory) does list them.
- `git diff --name-status` reports renames (`R100`, and `R090` for an edited one) by default, and the readers count `A`
  lines only. The git-free reader skips only byte-identical moves, so a near-rename is new over HTTPS but not over git.
  For a contribution named by its FILE NAME (sub-agents), a rename is a new name.
- Fix shape: compare the sets of loadable names on both commits, each side gated on its own negotiated API
  (`git ls-tree --name-only <sha> -- <scope>/`, or `scanSubagents` on the git-free scratch copies).
- Done in the fix cycle: `newSubagentNames({ pin, pinFiles, cand, candFiles })` in `src/core/plugin-repo.mjs`, which
  both readers use. A new contribution named by its file name reuses this shape, with rows for a range bump, a rename and
  a move (`test/git-free-plugin-export.test.mjs` runs git and HTTPS together).
- Probe: a real repo, `addPluginRepo`, a lock entry, commit the change, `fetchCandidate(name).access`. Call
  `await gitState()` (`src/core/git-available.mjs`) first, or `addPluginRepo` takes the no-git path.
- **Read each side the way IT loads, never the same way** (review cycle 2, both probed). Folding the folder's case on
  BOTH sides (`Subagents/` = `subagents/`) hid a new agent on Linux: the pin's `Subagents/a.md` never loaded there
  (`scanSubagents` joins the exact name), the renamed `subagents/a.md` does, and both sides read `a`. Fold case on the
  candidate only; read the pin by its exact name (over-reporting on macOS is the safe side). Pin it on macOS with the
  fake GitHub's `update-index` trees, or a two-step rename plus `git rm --cached`.
- **The loader must not follow what git cannot list.** `git ls-tree -- subagents/` lists nothing when `subagents` is
  a link (mode 120000), while `readdirSync` follows it: an in-plugin `subagents -> docs` loaded agents the review
  never saw. Make the loader `lstat` the folder (`subagentsFolderKind`) and validation refuse it, and make the HTTPS
  reader skip it too, or the two readers disagree.
