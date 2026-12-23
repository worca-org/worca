---
name: server-front-plan-traps
description: Adding lines to ui/server.mjs (hard cap), planning a front process or rewrite of it, route/frame counts, or running the front tier
paths: ui/server.mjs, tools/parity/route-classes.json, test/helpers/app-server.mjs, tools/test.mjs, tools/split-by-feature/size-caps*.json, test/split-by-feature-plan.test.mjs
updated: 2026-12-23T00:25:14.593Z
author: Denislav Prinov
---

Line numbers are from `f630784a8` (2026-12-15).

## `ui/server.mjs` and a front process
- `test/helpers/app-server.mjs` is an 11-line wrapper: `appServer(app)` = `http.createServer(app)` with `keepAliveTimeout = 0`. 127
  callers import `ui/server.mjs` and `listen(0)` themselves, ~190 more test files build their own server; only 6 spawn `node
  ui/server.mjs` (`api-cross-port-origin`, `api-local-peer-guard`, `api-remote-access-failclosed`, `plugin-shim`,
  `secrets-start-prime`, `server-restart-pauses`) plus `cli-ui.test.mjs:231`. A re-targeting design keeps `appServer(app)`'s
  signature and wraps `listen`/`address`/`close`.
- A second `upgrade`/`request` listener cannot take a new path: the upgrade listener (`:1056-1065`) 400s anything not `/ws` or
  `/preview/`, and Express still writes on a path a prepended listener answered. Take `server.listeners(event)`, remove them,
  re-register one wrapper after they exist (listen callback `:10602`, not beside `createServer` `:937`).
- A proxy stamping a secret header on forwarded requests must refuse its internal paths (`/__worca/*`) at the edge, upgrades
  included, and the internal handler must refuse anything carrying the "forwarded" marker.
- After a self-update the CLI restart reads stale constants: `PKG_VERSION` (`src/cli/worca-cc.mjs:96`) is read at import,
  `superviseUi` re-calls the closure in the OLD process after exit 75, `uiStart` builds `env` once. Re-read per-start values.
- `WORCA_HOST_PID` names ONE pid (`src/core/host-guard.mjs:263`): a second host process is killable by agents unless the guard takes
  a list; `checkAskCommand`'s `serverPort` (`:6493`) refuses one port the same way.
- Node's shutdown waits `drainTimeoutMs() + 8 s + 5 s` (`:10586`; `WORCA_DRAIN_TIMEOUT_MS` up to 600 s): a parent's kill timer
  derives from the same env. `uiControl` and `shutdown` are server locals (`:7785`, `:10581`); `exitCodeFor` gives 130/143 for
  SIGINT/SIGTERM, 75 for `update`, else 0.
- Ingress routes sit BEFORE every guard (`:1819`, `:1868`, `:1893` vs G4 `:1950`): a shadow chain on them mismatches on every webhook.
- `updatePort()` (`:978`) is `server.address().port` and feeds the About card's start command, the update record and
  `previewRefusal`'s `self`: moving Node off its public port must fix these, not only `/api/health`.
- `bootMaintenance()` (`:10152`, `:10540`) is un-awaited; its sync head (`reconcileStaleRunning` -> `getDb()`) runs before
  `server.listen`, but a second process needing the migrated schema cannot rely on "the server has booted".
- `test/event-golden-replay.test.mjs` is NOT an engine-normalizer oracle (it replays `test/fixtures/{ask,hooks}`); per-adapter
  fixtures are read by `test/<engine>-adapter.test.mjs`.
- `tools/test.mjs` also knows `--timings-out`, `--failures-out`, `--measure-tails`, `--test-name-pattern`; `--shard` is `i/n`.
  `tools/parity/launch.mjs` targets are `tree|package|docker`; `parity.mjs run` ignores unknown flags. `tools/check-pack.mjs` reads
  `npm pack --dry-run --json` on stdin; the release uses `--ignore-scripts` (no `prepack`).

## Counting routes and frames (checked at `1d5a04c63`)
- A literal route scan undercounts: the canonical list is `tools/parity/route-classes.json` (685 keys); `app|router|r.<verb>('/…')`
  scans find about 536. The rest come from helper modules and route tables: `REQUIREMENTS_ROUTES`
  (`src/core/requirements/routes.mjs`, 70), `DESIGN_ROUTES` + `export-routes.mjs` + `preview-gate.mjs` (24), `route(...)` in
  `src/core/workflow-tests/routes.mjs` and `criteria-routes.mjs` (36), `src/core/workflow-versions-routes.mjs` (6),
  `src/core/ticket-updates-routes.mjs` via `ui/routes/marketplace/plugins.mjs` (4).
- Frames: the server sends ~100 distinct types (old plans missed `alternatives`, `channel-status` ~`:4840`, `night-decision`,
  `artifact-gone`); the browser sends 6: `subscribe`, `unsubscribe`, four `term-*`.

## Line cap
- `ui/server.mjs` may not grow past its cap in `tools/split-by-feature/size-caps.json`. Scoped runs stay green; only
  `test/split-by-feature-plan.test.mjs` "the real tree is fully covered..." fails ("over its ceiling"): put it in the scoped command
  and compare `wc -l ui/server.mjs` with the cap first. Put new logic under `ui/routes/` or `src/core/`, or keep the diff
  line-neutral. Never raise the cap unless a binding plan records it (Shaper Rebuild README § 10).
- Only this entry is enforced (raw lines). The others (`app.js`, `ask-panel.mjs`, `artifacts.mjs`, `run-harness.mjs`, …) are
  hundreds to thousands of lines over and nothing fails: a plan's "app.js size cap" Watch line is not a real limit (2026-12-20).
- A raise is the last such entry in `size-caps-raises.json`, with `why`, a hex `commit` (an uncommitted run uses its checkpoint sha)
  and `to` EQUAL to the new cap with `from < to` (no raise while there is headroom).
- A probe orchestrator built on every start (`createOrchestratorFor` in `ui/server/run-start-targets.mjs`) must pass every option
  the constructor validates: a scheduled Memory defragment without `memoryScope` answered 500.

## Front tier (`node tools/test.mjs --target front`)
- `worca-server --attach` serves `/web/*` itself when `<cwd>/web/dist/.vite/manifest.json` exists; `FrontedServer` spawns it with
  `cwd` = an empty temp dir and an absolute `WORCA_HOME`.
- Under spawnUiServer `child.pid` is the FRONT: compare `owner_pid` and `/api/health` pid with `serverPid(child)`
  (`test/helpers/spawn-ui-server.mjs`). A row faking `sock.remoteAddress` or playing the front needs a plain
  `http.createServer(mod.app)`, never `appServer`. A boot `until` accepts the front's listening line after Node's.
- Full-suite-only house guards: `public-assets` `directReads` flags a `readFileSync` within 2 lines of a `ui/server.mjs` literal or
  naming a variable once assigned that path (use `readServerSource(join(root,'ui'), { routes: false })`, name path variables
  `script`, or import `SERVER`); `windows-paths` refuses `new URL(…, import.meta.url).pathname` in tools; `git-capability-api` pins
  the `server.listen(` text.
- macOS: SIGKILL of the front ends Node only after ~15 s (Linux: PDEATHSIG); 127.0.0.2 is unbindable off Linux. `POST
  /api/preview/sessions` answers 201.
