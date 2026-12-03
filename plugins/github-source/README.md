# github-source (worca-cc plugin)

Pull tasks from GitHub Issues into worca-cc's New Pipeline, and write results
back as an issue comment (optionally closing the issue).

## Install

    worca plugin install github-source

## Auth

The `token` config field is **optional** (stored in
`~/.worca-cc/plugins/github-source/data/secrets.json`, mode 0600, never in the
DB). Any of:

1. A fine-grained PAT on the repos you want to pull from (github.com/settings/personal-access-tokens) with
   **Issues: Read and write** (needed to export; reading alone takes **Issues: Read**), **Metadata: Read** and, for the
   issue types of an organisation, **Issue types: Read** (an organisation's types are read from `/orgs/{org}/issue-types`;
   without the permission the Issue type picker is simply not offered).
2. Environment indirection — set the field value to `{"$env":"GH_TOKEN"}` and
   export `GH_TOKEN` in the worca server's environment; the token never touches disk.
3. Leave it blank. The connector then runs `gh auth token` and uses whatever
   account the GitHub CLI is logged in as — the same identity the `gh` CLI
   uses on this machine. It works under the connector's scrubbed env because
   `PATH` finds the binary and `HOME` finds `~/.config/gh` (and the OS keyring).

Blank is the least setup and the **most** privilege: a `gh auth login` token
typically carries `repo`, `workflow`, `read:org` and `gist` across every repo
your account can reach, where option 1 grants Issues on named repos only. Prefer
a PAT wherever the extra scope matters. Blank also means one identity for all
profiles — two profiles pointed at different accounts each need their own token.

If the CLI is missing or logged out, ops fail with an `auth` error naming `gh`'s
own stderr; nothing silently falls through to an anonymous request.

Verify with "Test connection" in the settings UI, or:

    worca plugin exec github-source github validateConfig

## Config

| key | type | default | meaning |
|---|---|---|---|
| token | secret text | — | GitHub token; blank falls back to `gh auth token` (see Auth) |
| closeOnComplete | select yes/no | no | the old setting: once **Ticket updates** is saved (Labs flag `ticketUpdates`), Worca no longer uses it. Until then: close the issue (`state_reason: completed`) when a run finishes successfully |

## Ticket updates

With the Labs flag **Ticket updates** on, Worca decides what a finished run does to its issue (Marketplace › Installed ›
GitHub Issues › Settings › **Ticket updates**). A repository is a project (`owner/repo`): **Projects you work on** picks
repositories, and New run's **Repository** list shows only those. The plugin answers `capabilities()` with
`ticketUpdates: true` and:

- **listProjects** — the Repository input's list (the 100 repositories updated last), each with its name for the chips.
  `listRepos`, its old name, still answers.
- **listStatuses** — the same three for every repository: Open (to do), Closed (done) and Closed as not planned
  (cancelled). An issue closed as a duplicate counts as cancelled. Projects (v2) status fields are not used.
- **legacyMove** — what **Close issue on completion** means (Yes: Any Done status), so the section starts from it.
- **reportResult with a move** — the issue changes first, then one comment: the run summary, its links, and a last line
  saying what happened. **Any Done status** closes an open issue as completed; a closed issue stays as it is (one closed as
  not planned is never turned into completed). A rule may also pick Closed as not planned, or Open to reopen. Last lines:
  - `Moved to Closed.` / `Moved to Closed as not planned.` / `Moved to Open.` / `Already in Closed as not planned.`
  - `Not moved: GitHub refused the move to Closed: <GitHub's message>.` — a 4xx other than 401, 429 and a rate limit;
    `GitHub gave no reason` when GitHub sends no message.

  In every case above the comment is still posted. A refused token, a rate limit, a server error (5xx), a network error or a
  timeout fails the write-back, so it can be tried again.

Until Ticket updates is saved, write-back works as before: a comment, and with `closeOnComplete: yes` the issue is closed.

## Import and export (Requirements)

