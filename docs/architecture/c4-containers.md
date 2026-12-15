# C4 Level 2: Containers (AS-IS)

**Audience:** Developers and operators.
**Decision supported:** Understand which runnable units exist in the current repository, what technology each uses, and how IPC and privilege boundaries work between them.

As-is, ROG Monitor ships two desktop shells sharing the same web renderer and Python telemetry backend: a **Tauri 2** shell (`desktop/src-tauri/`) and the legacy **Electron** shell (`desktop/main.js`, planned for retirement). Both spawn the Python core as a child process streaming NDJSON over `stdout`, while the Rich TUI runs the same Python core in-process inside a terminal.

```mermaid
flowchart TB
    subgraph user_session["User Session (Unprivileged)"]
        renderer["Desktop Renderer UI (desktop/renderer/index.html, app.js) — Dashboard, overlay, fan curve editor"]
        tauri["Tauri 2 Shell (desktop/src-tauri/src/main.rs) — Rust/WebKitGTK shell, tray, overlay, IPC"]
        electron["Electron Shell [Legacy AS-IS] (desktop/main.js, preload.js) — Node/Chromium shell, 79 IPC handlers"]
        pycore["Python Core (src/rog_monitor/app.py, cli.py) — Sensor sampling, alerts, NDJSON stream"]
        tui["Rich TUI (src/rog_monitor/ui.py) — Terminal monitor and sub-views"]
        sqlite["SQLite History Store (src/rog_monitor/history_store.py) — 1-min rollups in history.sqlite"]
        fleet["SSH Fleet Client (src/rog_monitor/fleet.py) — Read-only multi-host watcher"]
    end

    subgraph priv_boundary["Root Privilege Boundary"]
        helperd["Resident Root Helper (scripts/rog-helperd.py, systemd/) — Unix socket daemon with pkcheck"]
        pkexec_units["Direct pkexec Helpers & systemd Units (scripts/rog-ctl.sh, scripts/rog-thermal-guardian.sh, systemd/*.service)"]
    end

    pages["GitHub Pages Static Site (site/) — Public static docs"]

    tauri -->|"Emits stats & handles rog_call (Tauri IPC)"| renderer
    electron -->|"Sends stats & exposes window.rog (Electron IPC)"| renderer
    tauri -->|"Spawns --json-stream --telemetry-schema 2 (NDJSON stdout)"| pycore
    electron -->|"Spawns --json-stream --telemetry-schema 2 (NDJSON stdout; SIGSTOP/SIGCONT pause)"| pycore
    pycore -->|"Renders terminal UI in-process (Rich Live)"| tui
    pycore -->|"Writes 1-min rollups (SQLite WAL + flock lock)"| sqlite
    tauri -->|"Queries history via Python CLI (SQLite read)"| sqlite
    tauri -->|"Streams remote snapshots (SSH BatchMode)"| fleet
    tauri -->|"Sends JSON line over /run/rog-monitor/helper.sock"| helperd
    tauri -->|"Invokes /usr/bin/pkexec for fan calibration & safe mode"| pkexec_units
    electron -->|"Sends JSON line over /run/rog-monitor/helper.sock"| helperd
    electron -->|"Falls back to /usr/bin/pkexec (desktop/priv.js whitelist)"| pkexec_units
```

## Container Inventory

| Container | Responsibility | Technology | Repo Path | Deep Dive |
| --- | --- | --- | --- | --- |
| Tauri 2 Shell | Active desktop host: manages main/overlay windows, tray, watchdog, IPC routing (`rog_call`), native disk scan, fan ordering, and fleet/helperd clients | Rust + Tauri 2 (`WebKitGTK` on Linux) | `desktop/src-tauri/src/main.rs` | [4+1 Views](4plus1.md) |
| Electron Shell *(legacy AS-IS)* | Legacy desktop host with 79 `ipcMain.handle` channels, `SIGSTOP`/`SIGCONT` idle pause, `rog-helperd` client, and `pkexec` fallback (`desktop/priv.js`); planned for deprecation | Node.js + Electron | `desktop/main.js`, `desktop/preload.js` | [Architecture Overview](../ARCHITECTURE.md) |
| Desktop Renderer UI | Renders live dashboard, floating overlay, fan curve editor, history charts, and event inspection without direct OS access | HTML / CSS / Vanilla JS | `desktop/renderer/index.html`, `desktop/renderer/app.js` | [4+1 Views](4plus1.md) |
| Python Core | Samples hardware/OS sensors every tick, evaluates alerts, updates ring series, and emits schema-1 or schema-2 NDJSON | Python 3 (stdlib) | `src/rog_monitor/app.py`, `src/rog_monitor/telemetry_protocol.py` | [Backend Components](c4-components-backend.md) |
| Rich TUI | Alternative terminal consumer running the Python core loop directly with keyboard/mouse sub-views | Python 3 + `rich` | `src/rog_monitor/ui.py` | [Backend Components](c4-components-backend.md) |
| SQLite History Store | Aggregates 1-minute metric and per-disk temperature rollups with single-writer file locking (`history.lock`) | SQLite (WAL mode, stdlib `sqlite3`) | `src/rog_monitor/history_store.py` | [Backend Components](c4-components-backend.md) |
| Resident Root Helper | Socket-activated daemon serving `/run/rog-monitor/helper.sock`, authorizing callers via `SO_PEERCRED` + `pkcheck` for `rog-ctl.sh`, `apply-power-control.sh`, and `apply-gpu-clocks.sh` | Python 3 (`-I` isolated, stdlib) + `systemd` socket | `scripts/rog-helperd.py`, `systemd/`, `polkit/` | [4+1 Views](4plus1.md) |
| Direct Helpers & `systemd` Units | Root-owned scripts under `/usr/local/libexec/rog-monitor/` and boot/sleep/guardian services | Bash + `systemd` + `polkit` | `scripts/rog-ctl.sh`, `scripts/rog-thermal-guardian.sh`, `scripts/rog-profile-sync.sh`, `systemd/` | [Architecture Overview](../ARCHITECTURE.md) |
| SSH Fleet Client | Connects to user-configured Linux servers over SSH to stream read-only remote snapshots | Python 3 + OpenSSH client | `src/rog_monitor/fleet.py`, `src/rog_monitor/fleet_runner.py` | [Backend Components](c4-components-backend.md) |
| Static Pages Site | Public documentation and landing pages published to GitHub Pages | Static HTML / CSS / JS | `site/` | — |

## Notes on AS-IS vs. Planned

- **Dual Desktop Shells (AS-IS):** Both `desktop/src-tauri/` and `desktop/main.js` are present and functional in the repository. Both shells launch the Python core with `--telemetry-schema 2` (`desktop/src-tauri/src/main.rs`, `desktop/main.js`) and prefer `rog-helperd.py` over `/run/rog-monitor/helper.sock` with `/usr/bin/pkexec` fallback, whereas Electron remains AS-IS until its planned retirement.
- **TUI vs. Desktop Concurrency:** Each interface spawns its own Python core process; `HistoryStore` arbitrates concurrent writers via `history.lock` so only one process writes SQLite minute rows at a time.
