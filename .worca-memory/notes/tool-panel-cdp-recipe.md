---
name: tool-panel-cdp-recipe
description: How to open each right-hand tool panel kind in a headless-Chrome proof, and the bar-height tokens the panel shares with the page.
paths: ui/public/terminal/terminal-pane.css, ui/public/tool-panel.mjs, tools/verify-tool-panel-head-cdp.mjs
updated: 2026-12-11T19:05:59.770Z
author: Denislav Prinov
---

Found aligning the tool panel's header lines (2026-12-11). No proof opened the panel before; this cost a research pass.

**Opening the panel's kinds in Chrome** (`tools/verify-tool-panel-head-cdp.mjs`, `npm run verify:tool-panel-head`):
- A chat's Terminal/Browser/Files icons are enabled only when the chat is pinned to a project. Seed it with
  `store.updateThread(id, { context: { projectKey } })` (`scopeFromContext` in `chat/scope-ui.mjs` reads it); a bare
  `createThread` chat gets `BLOCKED.noProject` and disabled icons.
- Click `.chat-page:not([data-host="dock"]) .chat-tool-icons .tool-icon[data-tool-kind="<k>"]`, then wait for
  `.term-pane.tool-panel:not([hidden]) .tool-body[data-kind="<k>"] <bar>`. Clear `localStorage['worca-cc.tools']`
  before each load for a clean panel (tabs of the project can still come back from the server).
- Design: `createDesign({kind:'web'})` before the server starts, then load `#design/<id>`: the app opens (creates)
  the design's own chat (`#chat/<tid>`); its Design icon then opens `.dz-stage-head` in the panel.
- Changes is NOT registered (app.js comments out `createChangesKind`; `ICON_SLOTS` has no `changes`): it cannot be
  opened in a browser. Terminal spawns a real shell in the mock server, so `.term-context` shows the cwd.
- First-bar sizes measured at 96f99ea78 (before the fix): `.term-context` 28.4px, `.tool-crumbs` 39px,
  `.tool-browser-bar` 41px. The strip was 40px.

**Bar-height tokens** (first `:root`, `shell/self-hosted.css`): `--topnav-h` 48px (`.topnav`, `.brand`, `.tool-head`)
and `--chat-head-h` 52px (`.chat-head`, `.dz-stage-head`, and the panel's first bars ONLY under `body.view-chat`; off
the Chat page they stay content-sized, so the run page's `.rd-bar` at y=101 is not missed by a pixel). Pins that read these heights:
`ui-topnav-shell`, `ui-sidebar-compact`, `ui-terminal-layout`, and `ui-chat-widgets-css` (the widget column's
`margin:52px ...` is checked against the head's height, resolved from `:root`). Changing either value moves the
widget column's margin too.

**The panel is shared by every host: measure its lines on each, not only the one the request names** (review cycle 1,
2026-12-11). The 52px first bars, applied globally, ended at y=100 beside a live run page at 1440, where `.rd-bar` (slide
layout: runs area 756px with the 460px panel; 12+28+12+1 under the 48px top bar) ends at y=101. That is a 1px step at
the panel's edge, worse than the old 20px gap. Probe: `POST /api/run {projectDir, prompt, workflowId:'wf_default',
mock:true}`, load `#running/<runId>`, click the run page's `.tool-icon[data-tool-kind="<k>"]`, then compare the
bar bottoms with every page element whose visible bottom border lies between y=50 and y=150. Page-specific heights
go under `body.view-<page>` (the pane is a child of `body`).

**A strip button on the tab's centre covers the hairline.** The 28px buttons sit at `margin-bottom:-1px` like the
tabs; `background-clip:padding-box` keeps a hover/pressed fill off the hairline. Any later rule on those buttons that
writes the `background` SHORTHAND resets the clip (use `background-color`).
