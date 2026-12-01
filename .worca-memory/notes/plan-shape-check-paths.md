---
name: plan-shape-check-paths
description: How the plan shape check reads repo paths (ranges, globs, the 200-key cap); read before writing or revising a plan's Decisions table or path citations
updated: 2026-12-01T12:01:00.361Z
author: Denislav Prinov
---

The deterministic shape check a plan passes before approval (`src/shared/shape/shape.mjs` `checkShape`,
`src/core/shape/grounding.mjs` `checkPaths`) failed a fully reviewed plan on path syntax alone (compact proposal card
v3, 2026-12-01, a whole plan-review cycle):

- **A line range is invisible.** `REPO_PATH_RE` matches `` `path` `` or `` `path:N` `` only. `` `ui/x.mjs:6703-6792` ``
  is not a path at all, so a Decisions row whose only citation is a range fails `grounded` ("cites no repo path").
  Every Decisions row needs one `` `path` `` or `` `path:N` `` (or "(new)" on the same line).
- **A glob is a missing file.** `` `ui/routes/*` `` fails `paths`. A directory (`` `ui/routes/` ``) is found.
- **At most 200 distinct `path:line` keys are grounded** (`GROUNDING_MAX_PATHS`); every key after the 200th counts as
  "not in the repo", even when it exists. Each `path:N` with a new N is its own key. Cite `` `path` `` once, then bare
  `` `:N` `` spans after it (a bare `:N` is not a path).
- `path:N` is found only when the file has at least N lines (files over 2 MB, e.g. `ui/public/app.js`, skip the check).
- "(new)" applies to EVERY path on its line, and only the exact token `(new)` counts: `(new; …` or "the file is new"
  elsewhere does not. Every line naming a new file needs it, a Green run line and a mutation-table row included.
- **Section titles drop the perspective.** The prompt lists headings as `Problem and goal (Product)`, but the check
  matches the bare title: `## 1. Problem and goal (Product)` fails `sections` ("Missing: Problem and goal …") while
  `## 1. Problem and goal` passes (slice 2 plan, 2026-12-01).
- A `|` inside a code span in a table row splits the cell; write "a, b or c" instead.
- `placeholders` reads code spans line by line: a backticked row name that wraps onto the next line leaves its
  `<img src=x onerror=…>` sample "outside code" and fails ("Placeholder … left in the plan"; v6 refine, 2026-12-01).
  Keep any `<…>` in a span that opens and closes on one line.

Run the real check before handing a plan on (`perspectives` from the prompt, `size: 'large'` for a large slice):

```js
const { checkShape } = await import(`${repo}/src/shared/shape/shape.mjs`);
const { checkPaths } = await import(`${repo}/src/core/shape/grounding.mjs`);
const grounding = await checkPaths(md, repo);
checkShape(md, { perspectives: ['product', 'architect', 'qa', 'ux', 'fit'], size: 'large', grounding }).items
  .filter((i) => !i.pass);   // each item is { id, label, pass, detail }: there is no `ok`, so `!i.ok` lists every item
```
A path inside a longer code span (`` `node tools/test.mjs test/x.test.mjs` ``) is not read as a path, so a Run line with
a new file passes without "(new)"; a span holding the bare path does not.
