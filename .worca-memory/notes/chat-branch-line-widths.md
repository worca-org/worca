---
name: chat-branch-line-widths
description: Read before changing how the chat run proposal card's branch line shares its width (run-proposal.css .ask-rpc-src, .ask-rpc-feat, the picker's tip host) or its
paths: ui/public/chat/run-proposal.css, ui/public/chat/run-proposal-view.mjs, tools/verify-chat-layout-cdp.mjs
updated: 2026-12-01T09:38:11.798Z
author: Denislav Prinov
---

Measured on 2026-12-01 in headless Chrome, while fixing web UI review 2, major 3.

**Sizes**
- The branch line is 614 px wide at 1280, 288 px in a 390 px window and 257 px in the 360 px side column.
- Fixed costs on the line:
  - the git icon, 14 px;
  - 4 gaps of 6 px (the empty `.ask-rpc-need` span is a flex item too);
  - the arrow, about 7 px.
- The picker face's own parts take 39 px: padding 2×10, gap 5, the ▾ 12, border 2.
- Mono 12 px is 7.2 px per character, so `1ch` floors are exact for ASCII branch names.

**Trap: caps do not protect a short name.**
- With every part at `flex-shrink:1`, each part shrinks in proportion to its flex BASE size.
- A 50-character generated feature therefore takes the line, and a short source shrinks to nothing (`main` became
  `i ▾`, 0.9 px).
- The 30% and 55% `max-width` caps limit only the long names.

**What holds:**
- The feature gives way first: `flex:1 1000 auto`.
- It stops at its tail: `min-width: calc(var(--rpc-tail) * 1ch + 1px)`. The painter sets `--rpc-tail` to `branchTail(to)`.
- A picked line gets no floor (`min-width:0`).
- The feature has `overflow:hidden`, so it clips inside the line.

**Geometry limits (not bugs):**
- At 360 px, a long pick and a long feature cannot both keep their tails. The pick has its 55% (141 px) and a
  14-character tail, and the feature has a 16-character tail. The pick wins, and the feature clips.
- Before a pick, `Pick a source branch` shows about 11 characters beside a 13-character feature tail.
- Before the fix, the feature's tail painted 8 to 22 px past the card there. No check caught it.

**Equivalent mutants:** `flex-shrink:0` on the plain source or on the picked host. Beside the feature's 1000, the
source loses under 0.5 px either way, and both stayed green in the sweep. Do not add them back. They also force an
overflow once the feature is at its floor.

**Proof traps (`tools/verify-chat-layout-cdp.mjs`):**
- `TIP()`'s `srcTail` reads only `.note-mid-tail`. It passes while the visible head is squeezed, so measure the head too
  (`SRC_SEEN`).
- `getBoundingClientRect` ignores overflow clipping. To ask whether anything paints past the line, clip the tail's
  right edge by its `overflow:hidden` ancestor (`featInside`).
- A whole run takes about 1 minute. A mutant sweep (edit, run, restore) costs about 1 minute per mutant. Never edit the
  file it mutates while it runs: its restore writes over your edit.
