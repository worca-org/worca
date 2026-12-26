// src/cli/commands.mjs
// The commands of the CLI: their names, their help, and for each one how `main` (worca-cc.mjs) gets the process ready
// and which file runs it. A new command is a name in SUBCOMMANDS, a row in COMMANDS and its lines in HELP.
// It never imports worca-cc.mjs, which runs `main` when it loads.
import process from 'node:process';

/** Every subcommand. The typo guard of the bare run walks this list, so its order decides between two near names. */
export const SUBCOMMANDS = Object.freeze([
  'add', 'list', 'remove', 'resume', 'run', 'runs', 'logs', 'stop', 'pause', 'doctor', 'plugin', 'marketplace',
  'config', 'flags', 'ui', 'workflow', 'metrics', 'script', 'policy', 'schedule', 'models', 'container', 'broker',
  'egress', 'extension', 'proxy', 'secrets', 'memory', 'setup', 'sessions', 'readiness', 'e2b', 'exec-env',
]);

/**
 * The commands that resolve a vaulted provider or model key in this process, so `main` primes the settings vault
 * (the vault in use) before them: the bare pipeline run (''), `resume` (it drives the orchestrator in-process),
 * `models`, and `proxy` and `container` (they read the vaulted proxy login). Every other command goes through the server
 * or resolves no key, and never waits on the OS key store. With the vault on, these commands also move file-stored
 * secrets into the vault after the prime (secrets/flag.mjs startSecretVault); every other command never does.
 */
export const CLI_PRIME_COMMANDS = Object.freeze(['', 'resume', 'models', 'proxy', 'container']);

