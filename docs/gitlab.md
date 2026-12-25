# GitLab

Worca works with Git repositories on **GitLab** (`gitlab.com`, and a self-managed GitLab instance named
in `WORCA_GITLAB_HOSTS`) next to GitHub, Azure DevOps and Bitbucket. One token where Worca runs is all
it needs. Each git call and each REST request gets the credential for its own host, one call at a time;
agents never get it, in any guardrail set.

## What works

- **Create PR.** A finished run's **Create PR** pushes the branch and opens a GitLab merge request over
  the REST API (v4). **Open as draft** opens it as a draft (the title is prefixed `Draft: `). When the
  source branch already has an open merge request into the same target branch, Worca reuses it instead of
  opening a second one. The base-branch checks run first, as on GitHub: a base the base remote does not
  have is refused before anything is pushed. The merge request opens at
  `<web base>/<namespace>/<project>/-/merge_requests/<iid>` and the run page shows it as `MR #<iid>`.
- **A same-instance fork → upstream merge request.** When the branch is on a fork of the base project on
  the same GitLab instance, the merge request is opened against the base project itself (both project ids
  are resolved first, never guessed).
- **Clone.** **Add project → Clone from URL** takes a GitLab repository URL, a nested namespace included
  (shapes below). The user name GitLab's **Clone** button puts in the URL (`https://oauth2@gitlab.com/…`)
  is dropped.
- **Fetch and sync**, including the `worca-metrics` and `worca-policy` branches on a GitLab `origin`, when
  git is installed where Worca runs.
- **Team metrics merge dates.** Runs whose branch became a GitLab merge request get its creation and merge
  dates, so Shipped, In review and lead time work. The metrics slug is host-prefixed and keeps the whole
  namespace (`gitlab.com/group/subgroup/project`). The token needs `read_api` or `api`.
