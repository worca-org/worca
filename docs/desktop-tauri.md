# Desktop app in Tauri (trial)

`desktop-tauri/` is the [desktop app](desktop.md) in a Tauri window instead of an Electron one. It exists to compare
the two. It is not wired into CI and nothing ships it. Only the macOS arm64 build has been built and run.

Both apps use the same packaged server, the same pinned Node and the same page script (`desktop/preload.cjs`).
Only the shell around them differs: Rust and the system's web engine here, Chromium and Node there.

## Build it

Needs what the Electron app needs, plus Rust (stable).

```sh
npm ci
npm ci --prefix desktop-tauri
node desktop-tauri/build.mjs              # --app-only skips the .dmg, --reuse-stage keeps the last packaged server
```

The app and the `.dmg` land in `desktop-tauri/target/release/bundle/`. It is called "Worca Tauri" and has its own
app id, so it can sit beside the Electron app.

## Measured

2 January 2027, M-series Mac with 12 cores and a 120 Hz screen, macOS 15.7. Electron 45.2.3 against Tauri 2.13.1.
Both apps opened the same running Worca: 540 runs, about 4,700 chat messages. Medians of 9 starts and 3 page tours.

| | Electron | Tauri |
|---|---|---|
| Disk image | 264 MB | 145 MB |
| Installed app | 768 MB | 514 MB |
| of which the shell | 259 MB | 5 MB |
| Launch to first paint | 0.42 s | 0.36 s |
| Launch to a settled page | 2.0 s | 2.1 s |
| Memory after start | 481 MB | 326 MB |
| Memory after the tour | 1,035 MB | 441 MB |
| Processor while idle | 8% of a core | 4% of a core |
| Processor time for the tour | 58 s | 35 s |
| Open the longest chat (413 messages) | 0.14 s | 0.17 s |
| Longest freeze while it loads | 0.27 s | 0.44 s |
| Open Runs again | 0.13 s | 0.26 s |
| Open Workflows, Settings, Schedules | 0.03–0.07 s | 0.09–0.10 s |
| Scrolling | 120 frames/s | 60 frames/s |

- Memory is the physical footprint of every process the app causes, the system's WebKit processes included. The server
  is not in it: it is the same in both.
- WebKit draws at most 60 frames a second in an app's web view. Part of Electron's extra processor use is drawing twice
  as many frames.
- The screen was locked during the runs, so both apps were told to keep drawing while covered.
- The app attached to a running server. Starting its own adds the same server start to both.

## What it lacks against the Electron app

- **Pages in the browser panel.** WebKit's navigation check, as Tauri exposes it, does not say whether a link is in the
  page or in a frame. So an outside address in the panel should open in the browser instead. Read from the code, not tried.
- **Desktop notifications.** The web view offers the API, but the app has no code that grants it. Not tried.
- **The collapsed rail.** Tauri cannot move the traffic lights after the window opens, so they stay where the last
  start put them.
- **The Windows title bar and taskbar badge.** Windows and Linux get the system title bar, and Windows no badge.
- **The double-click setting of macOS.** A double-click on the top bar always zooms.
- **Starting hidden at login** relies on `--hidden`; it has not been tried.