export const HELP = `worca: node-graph multi-agent pipelines

Usage:
  worca <subcommand> [args]
  worca --prompt "<task>" [--project <dir>] [options]
  worca --file <task.md> [--project <dir>] [options]
  worca "<task>" [--project <dir>] [options]   (bare prompt; quote it)
  worca ui [start|stop|restart|status] [--port <n>] [--open]
  worca --install <targetDir> [--force]

Subcommands:
  add [name] [--path <dir>]   Register a project. Defaults: name = basename(path), path = cwd.
  add --clone <https-url> [--branch <b>] [--name <folder>]
                              Clone a repository into the projects folder and register it.
  list                        List registered projects (tab-separated; missing dirs are flagged).
  remove <name>               Remove a registered project by name (case-insensitive).
  resume <pipelineId>         Continue a paused pipeline (re-attaches Claude sessions).
    [--ignore-cost-cap]       Resume past this pipeline's cost cap (persists on the run).
    [--past-team-cap]         Continue past a TEAM cap (soft; recorded to team metrics). Add --reason "<why>".
  run --preset <name> --prompt "…" | --plan PATH
                              Start a run from a run preset, through the running server
                              (needs: worca ui). See: worca run help
  runs [list|show|<id>]       List pipeline runs across projects, or show one in detail
                              (any unique prefix; --json for machines). See: worca runs help
  logs <id> [-f]              Tail a run's live log (--tail N, --component, --level,
                              --json). -f follows; Ctrl-C detaches, the run continues. See: worca logs help
  sessions <id> [--json]      A run's sessions: host, turns, the cost split and its reconcile. See: worca sessions help
  stop <id>                   Stop a live or paused run (any unique prefix). See: worca stop help
  pause <id>                  Gracefully pause a live run; resume with: worca resume <id>
  doctor                      Reconcile crashed runs, sweep leftover run roots, check node-pty's spawn-helper and the terminal shell.
  plugin <cmd> [...]          Manage plugins: add|install|list|update|remove|purge|enable|
                              disable|doctor|link|reimport|init|validate|exec. See: worca plugin help
  marketplace <cmd> [...]     Manage plugin marketplaces: add|list|refresh|remove. See: worca marketplace help
  readiness [--project <key|path>] [--engine <name>]... [--json] [--force]
                              Check how ready a repo is for the tools it uses. Exit 0 ready/partial, 2 not-ready, 1 error.
  script <cmd> [...]          Manage and test scripts: list|show|new|rm|test. See: worca script help
  config [get|set|unset]      Budget & cost-limit settings
  flags [list|on|off|reset]   Labs features: on/off <key>, reset [<key>]
  ui [start|stop|restart|status]
                              Run the web UI (default http://127.0.0.1:4317). See: worca ui help
  workflow <cmd> [...]        Export a workflow (Claude Code skill, JSON, or plugin) / import JSON: list|export|import. See: worca workflow help
  metrics push [--project <path>]   Push pending team-metrics run records (headless flush)
  metrics pr-workflow [--project <path>]   Add the GitHub Action that records PR merges for the Timeline
  policy <cmd> [...]          Team policy from the worca-policy branch: show|pull|init|setup. See: worca policy help
  memory team <cmd> [...]    Team memory on the worca-memory branch: status|on|off|sync|rm. See: worca memory help
  schedule <cmd> [...]        Manage scheduled runs: list|show|run-now|move|cancel|skip|pause|resume|log.
                              See: worca schedule help
  models <cmd> [...]          Model catalog + providers: list|providers|login|logout|import|test|set.
                              See: worca models help
  container <cmd> [...]       Run Worca in a container: init|up|down|status|logs|pull|build|login|shell|run|where.
                              --hardened: the hardened box. See: worca container help (docs/docker.md)
  extension [--browser <b>] [--open]
                              The browser extension packaged with this Worca: folder, version, install steps.
                              See: worca extension help (docs/browser-extension.md)
  proxy <cmd> [...]           Corporate proxy login: status|login|logout|test.
                              See: worca proxy help (docs/network-proxy.md)
  secrets <cmd> [...]         The secret vault's OS key store: status|export|ack|reset.
                              See: worca secrets help
  setup --from FILE [--yes]   Apply a team setup file; asks only for what it leaves out.
                              See: docs/setup-assistant.md
  broker [serve|secrets|revoke --person <email>]
                              The credential broker: holds model keys outside worca's container
                              (docs/credential-broker.md)
  e2b sweep [--dry-run] [--all]
                              Remove this instance's orphan E2B sandboxes (docs/e2b.md)
  exec-env list|status|build  Execution environments and a project's sandbox builds (docs/e2b.md)
  exec-env spec --project <key|dir> [--set <file.json> | --clear] [--json]
                              A project's environment spec: pinned tools and apt packages
                              (docs/environment-spec.md)
  help                       Print this help (same as --help).
  version                     Print the version (same as --version).

Options:
  --project <dir>          Target project directory (default: cwd)
  --prompt <text>          Task prompt text
  --file <md>              Markdown file used as the prompt (alternative to --prompt)
  --plan PATH              build this file of the project as written (with --workflow auto, or a workflow that takes a plan)
  --plan-run ID:PATH       build this file of an ended run as written
  --title <text>           Human-readable run title
  --tag <tag>              tag the run for cost allocation, e.g. --tag client:acme (repeatable)
  --extras <paths>         Extra files copied into the pipeline's extras/ folder
                           (comma-separated; repeatable)
  --model <m>              Claude model id
  --engine <name>          Agent harness for the pipeline's agent nodes: claude (default) | codex (beta) | copilot (beta) | cursor (beta) | gemini (beta) | goose (beta) | opencode (beta) | qwen (beta)
  --exec-env <name>        Where agent and script steps execute: local (default) or a registered backend:
                           e2b (one E2B sandbox per run; docs/e2b.md) | docker (one local container per run;
                           docs/local-sandbox.md). List them: worca exec-env list
  --allow-unguarded-engine Run on an engine that cannot fully enforce the guardrail set's permission rules
  --guardrails <id>        Guardrail set the run uses: permissive | normal | secure (Strict) | a saved set's id
                           (default: the install's default set, Normal on a new install)
  --permission-mode <m>    Claude permission mode: default | acceptEdits | plan |
                           bypassPermissions (default acceptEdits)
  --workflow <id>          Saved pipeline template to run (default: wf_default, the built-in graph)
                           auto (= wf_auto) lets worca pick the workflow per task
  --no-human               Auto workflow only: no proposal, no clarify, no agent questions (loop-budget, recovery, cost and error pauses still apply)
  --memory-scope <s>       Memory defragment workflow only: global | project: the scope the
                           run restructures (--workflow wf_memory_defrag needs it; no --prompt needed)
  --no-memory              Run without worca memory: no notes load and none are written (to measure what memory is worth)
  --source-branch <name>   Branch to fork the per-run worktree from (default: current HEAD)
  --branch <name>          Feature branch name (default: claude proposes one)
  --on-source-branch       Commit onto the source branch itself: the run works on a hidden branch and
                           fast-forwards the source to it when it finishes (not with --branch)
  --mock                   Offline mock mode (no claude, no tokens)
  --at <when>              Run ONCE, later: "02:00", "tomorrow 02:00", "+90m", "2026-09-19 02:00",
                           or ISO 8601 with an offset. Needs a Worca server up at that time, or --wait
  --wait                   With --at: hold this terminal and start the run here when it is due
  --every <pattern>        Repeat: "day 03:30", "weekdays 02:00", "day 09:00,17:00", "15m 09:00-18:00 weekdays"
  --cron "<m h dom mon dow>"   Repeat (cron subset: */N, ranges, lists + days of week or one day of month)
                           More schedule options (--until, --count, --overlap, --max-failures,
                           --if-missed, --grace, --tz): worca schedule help
  --after <id>             Start when another run ends: a run id or a scheduled run id (any unique prefix)
  --after-any              …even if that run fails or is stopped
  --source-from-previous   Start on that run's feature branch (with --after)
  --yes, --non-interactive Auto-answer clarify (recommended, else first option) and gates (continue)
  --night                  Mark this run: worca may answer its questions while you are away
                           (your away hours or "I'm away now"), and by day once a question has
                           waited 30 min. Configure in Settings > Away mode.
  --ui                     Same as "worca ui start" (accepts --port, --open, --mock)
  --install <targetDir>    Copy agents + /worca skill into <targetDir>/.claude
  --force                  With --install: overwrite files that already exist
  -h, --help               Show this help
  -v, -V, --version        Print the version (worca <semver>) and exit
`;

