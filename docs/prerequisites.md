# Prerequisites

A run that stops half-way because a key is missing, a key lacks a permission, a program is not installed or a service
is not running wastes time and money. Two library cards check this before anything else:

- **Prerequisites** (agent, `prerequisites`) works out what this run needs from the workflow's steps (it reads each
  step's prompt or program), the request, the project's instructions (`CLAUDE.md`, `AGENTS.md`) and memory
  (`.claude/rules/worca/`), and the answers of an earlier form when one is wired into its optional `answers` port. It
  writes `prerequisites-needs.json`. It never reads a secret's value: it gets only Read, Write and Glob: no shell, no
  web, no search tool, no MCP server, no skills and no user settings, no Read of secret files (`.env*`, key files,
  `~/.ssh`, cloud and credential stores, the coding CLIs' sign-ins), and no write but its own output file (a write
  guard refuses every other path; deny rules also keep it out of worca's scripts and plugins, the shell's start files,
  PATH folders, agent settings, git hooks and the project checkout). Only Claude Code can hold that, so a run on any
  other engine is refused at start, and so is any workflow you build with this step (the Workflows chat offers it on
  every engine). The guards run on this machine, so a workflow with this step is also refused in a Docker or E2B
  sandbox (a saved sandbox default steps aside and the run stays local), and the step never joins a shared session. Only the built-in `prerequisites` key runs this way (and Promo video's brand step): a Library
  duplicate or a user agent made from it gets the normal tools.
- **Prerequisites check** (script, `prerequisitesCheck`) tests each item and writes `prerequisites.md` and
  `prerequisites.json`.

| Kind | What the check does |
|---|---|
| `secret` | The environment variable is set; for a provider with a cheap read-only call (ElevenLabs today), the key is accepted and has the permissions the run uses |
| `cli` | The program is on PATH |
| `service` | The URL's origin answers (any HTTP status; a path or query in the URL is dropped, never sent), or the host and port accept a connection (`localhost` when no host is given, IPv4 and IPv6 both tried) |
| `file` | The path exists, and is a file or a folder when that matters (a network path such as `\\host\share` or `/net/host` is never checked) |

A service on a public name the request does not name is never contacted (no DNS lookup either): it is reported
`unverified`, which warns but does not stop the run. A literal address counts only on this machine (loopback); a
private-network address (RFC 1918, link-local, unique-local) is probed only when the request names it, because the list
comes from an agent that reads the project.

Each item comes out **ok**, **missing** or **could not verify**, with how to fix it. The verdict is:

- **pass**: everything is there;
- **warn**: the run continues: something optional is missing, or something could not be verified (a network error,
  a rate limit, network checks switched off, a provider with no checker, a permission no read-only call can prove);
- **block**: a hard requirement is missing. The run stops with a message naming it; `prerequisites.md` in the run
  folder says how to fix each one. Fix them and resume the run: the check runs again. A key added to worca's own
  environment needs a worca restart first; a key typed in a form is kept in memory only and is gone after a restart.

## Secrets

The check reads keys the way every script step does: from worca's own environment (with environment scrubbing on, only
the names on the allowlist pass), or from a masked secret field of an earlier form in the same run. A key's value goes
only to its provider's own API (never to a URL from the list) and is never written to the reports, the run log or a
message; any text the check writes is scrubbed of every listed secret's value.

Git host and tracker credentials (`GH_TOKEN`, `GITHUB_TOKEN`, `WORCA_GH_*`, Azure DevOps and tracker tokens) never
reach any step: worca keeps them for its own git and PR calls. The agent leaves them out, and the check reports one it
is given as **could not verify**, never missing.

### ElevenLabs

| Permission | How it is checked |
|---|---|
| `voices_read` | `GET /v2/voices?page_size=1` |
| `models_read` | `GET /v1/models` |
| `user_read` | `GET /v1/user` |
| `text_to_speech`, `sound_generation`, `music_generation` and other write permissions | No read-only call proves them: the key is checked, and these report **could not verify**; the step that uses them is the first to know |

A refused key (`invalid_api_key`, a 401/402/403 that is not `missing_permissions`) is **missing**. A
`missing_permissions` answer means the key is accepted but lacks that permission. The calls use the Promo video helpers
in `scripts/promo-common.mjs` (`elevenFetch`, `redactKey`); `WORCA_PROMO_ELEVENLABS_BASE` points them at another base URL.
Only `ELEVENLABS_API_KEY` is ever sent: an entry that labels another variable `elevenlabs` is reported as **could not
verify**, and its value goes nowhere.

All checks run at the same time, each probe with a 10 s timeout, so a long list still finishes well inside the step's
3-minute limit.

## Adding them to a workflow

Put the pair first and make the first real step wait for the check:

```json
{ "id": "n_needs", "kind": "agent", "key": "prerequisites", "x": 300, "y": 220, "config": {} },
{ "id": "n_prereq", "kind": "script", "key": "prerequisitesCheck", "x": 560, "y": 220, "config": {} }
```
```json
{ "id": "w_n1", "from": { "node": "n_task", "port": "task" }, "to": { "node": "n_needs", "port": "task" } },
{ "id": "w_n2", "from": { "node": "n_needs", "port": "requirements" }, "to": { "node": "n_prereq", "port": "requirements" } },
{ "id": "w_n3", "from": { "node": "n_prereq", "port": "report" }, "to": { "node": "<first step>", "port": "await" } },
{ "id": "w_n4", "from": { "node": "n_task", "port": "task" }, "to": { "node": "n_prereq", "port": "task" } }
```

The check probes a service only on this machine or on a host or address the request names; wire the request into
its optional `task` port so the names in it count.

In Workflows, add both cards from the Library and draw the same four wires. A step that already waits on one that
waits for the check needs nothing more; when several steps start side by side (Promo video's Explore and Voices),
wire `report` into the `await` of each of them. Move the other nodes' `x` right to make room.

- **Tell the agent what a later step checks itself** with the node's prompt hints. Promo video's Prerequisites node
  says that worca checks Chrome, ffmpeg and the encoder itself, so programs are left out.
- **Keys chosen in a form.** When a form collects a key or turns a feature on (Promo video's setup form picks narration
  and can take the ElevenLabs key), put the pair after that form and wire the form's answers into the agent's `answers`
  port: the check then sees a typed key, and the agent skips what the answers turned off. Promo video places the pair
  after its setup form and gates Explore and Voices on it; for a narrated video the agent lists `ELEVENLABS_API_KEY`
  with `voices_read` and `text_to_speech` (and `sound_generation` and `music_generation` with music on, `voices_write`
  when the voice may come from the shared library); a silent video needs no key.
- **The `{workflowSteps}` prompt-hint token** is how the agent sees the steps: any agent's prompt hints may use it, and
  it renders one line per agent and script step of the run (id, kind, key, name, description, the path of its
  definition). Agents whose hints do not name it are not affected. A generic `shell`, `js` or `py` step keeps its
  program in the node's own settings, not in a definition file, so the agent cannot see what it runs: name what such
  a step needs in the Prerequisites node's prompt hints.
- **Auto runs do not place it.** Auto's classifier chooses agents, never a script, and the agent is no use without its check
  script, so the classifier and Ask's `propose_workflow` ladder are never offered it. Add the pair to a workflow by hand, or
  ask the Workflows chat.
