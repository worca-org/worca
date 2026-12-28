---
name: browser-helper-position-traps
description: Read before you measure positions, "is it on screen" or repeated clicks with test/helpers/browser.mjs
paths: test/helpers/browser.mjs
updated: 2026-12-28T04:04:03.542Z
author: Denislav Prinov
---

**`page.press()` scrolls the page.** It calls `scrollIntoView({ block: 'center' })` on the button first (`test/helpers/browser.mjs`), so
every rectangle, "is the message on screen" and screenshot after it shows a scroll position no person had. Seen 2026-12-28: a message read as
"below the fold at 1440 px" was on screen for a person who came by the link.
- Read `document.querySelector('main').scrollTop` at rest first and take the difference off, or click with raw `Input.dispatchMouseEvent`.
- A link to a card (`settings/general/<card>`) scrolls late: wait about 2 s after `page.open` before you take coordinates. Clicks at one fixed
  point before that landed on the next line and looked like "the order of the list changed".

**A server made with `http.createServer(mod.app)` has no `/ws`.** The page then never hears `settings-changed`, so "the page does not follow
another person's save" is the probe, not a defect. Listen with `mod.server`.
