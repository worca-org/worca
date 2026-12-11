---
name: plan-shape-check-paths
description: Writing, revising or judging a plan: how the shape check reads repo paths (ranges, globs, 200-key cap, (new)) and where a slice's cut-off requirements live
updated: 2026-12-11T06:27:41.512Z
author: Denislav Prinov
---

**Gone on the Shaper Rebuild line (checked 2026-12-11 at `095496445`):** neither `src/shared/shape/shape.mjs` nor
`src/core/shape/grounding.mjs` exists, so the recipe below fails with `ERR_MODULE_NOT_FOUND`; skip the run there
(`git ls-files src | grep shape/` first). The path-syntax rules apply only where those modules exist.

The deterministic shape check a plan passes before approval (`src/shared/shape/shape.mjs` `checkShape`,
`src/core/shape/grounding.mjs` `checkPaths`) failed a fully reviewed plan on path syntax alone (compact proposal card
v3, 2026-12-01, a whole plan-review cycle):

- **A line range is invisible.** `REPO_PATH_RE` matches `` `path` `` or `` `path:N` `` only. `` `ui/x.mjs:6703-6792` ``
  is not a path, so a Decisions row whose only citation is a range fails `grounded` ("cites no repo path"). Every
  Decisions row needs one `` `path` `` or `` `path:N` `` (or "(new)" on the same line).
- **A glob is a missing file.** `` `ui/routes/*` `` fails `paths`. A directory (`` `ui/routes/` ``) is found.
- **At most 200 distinct `path:line` keys are grounded** (`GROUNDING_MAX_PATHS`); every key after the 200th counts as
  "not in the repo", even when it exists, and each `path:N` with a new N is its own key. Cite `` `path` `` once, then
  bare `` `:N` `` spans after it (a bare `:N` is not a path).
- `path:N` is found only when the file has at least N lines (files over 2 MB, e.g. `ui/public/app.js`, skip the
  check).
- "(new)" applies to EVERY path on its line, and only the exact token `(new)` counts: `(new; ...` or "the file is new"
  elsewhere does not. Every line naming a new file needs it, a Green run line and a mutation-table row included.
- **Section titles drop the perspective.** The prompt lists `Problem and goal (Product)`, but the check matches the
  bare title: `## 1. Problem and goal (Product)` fails `sections`, `## 1. Problem and goal` passes (2026-12-01).
- A `|` inside a code span in a table row splits the cell; write "a, b or c" instead.
- `placeholders` reads code spans line by line: a backticked row name that wraps onto the next line leaves its
  `<img src=x onerror=...>` sample "outside code" and fails ("Placeholder ... left in the plan"). Keep any `<...>` in
  a span that opens and closes on one line.

Run the real check before handing a plan on (`perspectives` from the prompt, `size: 'large'` for a large slice):

```js
const { checkShape } = await import(`${repo}/src/shared/shape/shape.mjs`);
const { checkPaths } = await import(`${repo}/src/core/shape/grounding.mjs`);
const grounding = await checkPaths(md, repo);
checkShape(md, { perspectives: ['product', 'architect', 'qa', 'ux', 'fit'], size: 'large', grounding }).items
  .filter((i) => !i.pass);   // each item is { id, label, pass, detail }: there is no `ok`
```
A path inside a longer code span (`` `node tools/test.mjs test/x.test.mjs` ``) is not read as a path, so a Run line
with a new file passes without "(new)"; a span holding the bare path does not.

**A slice task's `Satisfies:` quote can be cut off.** A slice run of an approved outline (task header "This is one
slice of an approved outline") quotes each requirement's FIRST line only; one written as an intro plus a bullet list
stops at the colon (2026-12-01, compact proposal cards slice 2: "R-arch-6 Chats saved before this change show their
proposals in the new design without loss:", R-qa-6 the same). The slice's `task.md` port has the same cut text.
- Do not raise a cut-off requirement as a `requirement` concern, and do not guess its list.
- The full text is in the outline run's pipeline folder in the store:
  `<store>/pipelines/<date>-<outline-slug>-<id>/<outline-slug>-requirements.md` (decisions in
  `...-requirements-decisions.json`). Find it with `grep -rl "R-qa-6" <store>/pipelines/*/ | grep -v <this run id>`;
  it is the run whose slug is the outline's title (slice 1's run, e.g.
  `30-11-26-compact-run-proposal-cards-in-chat-76a0e74c`). It also holds requirement ids a later slice delivers
  (R-arch-1, R-arch-4, R-sec-2, ...), which slice plans cite as "delivered here in part".
