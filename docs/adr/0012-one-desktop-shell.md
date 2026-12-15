# ADR-0012: One desktop shell

- Status: accepted
- Applies to: `desktop/src-tauri/`, `desktop/main.js`, `desktop/preload.js`, `desktop/start.sh`, `desktop/renderer/tauri-bridge.js`, `scripts/install-desktop.sh`, `.github/workflows/ci.yml`

## Context

ROG Monitor currently ships two desktop shells that host the same vanilla HTML/CSS/JS frontend (`desktop/renderer/`) over the Python `--json-stream` telemetry core (`src/rog_monitor/`):

- **Tauri 2 shell (`desktop/src-tauri/`)**: Rust host (`tauri` 2 in `desktop/src-tauri/Cargo.toml`) using system webviews—WebKitGTK 4.1 on Linux (`libwebkit2gtk-4.1-0` / `webkit2gtk4.1` in `desktop/src-tauri/tauri.conf.json`), WebView2 on Windows, and WKWebView on macOS.
- **Legacy Electron shell (`desktop/main.js`, `desktop/preload.js`)**: Node.js and Electron 45 (`"electron": "^45.7.0"` in `desktop/package.json`).

Both shells expose the identical `window.rog` surface to `desktop/renderer/`: `desktop/preload.js` via Electron `contextBridge`, and `desktop/renderer/tauri-bridge.js` via a single Tauri `rog_call` command and window-scoped event listeners. In `.github/workflows/ci.yml`, the `tauri-shell` job measures the Tauri 2 process tree under Xvfb against a `< 400 MB` mean PSS memory budget (compared with ~437 MB measured for Electron in the same check). Locally, `desktop/start.sh` launches `desktop/src-tauri/target/release/rog-monitor` automatically when a fresh release binary exists (newer than `VERSION`, `desktop/renderer/`, and `desktop/src-tauri/` sources) and falls back to Electron when Cargo/Tauri is not built locally or is out of date (`scripts/install-desktop.sh` similarly builds Tauri when `cargo` and `webkit2gtk-4.1` development files are available and falls back to Electron otherwise).

## Decision

1. **Standardize on Tauri 2 (`desktop/src-tauri/`) as the primary desktop shell for v25**:
   - Use Tauri 2 as the target desktop shell across Linux (WebKitGTK 4.1), Windows (WebView2), and macOS (WKWebView).
2. **Keep the vanilla renderer and NDJSON backend contract**:
   - Keep `desktop/renderer/` as vanilla HTML/CSS/JS consuming the Python `--json-stream` backend (`ADR-0009`) through the `window.rog` IPC contract (`desktop/renderer/tauri-bridge.js`).
   - Treat WebKitGTK 4.1 as the Linux rendering baseline, including the startup guards in `desktop/src-tauri/src/main.rs` (`WEBKIT_DISABLE_DMABUF_RENDERER=1` when proprietary NVIDIA drivers or no `/dev/dri/renderD*` node is present, and optional `GDK_BACKEND=x11` overlay compatibility).
3. **Phased Electron retirement**:
   - Retain the Electron fallback (`desktop/main.js`, `desktop/preload.js`, and the `desktop/start.sh` / `scripts/install-desktop.sh` fallback paths) until every v25 page reaches full feature parity in Tauri and local/packaged Tauri artifacts cover developer workflows.
   - Retire Electron only if no page requires Electron-specific APIs outside WebKitGTK 4.1; revisit this decision only if a required capability cannot run in WebKitGTK 4.1.

## Consequences

- **Lower resident memory footprint**: Using native platform webviews via Tauri 2 keeps desktop memory under the 400 MB PSS CI budget instead of shipping a bundled Chromium runtime.
- **Shared renderer without fork**: Preserving the `window.rog` IPC contract between `desktop/preload.js` and `desktop/renderer/tauri-bridge.js` lets all v25 UI pages target one frontend codebase.
- **Controlled transition window**: Maintaining the `desktop/start.sh` fallback (`ROG_SHELL=tauri` / `ROG_SHELL=electron`) preserves local developer workflows on hosts without a Cargo/WebKitGTK build environment while requiring parity checks across both shells until Electron removal.

## Verification

- `.github/workflows/ci.yml` verifies Tauri builds and runtime smoke checks across three platform jobs:
  - `tauri-shell` (`ubuntu-24.04`): runs `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked`, `cargo build --locked --release`, and an Xvfb launch smoke test (`scripts/measure.py`) asserting mean PSS `< 400 MB` and `>= 3` processes.
  - `tauri-windows` (`windows-latest`): runs `cargo clippy --locked --all-targets -- -D warnings`, `cargo tauri build --bundles nsis`, backend `--json-stream` smoke, and a 15 s launch check of `rog-monitor.exe`.
  - `tauri-macos` (`macos-latest`): runs `cargo clippy --locked --all-targets -- -D warnings` and `cargo build --locked --release`.
- `desktop/test/tauri-bridge.test.js` (under CI `lint-and-smoke`) verifies `window.rog` method and channel parity between `desktop/preload.js` and `desktop/renderer/tauri-bridge.js`.
- WebKitGTK headless visual checks verify page rendering parity before Electron retirement.
- `node scripts/check-docs.mjs` validates repository documentation rules, absence of private paths, and valid relative links.