/**
 * One command: `load` gives the function that runs it, `(rest, { out, c, fail }) => exit code`; it is null for a
 * command that lives in worca-cc.mjs. The traits, with what a command has unless its row says otherwise:
 * @typedef {object} CommandRow
 * @property {(() => Promise<Function>)|null} load
 * @property {boolean} primesVault  on CLI_PRIME_COMMANDS (off)
 * @property {boolean} egress       the outbound policy proxy starts first (on)
 * @property {boolean} git          git is probed first (on)
 * @property {boolean} flush        its output can pass a pipe's 64 KiB buffer: wait until both streams are written (off)
 * @property {boolean} standalone   a process of its own: it starts before any of the above, with no settings read (off)
 */

// Why: Without `flush`, process.exit cuts an output over 64 KiB that goes to a pipe.
const row = (name, load, traits = {}) => [name, Object.freeze({
  load, primesVault: CLI_PRIME_COMMANDS.includes(name), egress: true, git: true, flush: false, standalone: false, ...traits,
})];

/**
 * name → row. `''` is the bare run: any first word that is not a name here, a flag or no word at all.
 * No egress: `ui` leaves it to the server it starts, `proxy test` talks to the corporate proxy itself, and `setup` reads
 * a local file and talks to no one.
 * @type {Map<string, CommandRow>}
 */
export const COMMANDS = new Map([
  row('', () => import('./bare-run.mjs').then((m) => m.bareRun)),
  row('help', async () => () => { process.stdout.write(HELP); return 0; }, { git: false }),
  row('add', null),
  row('list', null),
  row('remove', null),
  row('resume', null),
  row('run', () => import('./run-preset.mjs').then((m) => m.cmdRun)),
  row('runs', () => import('./runs.mjs').then((m) => m.cmdRuns)),
  row('logs', () => import('./logs.mjs').then((m) => m.cmdLogs)),
  row('stop', () => import('./control.mjs').then((m) => (rest, io) => m.cmdControl('stop', rest, io))),
  row('pause', () => import('./control.mjs').then((m) => (rest, io) => m.cmdControl('pause', rest, io))),
  row('doctor', null),
  row('plugin', () => import('./plugin.mjs').then((m) => m.cmdPlugin)),
  row('marketplace', () => import('./marketplace.mjs').then((m) => m.cmdMarketplace)),
  row('config', () => import('./config.mjs').then((m) => m.cmdConfig)),
  row('flags', null),
  row('ui', null, { egress: false, git: false }),
  row('workflow', () => import('./workflow.mjs').then((m) => m.cmdWorkflow)),
  row('metrics', () => import('./metrics.mjs').then((m) => m.cmdMetrics)),
  row('script', () => import('./script.mjs').then((m) => m.cmdScript), { flush: true }),
  row('policy', () => import('./policy.mjs').then((m) => m.cmdPolicy)),
  row('schedule', () => import('./schedule.mjs').then((m) => m.cmdSchedule)),
  row('models', () => import('./models.mjs').then((m) => m.cmdModels)),
  row('container', () => import('./container.mjs').then((m) => m.cmdContainer)),
  row('broker', () => import('../broker/main.mjs').then((m) => (rest) => m.runBrokerCli(rest))),
  row('egress', () => import('../egress/main.mjs').then((m) => (rest) => m.runEgressCli(rest)), { standalone: true }),
  row('extension', () => import('./extension.mjs').then((m) => m.cmdExtension)),
  row('proxy', () => import('./proxy.mjs').then((m) => m.cmdProxy), { egress: false }),
  row('secrets', () => import('./secrets.mjs').then((m) => m.cmdSecrets)),
  row('memory', () => import('./memory.mjs').then((m) => m.cmdMemory)),
  row('setup', () => import('./setup.mjs').then((m) => m.cmdSetup), { egress: false }),
  row('sessions', () => import('./sessions.mjs').then((m) => m.cmdSessions), { flush: true }),
  row('readiness', null),
  row('e2b', () => import('./e2b.mjs').then((m) => m.cmdE2b)),
  row('exec-env', () => import('./exec-env.mjs').then((m) => m.cmdExecEnv)),
]);
