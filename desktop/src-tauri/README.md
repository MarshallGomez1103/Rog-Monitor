# ROG Monitor — Tauri shell (preview)

A Tauri 2 port of `desktop/main.js`. It reuses `desktop/renderer/` unchanged and the same
Python backend (`python -m rog_monitor --json-stream`). Electron stays the default shell.

## Build and run

```bash
# Fedora:  sudo dnf install webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel
# Arch:    sudo pacman -S webkit2gtk-4.1 libayatana-appindicator librsvg
# Ubuntu:  sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
cd desktop/src-tauri
cargo build --release
./target/release/rog-monitor            # --minimized starts hidden, backend paused
```

The repo root is found from `ROG_REPO`, then the bundled resources, then the source tree.
The backend runs with `<repo>/.venv/bin/python` when it exists, `python3` otherwise.

## How it maps to Electron

| Electron (`desktop/`) | Tauri (`src-tauri/src/`) |
| --- | --- |
| `preload.js` (`window.rog`) | `renderer/tauri-bridge.js` → one command, `rog_call(channel, args)` |
| `ipcMain.handle(...)` in `main.js` | `commands.rs` (`dispatch`), same channel names and reply shapes |
| `backend-bridge.js` | `backend.rs` + `telemetry.rs` (respawn, SIGSTOP when hidden, watchdog) |
| `priv-bridge.js` | `privb.rs` (helper allowlist, version gate, `pkexec` argv, validators) |
| windows, tray, close prompt, dialogs | `app.rs` |
| overlay geometry, MangoHud blocks | `overlay.rs` |
| fan curves/calibration IPC | `fans.rs` (same JSON store and helpers; no fan logic changed) |
| SMART cache, kill-process, music mode (zones, rainbow) | `smart.rs`, `procs.rs`, `music.rs`, `music_zones.rs` |

Events (`stats`, `backend-down`, `overlay-config`, …) are emitted to one window label and
the bridge listens on its own window, so the overlay never gets main-window events.

## Notes

- WebKitGTK's DMA-BUF renderer is turned off (unless you set
  `WEBKIT_DISABLE_DMABUF_RENDERER` yourself) on the NVIDIA proprietary driver and when
  there is no `/dev/dri/renderD*` node. Without a GPU it falls back to software GL and
  costs ~480 MB and ~40 % CPU more (measured under Xvfb).
- Overlay compatibility mode on KDE Wayland sets `GDK_BACKEND=x11` at startup and
  restarts the app, like the Electron shell.
- Zoom uses the Chromium scale (`1.2^level`) so the saved `zoomLevel` means the same in
  both shells.

## Tests

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
node --test ../test/tauri-bridge.test.js
```