With the plugin installed, Requirements can start a feature from an issue (**New feature › From a ticket…**), add an
issue's files to a feature, and export a feature's spec to an issue (**Export ▾ › Export to GitHub…**). The plugin answers
`capabilities()` with `import: true`, `export: true` and a repository for a project (`octo/shop#12` is an issue key).
Import never changes the issue.

Import ops (read only):

- **importOptions** — the repositories to pick from: the token's, or with `only` just the ones Worca covers (the github.com
  remotes of the project's or workspace's checkouts), each read with `GET /repos/{slug}`; one the token cannot read is left out.
- **searchTickets** — a pasted link, `owner/repo#12` or `#12` finds that one issue in any covered repository; else the newest
  issues of the chosen repository (open only on request), or the search API's matches for the words. Pull requests are left out.
- **linkKey** — the issue key a github.com issue link names, without a call.
- **importTicket** — the issue's title, body, newest 50 comments, its **Fields** (labels, assignees, milestone and issue type;
  only those with a value) and its files. The criteria come from an "Acceptance criteria" heading in the body (the host reads
  that section) or else from the body's task-list checkboxes outside code fences (at most 30).
- **attachmentAccess**, **downloadAttachment** — can each file be read now, and one file to disk.

Export ops (the issue changes only here):

- **exportOptions**, **exportFields** — the repositories as import lists them, the issue types of the repository's
  organisation, and the labels, assignees, open milestones and issue type a write may set, each read fresh (at most 10 pages of
  100; a longer list is marked cut and is not checked).
- **createTicket**, **updateTicket**, **commentTicket** — an update rewrites the body and sets the picked values, an empty pick
  clearing the field; it never changes the title, the state, or labels and type that were not picked. A value that is not in a
  freshly read list is refused with a message and nothing is written. A new issue carries a hidden `<!-- worca-export:… -->`
  line at the end of its body so a create whose answer was lost can be found again.
- **ticketState**, **findTicket** — the issue's body fingerprint (to notice an edit made in GitHub) and a lookup of a lost
  create among the repository's 30 newest issues.
- A 403 on a write is answered as a denial naming the permission to grant; a 404 on a write to an issue the token can read is a
  denial too; a body over 65,536 characters (the limit the connector declares) is answered as too long.

Files come from the `body_html` of the issue and its comments (asked for with the `full+json` media type), because a private
repository's files are signed, short-lived links: every read of a file reads the issue again. Only GitHub's own upload hosts
(`user-images.githubusercontent.com`, `private-user-images.githubusercontent.com`, `github.com/user-attachments/…`,
`github.com/<owner>/<repo>/files/…`) are listed, at most 50 per issue, and at most 3 redirects are followed. The token is
only ever sent to `api.github.com`: a file host or a redirect never receives it.

Known gaps:

- A non-image file in a private repository shows as "forbidden": GitHub does not serve it to a token, so Worca cannot read it.
- A lost-create marker that a person edited out of the issue is not found after the two-minute grace period, so the next
  export makes a second issue.
- An update that crashes between the issue update and the link save leaves the link behind; the next update says the issue was
  edited in GitHub.
- An export sends no priority and no `worca-FEAT-7` label: the issue's labels are the ones picked in the Labels picker.

## Filter micro-syntax

`assignee:@me state:open label:bug label:api` — `@me` resolves to the token's
login (cached after Test connection); unknown tokens are ignored; free text in
the task browser searches titles client-side.

Pasting an issue reference into the search box skips the Filter and fetches
that one issue, whatever its state or assignee: a full URL
(`https://github.com/owner/repo/issues/123`), `owner/repo#123`, or `#123` /
`123` against the selected repo. A pull request or a missing issue shows no
results.

## Publishing

This directory (`plugins/github-source` in the worca-cc repo) is the source of
truth AND the distribution point: the worca-cc repo is itself a plugin
marketplace (see the root `worca-cc-marketplace.json`), registered by default
in every worca-cc install. Users get this plugin from Marketplace → Browse, or:

    worca plugin install github-source
