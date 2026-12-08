---
name: hidden-attribute-global-rule
description: Read before a plan adds per-class `[hidden]{display:none}` rules, or trusts an older note that says the app has no global [hidden] rule.
updated: 2026-12-08T06:57:20.642Z
author: Denislav Prinov
---

The assembled stylesheet DOES hide every `[hidden]` element, whatever its own `display`. The first part in
`ui/public/parts.json` is `shell/self-hosted.css`, and its line 4 is
`[hidden]:not([hidden="until-found"]) { display: none !important; }` (pinned by `test/ui-functional-css.test.mjs`).
So a hidden `.btn` (`display:inline-flex`) or `.ask-scope-btn` stays hidden with no twin rule of its own.

The team note `ask-ui-hidden-pins` (".btn is display:inline-flex and style.css has no global [hidden] rule: a hidden
.btn needs its own [hidden]{display:none;} twin") and older lines in `ask-panel-card-traps` are stale on this point. On
the "Designs in the Chat home" refine (2026-12-08, `b90ff1f09`) a plan added `:is(...)[hidden]{display:none}` rules
citing it, and two research lanes disagreed until the file was read. A new per-class `[hidden]` rule is dead CSS now;
a plan's "no dead CSS" review focus should drop it.

Exception that still holds: a jsdom test never loads `style.css` (app boots load no stylesheet), so only `hidden`
itself is observable there, never the computed `display`.

Separate trap seen on the same refine: `chat/chat-home.css` (parts.json :144) loads BEFORE `design/design.css` (:166).
A two-class home rule such as `.chat-feat-designs .dz-grid` loses to design.css's `.dz-designs .dz-grid` (also 0,2,0).
Before overriding a rule across parts, compare the two parts' order in `parts.json` and add a class when the other
part loads later.
