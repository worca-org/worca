---
name: node-preload-traps
description: Read before a tool or test preloads code into node processes (registerHooks, --import, --require, NODE_OPTIONS), or when WORCA_DOM_SEARCH=compare prints DIFF li
updated: 2026-12-26T14:46:45.684Z
author: Denislav Prinov
---

Found 2026-12-26 while building `tools/dom-search/`. All green on Node 26 alone; CI also runs 22.19.0 and 24.

**1. A `registerHooks({ load })` hook breaks `import 'jsdom'` on Node 22.19.0**, even one that only calls `nextLoad`: "request for './fallback/encoding.js' is not in cache".
With a load hook, an ES module import of a CommonJS package takes another path there, which cannot `require()` an ES module. A `resolve` hook alone is fine. Returning
`source: null` is refused on 22, 24 and 26. To change a CommonJS file's source, wrap `Module.prototype._compile` for that one filename (real path).

**2. `--import` in `NODE_OPTIONS` changes how every child starts**: Node then runs a CommonJS main through the ES module entry, so crash texts differ
(`Error [ERR_MODULE_NOT_FOUND]` for `Error: Cannot find module`). It turned `test/exec-env-docker-egress.test.mjs` red.
`--require="<path>"` loads ES modules too (22.12 and later, no top-level await) and leaves the child's start alone. Write the path with `JSON.stringify`.

**3. Two copies of a preload can meet in one process** (a runner started inside a test inherits the outer `NODE_OPTIONS`): make a source patch leave patched text alone.

**Verify:** `npm install --prefix <scratch>/n22 node@22.19.0`, then `<scratch>/n22/node_modules/.bin/node tools/test.mjs <page test>`; and run the test files that
`git grep -lE "spawn(Sync)?\(process\.execPath"` lists (165 files, ~3 min at 5 workers): page tests alone hide point 2.

**4. A `DIFF` line of `WORCA_DOM_SEARCH=compare` is not proof against the fast lookup.** `@asamuzakjp/dom-selector` (10.0.5 and 10.0.10) misses matches when a chain starts at
or above the asked element (`list.querySelector('#list .item')` is null), for class case without a doctype, and for `[TYPE=…]`. Chrome agreed with the fast lookup in 676
of 676 differing fuzz answers. A test row that compares with the library asks such chains of `document`. The library also returns
`:first-child ~ :not(.a) > :not(.a)` out of document order.

**5. Compare mode fails (exit 1) when it compared nothing**, so also for an untested jsdom version: set `DOM_SEARCH_JSDOM` first, then compare.

**6. Green page tests and 0 DIFF lines do not prove that the parser refuses bad CSS**, because no page test holds a bad selector. The first version answered
`[tabindex=-1]`, which browsers refuse. After a change of `tools/dom-search/parser.cjs`, fuzz it against the library in a plain node process (no `NODE_OPTIONS`;
`implForWrapper`, `_ownerDocument._getDOMSelector()`): mutate one or two characters of real selectors, with `- " \r \f \0 U+00A0 U+FEFF` and an emoji in the alphabet, over the
page AND `template.content`, and look for "answers while the library throws". The parser must refuse what it is not sure of.