- **Watch PR**, Resolve and the merge-request row on the run page and in History, as on GitHub
  ([below](#watch-pr)). CI statuses, merge conflicts, review threads (GitLab discussions), fix runs,
  replies and merge-request comments all work.
- A merge request merged reads **Merged**; one closed without merging reads **Declined**.

## What does not work (yet)

- **Merge requests between two GitLab instances.** A branch on one instance and a base repository on
  another is refused before anything is pushed: *GitLab merge requests cannot cross GitLab instances: the
  branch is on `<push host>` and the base repository is on `<base host>`. Push the branch to `<base
  remote>` instead.* Push to the base repository instead. A fork on the same instance works (above).
- **A self-managed instance that is not in `WORCA_GITLAB_HOSTS`.** Worca does not treat it as GitLab: the
  remote is an unknown host, so it is handled like an ordinary GitHub one. **Create PR** runs `gh` (with `gh`
  signed in it fails with *GitHub pull request failed: …*; without `gh` the dialog says *GitHub CLI (gh) is not
  available*), a chat chip on its merge request keeps its plain reference (no title), and team metrics lists
  the repository as unsupported (no merge dates). **Clone from URL** is not gated by that list: the host is
  cloned as an ordinary repository, so a nested namespace answers *the URL must name one repository, like
  https://github.com/owner/repo* and a private repository fails with *GitHub refused the credential: check the
  token or that the App is installed on this repository*. Add the host to `WORCA_GITLAB_HOSTS` for GitLab
  behaviour. `gitlab.com` needs no entry; `WORCA_GITLAB_API_BASE` refines the base for an allow-listed host
  and never allow-lists a host by itself.
- **"Push as me."** It is GitHub-only. `WORCA_GH_AS_PERSON=required` does not refuse a GitLab push; the
  push uses the deployment's GitLab token.
- **A GitLab issue as a chat scope link.** A GitLab merge-request link in a No-project chat switches the
  chat to its repository; a GitLab issue link (`…/-/issues/<n>`) is ignored: nothing switches and no scope
  card appears.
- **A GitLab issues task source.** A GitLab issue is not a task source; the task sources stay GitHub
  Issues and Azure Boards.
- **Marketplace publish to GitLab.** A GitLab marketplace is refused with *not a GitHub or Azure DevOps
  repository*.
- **The `Closes #N` line in the merge-request description.** It is GitHub-only: a merge request opened for
  a run that came from a GitHub issue adds no `Closes` line, as on Azure DevOps and Bitbucket.

### "Create PR" with only a GitLab token

The History list does not know a row's remote, so it offers **Create PR** whenever *some* pull request
host is available: `gh` is signed in, or an Azure DevOps, Bitbucket or GitLab token is set. The Ship-it
dialog then names the forge of the chosen base remote and says what is missing before anything is pushed.
With `gh` and no GitLab token, a GitLab project's dialog says *GitLab is not configured: set
WORCA_GITLAB_TOKEN (a personal access token with the api scope) where worca runs*. With a GitLab token and
no `gh`, a GitHub project's row still shows **Create PR** and its dialog says *GitHub CLI (gh) is not
available*. A base remote that is not a GitHub, Azure DevOps, Bitbucket or GitLab remote (an unknown host,
such as a self-managed GitLab outside `WORCA_GITLAB_HOSTS`) goes through `gh`: with `gh` signed in the create
fails with *GitHub pull request failed: …*.

## Setup

1. Create a **personal access token** in GitLab (**User settings → Access tokens → Add new token**), or a
   group or project access token. Grant:

   | Use | Scope |
   | --- | --- |
   | create, update, comment and reply on merge requests (`WORCA_GITLAB_TOKEN`, or the write token) | `api` |
   | metrics, Watch PR reads and reading merge requests (the read token) | `read_api` |
   | git clone, fetch and push | `read_repository`, `write_repository` |

2. Set it where Worca runs, and restart Worca:

   | Variable | Meaning |
   | --- | --- |
   | `WORCA_GITLAB_TOKEN` | one token for clone, fetch, push and merge requests |
   | `WORCA_GITLAB_READ_TOKEN`, `WORCA_GITLAB_WRITE_TOKEN` | a read/write pair; either one switches to split mode. Reads use `READ` (else the single token), writes use `WRITE` (else the single token); the reads inside a write (the reuse lookup, project ids, the Draft title) use `READ` when set, else `WRITE` |
   | `WORCA_GITLAB_HOSTS` | the self-managed GitLab host(s) to treat as GitLab, comma-separated (e.g. `gitlab.example.com`). `gitlab.com` needs no entry; hosts not listed are left alone |
   | `WORCA_GITLAB_API_BASE` | the API base of a self-managed instance served under a sub-path, e.g. `https://gitlab.iliyans.net/gitlab/api/v4`. It refines the base for an allow-listed host and never allow-lists a host by itself |

   The same rules as GitHub's `GH_TOKEN` / `WORCA_GH_READ_TOKEN` / `WORCA_GH_WRITE_TOKEN`. Git gets the
   token through a credential helper scoped to `https://<host>`; REST calls send it only to that host's API
   base (`PRIVATE-TOKEN` for a GitLab token family — GitLab resolves that header for the PAT-backed `glpat-…`
   personal access token and `glsoat-…` service-account token; deploy (`gldt-…`), job (`glcbt-…`), runner and
   trigger tokens are not REST access tokens and are refused under either header — and `Authorization: Bearer`
   for a token of no family, i.e. a genuine OAuth token). Use a `glpat-…` personal access token for merge
   requests.
   Container: [docker.md](docker.md). Railway: [deploy-railway.md](deploy-railway.md).

**The token never reaches a spawned child.** `WORCA_GITLAB_TOKEN`, `WORCA_GITLAB_READ_TOKEN`,
`WORCA_GITLAB_WRITE_TOKEN`, `WORCA_GITLAB_GIT_TOKEN` and `WORCA_GITLAB_API_BASE` are stripped from every
spawned child — agent, terminal, script and action — by the chain `actionBaseEnv`
(`src/core/actions/spawn.mjs`) → `stripHostCredentials` (`src/core/host-credentials.mjs`) →
`stripGitlabCredentials` / `stripGitlabApiBase` (`src/core/gitlab-credential-keys.mjs`), the same boundary
as the other forge tokens. Agents and scripts reach that same `stripHostCredentials` directly, through
`composeSpawnEnv` (`src/core/engines/spawn.mjs`) and `scriptBaseEnv`
(`src/core/graph/script-runner.mjs`); a terminal reaches it through `actionBaseEnv` (`terminalEnv`,
`src/core/terminal/context.mjs`), and so does every action. `WORCA_GITLAB_GIT_TOKEN` is the internal per-call
helper variable, not operator configuration; the raw `WORCA_GITLAB_API_BASE` is stripped from every spawn,
and only a sanitised, credential-free base may be given back to an engine adapter's MCP child. So a run's
git access works through worca's own per-call helper — `withGitlabToken` / `gitlabEnv` in
`src/core/gitlab-credentials.mjs`, a credential helper scoped to `credential.https://<host>` — or the
machine's git credential manager, never through the inherited environment. `WORCA_GITLAB_HOSTS` is
deliberately **not** stripped: children may need the allow-list, and it holds plain host names, not a
secret. (This is about spawned children; some server-side local git calls do not go through those
wrappers.)

Without a token, a call that needs one fails with *no GitLab credential: set WORCA_GITLAB_TOKEN where worca
runs*.

`worca doctor` prints a `GitLab:` line saying which of `WORCA_GITLAB_TOKEN`, `WORCA_GITLAB_READ_TOKEN`
and `WORCA_GITLAB_WRITE_TOKEN` are set and which self-managed hosts `WORCA_GITLAB_HOSTS` allow-lists; it
never prints a token value.

**Tokens expire or get revoked.** When one does, merge-request calls fail with *GitLab refused the
token (expired, revoked, or missing a scope)* (a push runs through git and fails with *git push failed:*
followed by git's own message); any other API error answers *GitLab `<status>`:*
followed by GitLab's own message, a refused clone says *GitLab refused the credential: check
WORCA_GITLAB_TOKEN (a personal access token with the api scope) and that it can see this repository*, and
the team metrics page says *GitLab refused the token in `WORCA_GITLAB_TOKEN`: check that it has not
expired and has the api scope.* Without any token, team metrics say *Merge dates for GitLab repositories
need a token: set `WORCA_GITLAB_TOKEN` (api scope) where worca runs.*, and clone works for public
repositories only.

**A project with merge requests disabled is not a token problem.** GitLab answers 403 on every
merge-request endpoint of such a project, so a valid token looks refused. Creating or reading one there
instead fails with:

    Merge requests are disabled on this project (<web_url>): enable them under the project's Merge request settings.

and creating one as a user who may not (the project reports `can_create_merge_request_in: false`) fails with:

    This token's user cannot create merge requests in this project (<web_url>): check the user's role and the project's Merge request settings.

The generic *GitLab refused the token (expired, revoked, or missing a scope)* message is kept for a 401,
and for a 403 on a project that does allow merge requests. Creating one surfaces the refusal through the
run's pull-request error (*GitLab pull request failed: …*); reading one surfaces through Watch PR and the
team metrics page's *GitLab did not answer for some pull requests: …*.

## Repository URLs

Every spelling below is the same repository to Worca:

| Remote | Notes |
| --- | --- |
| `https://gitlab.com/group/project.git` | the canonical form |
| `https://gitlab.com/group/subgroup/project.git` | a nested namespace; the owner is `group/subgroup` |
| `https://gitlab.iliyans.net/gitlab/group/project.git` | a sub-path install (host in `WORCA_GITLAB_HOSTS`, `WORCA_GITLAB_API_BASE=https://gitlab.iliyans.net/gitlab/api/v4`): the `gitlab` install path is not part of the namespace, so owner is `group` and repo is `project` |
| `git@gitlab.com:group/project.git` | ssh |
| `ssh://git@gitlab.com:2222/group/project.git` | ssh over a custom port |

Names are compared case-insensitively. Worca's own git calls are https; an ssh remote pushes with your
ssh agent, as for GitHub. **Clone from URL** takes https only (a password in the URL is refused with *the
URL contains credentials; remove them and set WORCA_GITLAB_TOKEN where worca is deployed*), and clones from
`https://gitlab.com/<namespace…>/<project>.git` (and a sub-path install's
`https://<host>/<prefix>/<namespace…>/<project>.git`).

**Egress.** With the container's egress allowlist, add `gitlab.com` (and your self-managed host, if you
use one) to `WORCA_EGRESS_ALLOW`.

**Merge-request URL spelling.** Worca records and opens the canonical form above (`<web base>/<namespace>/<project>/-/merge_requests/<iid>`).
Team metrics also reads a recorded URL written without a sub-path install's prefix and normalises it to the
same slug; the Watch PR gate, chat scope links and chat chips expect the canonical prefixed URL.

## Watch PR

Watch PR works the same on a GitLab merge request as on GitHub (see [UI levels](ui-levels.md)). These are
the GitLab sources it reads:

| GitHub | GitLab |
| --- | --- |
| A check run or commit status on the PR head | A **commit status** on the merge request's source branch head. A status whose `target_url` names a CI job (`/-/jobs/<id>`) is a check with a readable trace; other statuses are checks by their own name. |
| Required (branch protection) | Nothing is required, so every status counts |
| The failed job's log | The CI job's trace (`/projects/<p>/jobs/<id>/trace`), the last 200 lines |
| The base head's checks | The commit statuses of the target branch's tip, read only when a head status has failed |
| Behind the base (`compare`) | The merge request's `diverged_commits_count` (the commits on the base the head lacks) |
| Merge conflicts | The merge request's `detailed_merge_status` (`conflict`) or `has_conflicts` |
| A review thread | A **discussion**: its notes (system notes skipped), resolved when every note is resolved. In a private or internal project every commenter counts as a member; in a public one only the merge request's author and its listed reviewers do. A bot never counts. |
| A "changes requested" review | Nothing: GitLab has no changes-requested state, so no review trigger fires and the checks line shows no review decision |
| A pull request-level comment | A merge request note that is not part of a discussion, from a login on the project's trusted-reviewers list |
| Reply on the thread | A reply in the discussion (`/discussions/<id>/notes`) |

**Poll budget.** The watcher polls each watched merge request every minute, about 7 requests a poll: the
merge request, the source and target branch heads, the head commit's statuses, discussions, notes and the
project's visibility (the statuses, discussions and notes listings are each paged up to 5 pages of 100, so
a poll worst-cases at about 19 requests). That is about 420 requests an hour per watched merge request
when every listing fits on one page, and about 1140 an hour in the worst case, plus the target branch's
statuses when a head status failed and a job's trace when a fix run reads a failed log. A rate limit (429)
pauses every watch, on every host, for the `Retry-After` (at least a minute).

**Token scopes.** Reading the merge request, checks, discussions, notes, the base head and job traces
needs `read_api` (or `api`). Creating, updating, commenting and replying need `api`.

## Verified against

A first live check against a self-managed instance (`gitlab.iliyans.net`) confirmed the merge-request
create and read path, and found that a project with merge requests disabled answers 403 on its
merge-request endpoints — which is why those refusals name the project rather than the token. The merge-request
client and Watch PR were otherwise exercised against a scripted REST host (a fake fetch, never the network),
for `gitlab.com`, a self-managed host and a sub-path install; the URL spellings, clone planning and the
credential boundary were exercised with real git and the test suite. A second pass over a live project
should still confirm GitLab's `detailed_merge_status` values, the commit-status listing and the
project-visibility read against the instance's version.
