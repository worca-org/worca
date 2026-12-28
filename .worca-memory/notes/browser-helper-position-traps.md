---
name: browser-helper-position-traps
description: Read before you look at a changed page once in Chrome, or measure positions, "is it on screen" or repeated clicks with test/helpers/browser.mjs
paths: test/helpers/browser.mjs, test/helpers/app-in-chrome.mjs, ui/public/**/*.css
updated: 2026-12-28T11:29:57.717Z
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

**A one-off look at a page needs no script of its own.** Write `test/look.worcatmp.test.mjs` on `useAppInChrome()` (`test/helpers/app-in-chrome.mjs`)
and run it with `npm test -- <file>`: home, port, mock server and Chrome are then all throwaway. Delete the file afterwards.
- A state the server cannot give yet (a refusal, a question) comes from replacing `window.fetch` in the page for that one address; let every
  other address through.
- `jsonFetch(method, url, null)` sends no body, `{}` sends one: a helper that repeats a request must keep "no body" on the first try, else
  `pages-refused-change` goes red.
