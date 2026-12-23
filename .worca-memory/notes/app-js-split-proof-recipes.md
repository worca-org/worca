---
name: app-js-split-proof-recipes
description: Before moving code out of ui/public/app.js or ask-panel.mjs into a feature module, writing a fake-host test for one, or claiming in a row's name or a report tha
paths: ui/public/**, test/ui-*-modules.test.mjs, test/chat-*.test.mjs, test/requirements-*.test.mjs, test/helpers/fake-host.mjs
updated: 2026-12-23T03:33:56.765Z
author: Denislav Prinov
---

Found 2026-12-22/23 on the split of app.js (43,071 to 18,976 lines, 69 modules). Beside [[module-move-plan-traps]] and
[[deleted-test-covered-elsewhere]].

**A row's name can claim a guard the row never tests, with every sweep green.** "Each row has a break that turns it red" says nothing
about the claim in its name. Twelve of 175 rows had to be made stronger after breaking the exact line behind the claim. How they passed:
- the overtaken answer was a GOOD one, and painting it twice looks the same. The guard shows only when the overtaken answer FAILS
  (a message about a preset or a harness nobody looks at). Hold a lost answer, not only a good one.
- the thing that must not happen could not happen anyway: "hears no resize" with the calendar still `hidden`. First check that the same
  event does something while the page is open.
- a listener or timer left behind has no visible effect. Count them: `page.listeners(node)` in `test/helpers/fake-host.mjs`, or
  `t.mock.method(globalThis, 'clearInterval')`.
- a removed "one at a time" guard made the row wait for ever: `await` of the second press reads as a hang (300 s in the runner, or fewer
  rows and no `not ok` with `--test-force-exit`). Do not await that press; compare the number of rows with the file's.

**Which guards does a test hold?** A removed guard shows only where it fires. Run each app test once with `NODE_V8_COVERAGE`, keep the files
where the guard's `return` ran, and break it against those only (385 files: 9 minutes, then about 180 runs in place of 58,000). About half
of the late-answer guards of app.js (73 of 152) are held by no test. Break in memory: `registerHooks({ load })` from `node:module` in an
`--import` file swaps the text of one module, so nothing in the worktree changes. A broken guard can loop for ever at full CPU:
give the runner a time limit of its own.

**Is a moved guard still alive?** Its text can be the same and compare with a frozen copy. Two scans settle it: every changing `let` of
app.js handed to a module is a getter in `deps`, and no `const { x } = module` takes a name the module assigns again.

**Fakes go quiet when `fetch(url)` becomes `jsonFetch` / `jsonResult`:** they send an explicit `method: 'GET'`. A fake that
spots a read by `!opts.method` or `!opts` answers nothing (red) or counts nothing (green for the wrong reason). Write `(opts?.method || 'GET') === 'GET'`.
In jsdom `addEventListener(..., { signal })` refuses Node's own signal: make it with `new window.AbortController()`.

**The same change loses the `catch` of an unreadable body.** `await r.json()` threw on a cut-off 200 and the old code went to its error
path; `jsonResult` answers `{ ok: true, data: {} }`, which reads as "there are none". Five moved readers had it after 0 differences in
the side-by-side walk: held run groups dropped ("This group no longer exists"), comment cards emptied, an answer without its list
cached for good. For each list or lookup compare the old `catch`, then ask for the field (`ok && Array.isArray(data.groups)`) before
painting or caching. Pin it with `CUT_OFF` of `test/helpers/fake-host.mjs` after a good answer. A lost READ also needs its method:
`refusalText(status, data, 'GET')`, or the person is told to check what was changed.
A lost WRITE needs a title that claims nothing: `failedTitle(statusOrError, 'Not saved', 'It may not have been saved')` (action-errors.mjs).
It knows a lost answer by `status: 0` or by the words of http.mjs. A wrapper that rethrows `new Error(text)` or returns
`{ error: 'network error' }` makes it a refusal again (about 200 sites had one or the other).
Such a guard reds app tests whose fake leaves the list out: `shared-app-boot.mjs` answers any unknown address with `{ projects: [], … }`,
which used to WIPE the groups of the row before. Make the fake answer `{ groups: [] }` as the server does, and run every `useSharedApp`
file: the files that name the changed module do not show it.

**Old and new app.js side by side:** one mock server with a scratch home, two Playwright pages, one of them with `route.fulfill` giving
the old `app.js`. Compare the text per address, then the text and the refused writes per button press; load the page again only when it
did not come back to its first state (an hour otherwise). A difference that shows in BOTH directions is a race the app already had:
model and project names that arrive after the page was painted, and `historyKeyForRun` giving a new project run a workspace's key.

**A sweep that says "red" can be red for the wrong reason** (ask-panel split, 2 of 114). A break that is no valid code, or a row that hangs until
the time limit, ends with exit 1 as well, and one of the two hid a guard no row held. Print the number of tests and the name of the failed row
per break: `tests 1` with a file path for a name, or no number at all, proves nothing.

**A ticket guard (`gen === st.loadGen`) is not pinned by "ask A, then B".** The code behind it often checks the id as well (`wantThread !== id`), so
the row stays green without the ticket. Ask the SAME id twice, let the first fail and the second answer.

**Late answers of a dialog module: one table row holds them all** (requirements-view split: 53 of 131 breaks were alive after good-looking
happy-path rows, 45 of them pinned by no older test either). Per case `[route, answer or refusal, how to get there]`: hold the route, close the
dialog, keep `[card.outerHTML, page.calls.length, dialog number]` of the detached card, release, compare. The call count catches a follow-up
request that no text shows. Keep the case names inside ONE `test()` with a fixed name: `tools/test-each-alone.mjs` refuses a file with generated names.

**Old and new in Chrome without Playwright:** a scratch script that takes the tree as an argument imports `<tree>/tools/lib/cdp.mjs`
(`createProof`, `startProofServer({ root, home, env, seed })`, `launchChrome` with the real HOME, `connectCdp`). Run it on the worktree and on a
`git archive HEAD` copy with `node_modules` linked, both at once (30 s). For the chat: `MOCK_SLOW` in the message with
`WORCA_MOCK_SLOW_MS: 2500`, or the reply is over before the second message can wait; the waiting list paints the newest first.
